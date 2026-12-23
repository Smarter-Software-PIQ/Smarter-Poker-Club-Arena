/**
 * HOW LONG THE ADD-ON BREAK LASTS
 *
 * Every add-on event pauses once, when entry closes, so players can add on.
 *
 *   60 seconds   every event (owner, October 31, 2026)
 *   90 seconds   a buy-in of 35 chips or more (owner, December 22, 2026:
 *                "give it 90 seconds for the add on period, only for
 *                tournaments with a 35 chip buy in or higher")
 *
 * The buy-in is what the player pays: buy_in_amount plus buy_in_fee. Nightly
 * 35K is 31.50 + 3.50, so it qualifies. A Diamond event counts 100 Diamonds as
 * one chip. An event with an early add-on offer (addon_from_start, the Free
 * Buys) stays at 60: its closing break is told apart from the early offer by
 * being no longer than 60 seconds, in the engine and in the database.
 *
 * The engine and the browser both read this file, so they cannot disagree. It
 * has no imports for that reason.
 */
export const ADD_ON_BREAK_MS = 60_000;
export const LONG_ADD_ON_BREAK_MS = 90_000;
export const LONG_ADD_ON_BREAK_MIN_BUY_IN_CHIPS = 35;

export interface AddOnBreakTerms {
  buy_in_amount?: number | string | null;
  buy_in_fee?: number | string | null;
  addon_from_start?: boolean | null;
}

/** `unitCents` is 100 for a Diamond event and 1 for a chip event. */
export function addOnBreakMs(terms: AddOnBreakTerms | null | undefined, unitCents = 1): number {
  if (!terms || terms.addon_from_start === true) return ADD_ON_BREAK_MS;
  const paid = Number(terms.buy_in_amount ?? 0) + Number(terms.buy_in_fee ?? 0);
  const chips = unitCents === 100 ? paid / 100 : paid;
  // Rounded to the cent: 31.50 + 3.50 must never miss 35 by a float.
  return Number.isFinite(chips) &&
    Math.round(chips * 100) >= LONG_ADD_ON_BREAK_MIN_BUY_IN_CHIPS * 100
    ? LONG_ADD_ON_BREAK_MS
    : ADD_ON_BREAK_MS;
}
