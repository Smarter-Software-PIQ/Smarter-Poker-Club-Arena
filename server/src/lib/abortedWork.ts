/**
 * The reason given to work that a newer turn replaced. `abort()` with no reason
 * builds a DOMException, stack trace included, on every Horse turn; this is the
 * same exception (name AbortError, code 20) built once (2026-12-23).
 */
export const SUPERSEDED = new DOMException('This operation was aborted', 'AbortError');
