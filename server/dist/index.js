import { withStatic } from './static.js';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { loadConfig } from './config.js';
import { handler as api } from './http.js';
import { MongoStore } from './mongoStore.js';
import { OutboxMailer, OutboxPusher, fakeIdentities, fakeStripe, identityVerifier, ntfyPusher, resendMailer, stripeApi } from './providers.js';
import { Service } from './service.js';
import { MemoryStore } from './store.js';
import { Premium } from './premium.js';
import { MemoryPremiumStore, MongoPremiumStore } from './premiumStore.js';
import { MockPracticalApi } from './practical.js';
import { HttpPracticalApi } from './practicalClient.js';
import { describe, retrying } from './startup.js';
import { DbWatch, alertEmail, frontDoor } from './health.js';
const config = loadConfig();
// The production artifact must never run against a test Stripe key or fake providers.
if (config.devFakes || config.stripeMode !== 'live' || !/^(rk|sk)_live_/.test(config.stripeSecretKey ?? '')) {
    throw new Error('Production requires a live Stripe secret key and real providers');
}
// (Logged, not left to end the process: one stray failed promise is not worth an outage.)
process.on('unhandledRejection', e => console.error('Unhandled rejection:', describe(e)));
const outbox = config.devFakes ? new OutboxMailer() : null;
// The API, once the database is reached; until then requests are answered "starting" (notReady). The server listens
// straight away and keeps trying the database rather than exiting: a database restarting is an outage, not a crash loop.
let serve = null, reached = null;
const mailer = outbox ?? resendMailer(config);
// The database is asked every 15 seconds. Unreachable for 3 minutes: the owner is emailed (and again when it is back).
// ALERT_EMAILS, or else the admins, or else the support inbox.
const alertTo = (process.env['ALERT_EMAILS'] ?? '').split(',').map(s => s.trim()).filter(Boolean);
const watch = new DbWatch(() => reached ? reached.ping() : Promise.reject(new Error('not connected yet')), async (kind, since, now) => {
    const m = alertEmail(kind, config.appBaseUrl, since, now);
    console.error(`Database ${kind === 'down' ? 'unreachable' : 'back'}: alerting.`);
    await Promise.all((alertTo.length ? alertTo : config.adminEmails.length ? config.adminEmails : [config.supportInbox]).map(to => mailer.send({ to, ...m })));
});
setInterval(() => void watch.check(), 15_000).unref();
void (async () => {
    const store = config.devFakes && !config.mongoUri ? new MemoryStore() : await retrying(() => MongoStore.connect(config.mongoUri), (attempt, e, wait) => console.error(`Database not reached (attempt ${attempt}): ${describe(e)}; trying again in ${wait} s`));
    const ready = new Service(config, store, mailer, config.devFakes ? fakeIdentities : identityVerifier(config), config.devFakes ? fakeStripe(config) : stripeApi(config), config.devFakes ? new OutboxPusher() : config.supportPushUrl ? ntfyPusher : null);
    // Practical Premium: only with PRACTICAL_PREMIUM=1 under local fakes (config.ts), against the mocked Practical.
    if (config.practicalPremium) {
        const premiumStore = store instanceof MongoStore ? new MongoPremiumStore(store.database) : new MemoryPremiumStore();
        if (premiumStore instanceof MongoPremiumStore)
            await premiumStore.indexes();
        const live = config.practicalPremium.live;
        let api;
        if (live)
            api = new HttpPracticalApi({ ...live, redirectUri: `${config.appBaseUrl}/?practical=done` });
        else {
            const mock = new MockPracticalApi();
            // (Invented requests, for the admin hub's table in local development; the mock is never used anywhere else.)
            mock.demand = [{ centre: 'Example Centre A', area: 'AB1', requests: 7, firstAt: '2026-11-01T09:00:00Z', lastAt: '2026-11-20T17:00:00Z' },
                { centre: 'Example Centre B', area: 'CD2', requests: 4, firstAt: '2026-11-10T09:00:00Z', lastAt: '2026-11-18T12:00:00Z' },
                { centre: 'Example Centre C', area: 'EF3', requests: 1, firstAt: '2026-11-15T09:00:00Z', lastAt: '2026-11-15T09:00:00Z' }];
            api = mock;
        }
        const premium = ready.premium = new Premium(premiumStore, api, config.practicalPremium);
        console.log(`Practical Premium on (${live ? 'live Practical' : 'local mock'}).`);
        // Results for Practical's readiness score (PRACTICAL_RESULTS=1): sent as soon as queued, and due retries every minute.
        if (config.practicalPremium.results) {
            let sending = false;
            const send = () => {
                if (sending)
                    return;
                sending = true;
                premium.sendResults().catch(e => console.error('Practical results:', describe(e))).finally(() => { sending = false; });
            };
            premium.onQueued = () => setImmediate(send);
            setInterval(send, 60_000).unref();
            console.log('Practical results on.');
        }
    }
    reached = store;
    await watch.check();
    serve = api(ready, outbox);
    console.log('Database reached: the API is answering.');
    // Support's worker: overdue reminders and the email/push outbox, every 20 seconds and as soon as something is queued.
    let running = false;
    const work = () => {
        if (running)
            return;
        running = true;
        ready.support.tick().catch(e => console.error('Support worker:', describe(e))).finally(() => { running = false; });
    };
    ready.support.onQueued = () => setImmediate(work);
    setInterval(work, 20_000).unref();
})();
createServer(withStatic(frontDoor(watch, () => serve), fileURLToPath(new URL('../../dist-sim/', import.meta.url)))).listen(config.port, '0.0.0.0', () => {
    // (Names and modes only: never a key.)
    console.log(`Driving Practice API on :${config.port}; ${config.devFakes ? 'LOCAL FAKES (no real email, sign-in or payments)' : `Stripe ${config.stripeMode} mode`}; app ${config.appBaseUrl}`);
});
