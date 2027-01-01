/**
 * THE HORSE FIELD FITS THE GUARANTEE, AND A FREE FIELD IS A SIZE A PERSON CAN CASH IN (owner 2026-12-31).
 *
 * Measured on production over fourteen Chicago days (2026-12-17 to 2026-12-31, completed Midway events): 207 real
 * players entered a tournament. The five daily Free Buys ran 1,400 to 1,550 entries each with 10 to 14 real
 * players in them, under one entry in a hundred, and most of the 170 real players who played one cashed nothing.
 * The Nightly 35K averaged a 63,806 pool on 35,000 guaranteed and ran about seven hours; the Sunday 200 paid
 * 145,870 on 25,000; the 1,000 guaranteed Omaha events paid 3,600 to 4,000.
 *
 * Owner, 2026-12-31 13:36 Chicago, shown those figures and the two changes below: "go ahead and do all of these
 * suggestions ... Adjust any and all guarantees as you see fit."
 *
 * WHY THE POOLS RAN LONG. The late-registration plan sizes a guaranteed event in ENTRANTS: one horse for every
 * entry the guarantee needs, plus a random spread. Where rebuys and an add-on are sold, each of those entrants
 * then pays about 1.9 to 2.5 entries (tournamentHorseSupply.ts, PAID_ENTRIES_PER_REBUY_ENTRANT), all on top of a
 * field that already covered the guarantee by itself. The owner's December 22 rule fixed exactly this for bounty
 * events (bountyFieldCountsEveryPaidEntry.ts). Rule 1 below is the same rule for every guaranteed event that
 * sells rebuys.
 *
 *  1. A GUARANTEE COUNTS EVERY PAID ENTRY. With the switch on, a paid, guaranteed MTT that sells rebuys asks for
 *     horses only until paid entries (first entries, rebuys and add-ons) cover the guarantee, with the expected
 *     rebuys and add-ons counted before they are bought and the pool ceiling of the December 23 order. The same
 *     functions the bounty events use decide it; this file only widens who they apply to. The overlay cover and
 *     the closing rescue still run after it, so a guarantee heading short is still covered from every source.
 *
 *  2. A FREE FIELD HAS A PUBLISHED SIZE. The opening field of a free-entry event is drawn from a published range.
 *     Compiled, the range is the owner's November 8 rule, 400 to 600 horses.
 *
 * LIVE SWITCHES, NO CUTOVER (engine/runtimeSettings/registry.ts, read every 30 s):
 *   tournamentSupply.guaranteeCountsRebuyEntries  0 bounty events only (the December 22 rule), 1 every guaranteed
 *                                                 MTT that sells rebuys                          compiled 0
 *   tournamentSupply.freeEntryFieldMin            20 .. 600                                      compiled 400
 *   tournamentSupply.freeEntryFieldMax            20 .. 600                                      compiled 600
 * At the compiled values every function here answers what the engine did before this file existed.
 *
 * WHAT IT DOES NOT KNOW IS TODAY'S BEHAVIOUR (CLAUDE.md 10.86). A missing snapshot, a value out of range, a
 * minimum above its maximum, or a row whose rebuy column was not read all answer the compiled rule.
 *
 * Attendance planning only (CLAUDE.md 10.5: the fleet is the horse's browser). No payment, payout, refund,
 * statistic or report reads it: a horse that entered is paid, refunded and counted exactly as a person is.
 */
import { isGuaranteedBountyMtt } from './bountyFieldCountsEveryPaidEntry.js';
import { FREE_ENTRY_FIELD_MAX, FREE_ENTRY_FIELD_MIN } from './mttHorseArrivalPlan.js';
import { isPersistedUnlimitedMtt } from '../tournament/tournamentEntryCapacity.js';

export const GUARANTEE_COUNTS_REBUY_ENTRIES_SETTING =
  'tournamentSupply.guaranteeCountsRebuyEntries' as const;
export const FREE_ENTRY_FIELD_MIN_SETTING = 'tournamentSupply.freeEntryFieldMin' as const;
export const FREE_ENTRY_FIELD_MAX_SETTING = 'tournamentSupply.freeEntryFieldMax' as const;

/** Ships off: the December 22 rule stays with bounty events until the setting is published as 1. */
export const GUARANTEE_COUNTS_REBUY_ENTRIES_COMPILED = 0 as const;
/** The smallest free field that may be published; under it a nine-handed event is two tables. */
export const FREE_ENTRY_FIELD_FLOOR = 20 as const;

export interface FreeEntryFieldRange {
  min: number;
  max: number;
}

export interface HorseFieldSettings {
  /** Rule 1 reaches every guaranteed MTT that sells rebuys, not bounty events alone. */
  guaranteeCountsRebuyEntries: boolean;
  freeEntryField: FreeEntryFieldRange;
}

export const HORSE_FIELD_COMPILED: HorseFieldSettings = Object.freeze({
  guaranteeCountsRebuyEntries: false,
  freeEntryField: Object.freeze({ min: FREE_ENTRY_FIELD_MIN, max: FREE_ENTRY_FIELD_MAX }),
});

/** The switches one settings snapshot sets. Anything unreadable is the compiled rule. */
export function horseFieldSettingsFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): HorseFieldSettings {
  const v = snapshot?.values;
  if (!v) return HORSE_FIELD_COMPILED;
  const min = v[FREE_ENTRY_FIELD_MIN_SETTING];
  const max = v[FREE_ENTRY_FIELD_MAX_SETTING];
  const inRange = (n: unknown): n is number =>
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n >= FREE_ENTRY_FIELD_FLOOR &&
    n <= FREE_ENTRY_FIELD_MAX;
  // Both ends must be readable and in order; one bad end never moves the other.
  const range =
    inRange(min) && inRange(max) && min <= max
      ? Object.freeze({ min, max })
      : HORSE_FIELD_COMPILED.freeEntryField;
  return Object.freeze({
    guaranteeCountsRebuyEntries: v[GUARANTEE_COUNTS_REBUY_ENTRIES_SETTING] === 1,
    freeEntryField: range,
  });
}

/**
 * Does this event's guarantee ask for horses only until paid entries cover it? A guaranteed bounty MTT always
 * (owner 2026-12-22). With rule 1 on, so does every other paid, guaranteed MTT whose row says it sells rebuys.
 * A row read without its rebuy column is never widened.
 */
export function guaranteeCountsEveryPaidEntry(
  settings: HorseFieldSettings,
  row: Record<string, unknown>
): boolean {
  if (isGuaranteedBountyMtt(row)) return true;
  if (!settings.guaranteeCountsRebuyEntries) return false;
  const guarantee = Number(row.guaranteed_prize);
  const buyIn = Number(row.buy_in_amount);
  if (!Number.isFinite(guarantee) || guarantee <= 0) return false;
  if (!Number.isFinite(buyIn) || buyIn <= 0 || row.free_buy === true) return false;
  if (row.is_rebuy !== true) return false;
  try {
    return isPersistedUnlimitedMtt(row as never);
  } catch {
    // An unreadable format keeps the ordinary plan.
    return false;
  }
}
