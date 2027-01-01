/**
 * HOW LONG THE ADD-ON BREAK LASTS
 *
 * Every add-on event pauses once, when entry closes, so players can add on.
 *
 *   60 seconds   every event (owner, October 31, 2026; restored for 35+ chip
 *                events including the Nightly 35K and 100 Mystery Bounty on
 *                December 27, 2026: "REDUCE THE TIME TO 60 SECONDS FOR REBUYS
 *                FOR THAT TOURNAMENT AND FOR THE 100 MYSTERYBOUNTY").
 *
 * The engine and the browser both read this file, so they cannot disagree. It
 * has no imports for that reason.
 */
export const ADD_ON_BREAK_MS = 60_000;
export const LONG_ADD_ON_BREAK_MS = ADD_ON_BREAK_MS;
export const LONG_ADD_ON_BREAK_MIN_BUY_IN_CHIPS = 35;

export interface AddOnBreakTerms {
  buy_in_amount?: number | string | null;
  buy_in_fee?: number | string | null;
  addon_from_start?: boolean | null;
}

/** `unitCents` is 100 for a Diamond event and 1 for a chip event. */
export function addOnBreakMs(_terms?: AddOnBreakTerms | null | undefined, _unitCents = 1): number {
  return ADD_ON_BREAK_MS;
}
