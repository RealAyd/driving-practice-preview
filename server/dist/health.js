import { notReady } from './startup.js';
/** How long the database may be unreachable before the owner is told (3 minutes). */
export const ALERT_AFTER_MS = 180_000;
/** A ping unanswered for this long counts as failed. */
const PING_TIMEOUT_MS = 5000;
/** This many failed pings in a row and the API answers "starting" (one slow ping is not an outage). */
const FAILS_TO_DOWN = 2;
/**
 * Watches whether the database answers. `up` is what the API goes by; after ALERT_AFTER_MS unreachable the owner is
 * told once, and once more when it is back.
 */
export class DbWatch {
    ping;
    alert;
    now;
    timeoutMs;
    up = false;
    fails = 0;
    downSince;
    alerted = false;
    lastCheck = 0;
    running = null;
    constructor(ping, alert, now = Date.now, timeoutMs = PING_TIMEOUT_MS) {
        this.ping = ping;
        this.alert = alert;
        this.now = now;
        this.timeoutMs = timeoutMs;
        this.downSince = now();
    }
    /** Asks the database now (one ask at a time); true if it answered. */
    check() {
        return this.running ??= this.ask().finally(() => { this.running = null; });
    }
    /** As `check`, but an answer under two seconds old is used again (the health address can be asked often). */
    async fresh() { return this.now() - this.lastCheck < 2000 ? this.up : this.check(); }
    async ask() {
        let ok = false, timer;
        try {
            await Promise.race([this.ping(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('ping timed out')), this.timeoutMs); })]);
            ok = true;
        }
        catch { /* not reached */ }
        finally {
            clearTimeout(timer);
        }
        const now = this.now();
        this.lastCheck = now;
        if (ok) {
            this.fails = 0;
            this.up = true;
            const since = this.downSince;
            this.downSince = null;
            if (this.alerted && since !== null) {
                this.alerted = false;
                await this.tell('recovered', since, now);
            }
            return true;
        }
        this.fails++;
        this.downSince ??= now;
        if (this.fails >= FAILS_TO_DOWN)
            this.up = false;
        if (!this.alerted && now - this.downSince >= ALERT_AFTER_MS) {
            this.alerted = true;
            await this.tell('down', this.downSince, now);
        }
        return false;
    }
    async tell(kind, since, now) {
        // (An alert that cannot be sent is logged: it never stops the watch.)
        await this.alert(kind, new Date(since), new Date(now)).catch(e => console.error(`Database alert (${kind}) not sent:`, e instanceof Error ? e.message : String(e)));
    }
}
/** The alert's words: what happened and what learners see. */
export function alertEmail(kind, site, since, now) {
    const at = (d) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`, minutes = Math.max(1, Math.round((now.getTime() - since.getTime()) / 60_000));
    const host = new URL(site).host;
    const subject = kind === 'down' ? `Simulator database unreachable (${host})` : `Simulator database back (${host})`;
    const text = kind === 'down'
        ? `The database for ${host} has not answered since ${at(since)} (${minutes} minutes).\n\nLearners see "The simulator is starting up" and cannot sign in, buy or start drives. Check the database in Hostless. You will get one more email when it is back.`
        : `The database for ${host} is answering again as of ${at(now)}. It was unreachable from ${at(since)}, about ${minutes} minutes.`;
    return { subject, text, html: text.split('\n\n').map(p => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('') };
}
/**
 * The server's front door. /api/health says whether the database answers right now (200 only when it does); every
 * other request goes to the API while the database is up, and is answered "starting" while it is not.
 */
export function frontDoor(watch, api) {
    return (req, res) => {
        if ((req.url ?? '/').split('?')[0] === '/api/health') {
            void watch.fresh().then(db => {
                res.writeHead(db ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify({ ok: db, db }));
            });
            return;
        }
        const serve = watch.up ? api() : null;
        return serve ? serve(req, res) : notReady(req, res);
    };
}
