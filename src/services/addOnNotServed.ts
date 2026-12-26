/**
 * A person who asked for the add-on in time and did not get it (2026-12-25).
 *
 * The add-on alarm counts Horses: the engine buys for them and sees every
 * answer. A person buys from this page, and a refused purchase leaves no row in
 * the database, so nobody could say how often a player missed out. This names
 * that case for the error store; TournamentAddOnPeopleMissed counts it.
 *
 * An answer about the player (not enough chips, already added on, no seat) is
 * the rule working and is not one. Neither is a click after the break ended.
 */
export const ADD_ON_NOT_SERVED = 'ADDON_NOT_SERVED';

const PLATFORM_CODES = new Set(['57014', '55P03', '40001', '40P01', '53300', 'PGRST003']);

/**
 * The purchase had no answer: this page stopped waiting, or the connection
 * dropped. The database may have made it (Nightly 35K, 2026-12-25: a player's
 * add-on was bought in time and the page still said he had missed it). An
 * answer from the database, refusal or not, always carries its code.
 */
export function addOnUnanswered(error: unknown): boolean {
  const { code, name, message } = (error ?? {}) as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  if (code) return false;
  return (
    ['RequestDeadlineError', 'TimeoutError'].includes(String(name ?? '')) ||
    /Failed to fetch|NetworkError|Load failed/i.test(String(message ?? ''))
  );
}

export function addOnNotServedCode(
  error: unknown,
  clickedAtMs: number,
  endsAt: string | null | undefined
): typeof ADD_ON_NOT_SERVED | undefined {
  const endMs = Date.parse(String(endsAt ?? ''));
  if (!Number.isFinite(endMs) || clickedAtMs >= endMs) return undefined;
  const { code, name, message } = (error ?? {}) as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const text = String(message ?? '');
  if (/PLATFORM_FROZEN/.test(text)) return undefined;
  return PLATFORM_CODES.has(String(code ?? '')) ||
    ['AbortError', 'TimeoutError'].includes(String(name ?? '')) ||
    /Add-On Period Is Closed|Failed to fetch|NetworkError|Load failed|timed? ?out/i.test(text)
    ? ADD_ON_NOT_SERVED
    : undefined;
}
