/** Practical's resultId and focus patterns. */
const RESULT_ID = /^[A-Za-z0-9_\-:.]{6,128}$/;
export const FOCUS = /^[a-z0-9][a-z0-9-]{0,59}$/;
/** The result Practical gets for a finished drive, or null when the drive is not one Practical scores. */
export function practicalResult(d, practicalAccountId) {
    if ((d.status !== 'completed' && d.status !== 'ended') || !d.endedAt || !RESULT_ID.test(d.id))
        return null;
    const r = d.result, about = r?.about;
    const mode = about?.mode ?? (d.mode === 'test' ? 'test' : d.mode === 'lesson' ? 'drill' : 'free');
    if (mode === 'free')
        return null;
    const completed = d.status === 'completed';
    const labels = { ...(about?.centre ? { centre: about.centre } : {}), ...(about?.route ? { routeName: about.route } : {}) };
    const base = { practicalAccountId, resultId: d.id, completedAt: d.endedAt.toISOString(), durationSeconds: r?.seconds ?? Math.max(0, Math.round((d.endedAt.getTime() - d.startedAt.getTime()) / 1000)) };
    const t = r?.test;
    if (mode === 'scenario') {
        // (Without the decisions' totals there is nothing to score.)
        if (!t)
            return null;
        return { ...base, kind: 'practice', mode: 'scenario', ...labels, faults: { minor: t.driving, serious: t.serious + t.dangerous, dangerous: 0 }, completed };
    }
    if (mode === 'test') {
        if (!t)
            return null;
        return { ...base, kind: about?.level === 'easy' ? 'practice' : 'test', mode: 'test', ...labels,
            faults: { minor: t.driving, serious: t.serious, dangerous: t.dangerous }, completed: completed && t.finished };
    }
    const sum = (k) => (r?.areas ?? []).reduce((n, a) => n + a[k], 0);
    return { ...base, kind: 'practice', mode: 'drill', ...(about?.focus ? { focus: about.focus } : {}), ...labels,
        faults: { minor: sum('driving'), serious: sum('serious'), dangerous: sum('dangerous') }, completed };
}
/** How long to wait before try n (1-based): 1, 5 and 30 minutes, then 2, 6 and 12 hours; given up after 10 tries. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 720, 720, 720];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
/** What an answer does to a queued result. */
export function afterAnswer(q, a, now) {
    const attempts = q.attempts + 1;
    if ('status' in a) {
        // Stored, or stored before (the first copy is kept): done.
        if (a.status === 201 || a.status === 200)
            return { state: 'sent', attempts, nextAt: now, doneAt: now, last: String(a.status) };
        // Not linked, or consent withdrawn at Practical: stop for this learner.
        if (a.status === 404 && a.detail === 'Not linked')
            return { state: 'not-linked', attempts, nextAt: now, doneAt: now, last: '404' };
        // A payload Practical will never take: not retried.
        if (a.status === 400 || a.status === 422)
            return { state: 'rejected', attempts, nextAt: now, doneAt: now, last: String(a.status) };
    }
    const last = 'status' in a ? String(a.status) : a.unreachable;
    if (attempts >= MAX_ATTEMPTS)
        return { state: 'gave-up', attempts, nextAt: now, doneAt: now, last };
    return { state: 'pending', attempts, nextAt: new Date(now.getTime() + RETRY_MINUTES[attempts - 1] * 60_000), last };
}
