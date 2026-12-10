const TTL_MS = 15 * 60_000, MAX_PLACES = 2000;
const RAIN = /rain|sleet|drizzle/;
/** The hour that holds `now` in a Locationforecast answer: rain if its symbol says so or a millimetre is due. */
export function rainNow(data, now) {
    const series = data?.properties?.timeseries;
    if (!Array.isArray(series))
        return null;
    let hour;
    for (const step of series) {
        const t = Date.parse(step?.time);
        if (!Number.isFinite(t))
            continue;
        if (t <= now || !hour)
            hour = step;
        if (t > now)
            break;
    }
    const next = hour?.data?.next_1_hours;
    if (!next)
        return null;
    return { rain: RAIN.test(next.summary?.symbol_code ?? '') || (next.details?.precipitation_amount ?? 0) >= 1 };
}
export class WeatherLookup {
    userAgent;
    fetchFn;
    cache = new Map();
    constructor(userAgent, fetchFn = (url, init) => fetch(url, init)) {
        this.userAgent = userAgent;
        this.fetchFn = fetchFn;
    }
    /** Null when the forecast cannot be had (the app then drives dry). */
    async at(lat, lon, now = Date.now()) {
        const la = lat.toFixed(2), lo = lon.toFixed(2), key = `${la},${lo}`;
        const hit = this.cache.get(key);
        if (hit && now - hit.at < TTL_MS)
            return hit.value;
        try {
            const res = await this.fetchFn(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${la}&lon=${lo}`, { headers: { 'User-Agent': this.userAgent, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(4000) });
            const value = res.ok ? rainNow(await res.json(), now) : null;
            if (!value)
                return hit?.value ?? null;
            if (this.cache.size >= MAX_PLACES)
                this.cache.delete(this.cache.keys().next().value);
            this.cache.set(key, { at: now, value });
            return value;
        }
        catch {
            return hit?.value ?? null;
        }
    }
}
