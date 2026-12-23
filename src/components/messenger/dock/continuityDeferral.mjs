// A refused automatic save is not the person's problem.
//
// When the server answers a draft or reading-position save with 429, the text
// is already on the device and nothing the person can press would help. The
// bar above the composer used to show the server's "Too many requests" with a
// Retry button anyway (2026-12-20). The dock's continuity owner now marks such
// an answer as deferred, shows nothing, and sends the current value again once
// the server's wait has passed.
//
// Ported from World Hub's `src/lib/messenger/continuityDeferral.mjs`.
//
// The quiet period is bounded: after MAX_QUIET_DEFERRALS refusals in a row
// for the same field the refusal is shown like any other failure, because by
// then something is wrong that a person should hear about.

export const SAVE_DEFERRED = 'Save Deferred';
export const MAX_QUIET_DEFERRALS = 5;
const AUTOSAVED = new Set(['draft', 'position']);

export const isAutosave = body => body?.action === 'write' && AUTOSAVED.has(body.field);
export const isDeferredSave = error => error?.message === SAVE_DEFERRED && AUTOSAVED.has(error.field);

// Seconds to wait before the next attempt: the server's own figure, kept
// between 2 and 60 so a missing or absurd value cannot stall or hammer.
export function deferralSeconds(status) {
    const seconds = Number(status?.retryAfter);
    return Number.isFinite(seconds) ? Math.min(60, Math.max(2, Math.ceil(seconds))) : 5;
}

// Decides what one answer to a save means. `streaks` is a Map the caller keeps
// for the life of its controller.
export function classifySave(streaks, body, status, data) {
    if (!isAutosave(body)) return { deferred: false };
    const key = `${body.conversationId}:${body.field}`;
    if (status !== 429) { streaks.delete(key); return { deferred: false }; }
    const streak = (streaks.get(key) || 0) + 1;
    streaks.set(key, streak);
    if (streak > MAX_QUIET_DEFERRALS) return { deferred: false };
    return { deferred: true, seconds: deferralSeconds(data), body: { ...(data || {}), success: false, error: SAVE_DEFERRED } };
}
