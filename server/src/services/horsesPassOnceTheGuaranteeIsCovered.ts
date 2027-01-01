/**
 * A HORSE PASSES ON AN OPTIONAL BUY ONCE THE GUARANTEE IS COVERED (2027-01-01).
 *
 * The owner's December 22 ruling: a guarantee counts every paid entry, rebuys and add-ons included, and the
 * fleet is there to cover a guarantee, not to inflate it. Until now only the ARRIVALS obeyed it
 * (bountyFieldCountsEveryPaidEntry.ts, horseFieldFitsTheGuarantee.ts). The three other ways a Horse puts chips
 * into a pool never looked at the pool:
 *
 *   the rebuy      a flat 70% draw a bust (90% in the Midway Free Buys), lifted to every bust while the field is
 *                  "thin" (2026-12-27: fewer players left than three times the paid places). The places are 15%
 *                  of ENTRIES, and a rebuy is an entry, so every rebuy raised the bar the field had to clear:
 *                  a 46-player event is thin from its first busts to its close.
 *   the add-on     80% of the Horses still in (90% in the Free Buys), all at once as entry closes.
 *   a late entry   an event already covered keeps the late arrivals of an unguaranteed event.
 *
 * MEASURED on production, completed guaranteed Midway MTTs of 2026-12-18 to 2026-12-31, money paid in less rake
 * (fn_ca_guarantee_funding's net coverage) against the guarantee, split by who paid:
 *   20 Chip Bounty, 1,000 guaranteed (12-31): 46 Horse entries 828, 123 Horse rebuys, 21 Horse add-ons: 3,462.
 *     The guarantee was covered ten rebuys in; the other 113 and every add-on came after it.
 *   Dinner Break PLO, 1,000: 62 entries, 137 rebuys, 28 add-ons: 4,141 on average. Real players: 8 chips.
 *   Nightly 35K: 642 Horse entries, 693 Horse rebuys, 476 Horse add-ons: 63,934 on average. On 12-31, with the
 *     arrivals rule live for the last 45 minutes of entry, it stood at about 30,300 when the add-on opened and
 *     346 add-ons took it to 42,413.
 *   Free Buys, 250 and 500: 925 to 960 one-chip Horse rebuys and 256 to 285 add-ons: 1,213 to 1,219.
 * Real players paid under 1% of every one of those pools. The overshoot is the fleet's own optional buys.
 *
 * THE RULE. The overlay guard already reads net coverage for every running guaranteed event every two minutes.
 * It now publishes that reading here, with the event's ceiling (a published percentage of its guarantee, one
 * per kind of event). A Horse's input device reads it where it decides:
 *
 *   under the guarantee                   as before (and every bust buys back while the guard calls it short)
 *   covered, under the ceiling            the ordinary 70/90% draw answers no; a bust in a thin field still
 *                                         buys back (the December 27 rule keeps the room between the two)
 *   at the ceiling                        every optional buy is passed: rebuy, add-on, late entry
 *   the add-on                            the first Horses of the owner's random 80% that fit under the
 *                                         ceiling, never fewer than cover the guarantee with a quarter to spare
 *
 * WHAT IT IS NOT (CLAUDE.md 10.5). This is the fleet's own choice, made where the fleet already chooses, inside
 * the same offer window and think time a person gets. The event sells the same rebuys and add-on to everybody
 * (owner 2026-10-21), the purchase, payout and refund paths never read it, and a person's buy is never
 * refused or counted differently. It only ever turns a Horse's yes into a no.
 *
 * WHAT IT DOES NOT KNOW IS TODAY'S BEHAVIOUR (CLAUDE.md 10.86). No reading, a reading older than five minutes,
 * an unreadable funding answer, a ceiling that is not published, or an event the guard does not watch: every
 * function here answers what the engine did before this file existed. Compiled, all three ceilings are 0 (off).
 *
 * LIVE SETTINGS, NO CUTOVER (engine/runtimeSettings/registry.ts):
 *   tournamentSupply.coveredPoolCeilingPctBounty     0 off, 100 .. 400     compiled 0
 *   tournamentSupply.coveredPoolCeilingPctRebuyMtt   0 off, 100 .. 400     compiled 0
 *   tournamentSupply.coveredPoolCeilingPctFreeBuy    0 off, 100 .. 400     compiled 0
 *
 * Pure apart from one in-process map, like horseOverlayCover.ts's short marks.
 */
import { isBountyMttRow } from '../tournament/bountyRebuyPolicy.js';

export const COVERED_POOL_CEILING_BOUNTY_SETTING =
  'tournamentSupply.coveredPoolCeilingPctBounty' as const;
export const COVERED_POOL_CEILING_REBUY_MTT_SETTING =
  'tournamentSupply.coveredPoolCeilingPctRebuyMtt' as const;
export const COVERED_POOL_CEILING_FREE_BUY_SETTING =
  'tournamentSupply.coveredPoolCeilingPctFreeBuy' as const;

/** Ships off: a Horse decides its rebuys, add-ons and late entries exactly as before. */
export const COVERED_POOL_CEILING_COMPILED = 0 as const;
export const COVERED_POOL_CEILING_MIN_PCT = 100 as const;
export const COVERED_POOL_CEILING_MAX_PCT = 400 as const;

/** Spare add-ons asked for while the guarantee is still short: a purchase can be refused (wallet, seat). */
export const ADD_ON_COVER_SPARE = 1.25 as const;
/** A reading stands for a few guard cycles (two minutes each), then lapses to "not known". */
export const COVER_READING_TTL_MS = 5 * 60_000;

export type GuaranteedEventKind = 'bounty' | 'rebuyMtt' | 'freeBuy';

export interface CoveredPoolCeilings {
  /** Percent of the guarantee; 0 is off. */
  bounty: number;
  rebuyMtt: number;
  freeBuy: number;
}

export const COVERED_POOL_CEILINGS_COMPILED: CoveredPoolCeilings = Object.freeze({
  bounty: COVERED_POOL_CEILING_COMPILED,
  rebuyMtt: COVERED_POOL_CEILING_COMPILED,
  freeBuy: COVERED_POOL_CEILING_COMPILED,
});

/** The ceilings one settings snapshot publishes. Anything unreadable or out of range is off. */
export function coveredPoolCeilingsFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): CoveredPoolCeilings {
  const v = snapshot?.values;
  if (!v) return COVERED_POOL_CEILINGS_COMPILED;
  const pct = (raw: unknown): number =>
    typeof raw === 'number' &&
    Number.isSafeInteger(raw) &&
    raw >= COVERED_POOL_CEILING_MIN_PCT &&
    raw <= COVERED_POOL_CEILING_MAX_PCT
      ? raw
      : COVERED_POOL_CEILING_COMPILED;
  return Object.freeze({
    bounty: pct(v[COVERED_POOL_CEILING_BOUNTY_SETTING]),
    rebuyMtt: pct(v[COVERED_POOL_CEILING_REBUY_MTT_SETTING]),
    freeBuy: pct(v[COVERED_POOL_CEILING_FREE_BUY_SETTING]),
  });
}

/**
 * Which ceiling an event answers to. Null for an event with no guarantee, or with nothing optional to buy
 * (a guaranteed freezeout that is not a bounty event keeps its arrivals plan as it is).
 */
export function guaranteedEventKind(row: Record<string, unknown>): GuaranteedEventKind | null {
  const guarantee = Number(row.guaranteed_prize);
  if (!Number.isFinite(guarantee) || guarantee <= 0) return null;
  if (String(row.tournament_type ?? 'MTT').toUpperCase() !== 'MTT') return null;
  if (isBountyMttRow(row)) return 'bounty';
  const buyIn = Number(row.buy_in_amount);
  if (!Number.isFinite(buyIn) || buyIn < 0) return null;
  if (row.free_buy === true || buyIn === 0) return 'freeBuy';
  return row.is_rebuy === true ? 'rebuyMtt' : null;
}

/** What one paid entry adds to the pool: the entry's prize share, or a free event's rebuy price. */
export function paidEntryWorth(row: Record<string, unknown>): number {
  const buyIn = Number(row.buy_in_amount);
  if (Number.isFinite(buyIn) && buyIn > 0) return Math.round(buyIn * 100) / 100;
  const rebuy = Number(row.rebuy_cost);
  return Number.isFinite(rebuy) && rebuy > 0 ? Math.round(rebuy * 100) / 100 : 0;
}

export interface GuaranteeCoverReading {
  guarantee: number;
  /** Paid in, less refunds and rake (fn_ca_guarantee_funding net_coverage). */
  netCoverage: number;
  /** What one more paid entry adds. */
  entryWorth: number;
  /** Percent of the guarantee the fleet stops at. */
  ceilingPct: number;
}

/**
 * The reading the guard publishes for one event, or null when there is nothing to publish: no ceiling for the
 * event's kind, or a funding answer that cannot be trusted. Null is never "covered".
 */
export function guaranteeCoverReading(
  ceilings: CoveredPoolCeilings,
  row: Record<string, unknown>,
  funding: unknown
): GuaranteeCoverReading | null {
  const kind = guaranteedEventKind(row);
  if (kind === null) return null;
  const ceilingPct = ceilings[kind];
  if (!(ceilingPct >= COVERED_POOL_CEILING_MIN_PCT)) return null;
  if (!funding || typeof funding !== 'object') return null;
  const f = funding as Record<string, unknown>;
  if (f.net_coverage === null || f.net_coverage === undefined) return null;
  const netCoverage = Number(f.net_coverage);
  const guarantee = Number(f.guarantee ?? row.guaranteed_prize);
  const entryWorth = paidEntryWorth(row);
  if (!Number.isFinite(netCoverage) || netCoverage < 0) return null;
  if (!Number.isFinite(guarantee) || guarantee <= 0) return null;
  if (!(entryWorth > 0)) return null;
  return { guarantee, netCoverage, entryWorth, ceilingPct };
}

const cents = (n: number): number => Math.round(n * 100);
const ceilingCents = (r: GuaranteeCoverReading): number =>
  Math.floor((cents(r.guarantee) * r.ceilingPct) / 100);

export type HorseRebuyStance =
  /** Not known, or not covered yet: the Horse decides as it always has. */
  | 'ordinary'
  /** Covered: the ordinary draw answers no; a bust in a thin field still buys back. */
  | 'thinFieldOnly'
  /** One more entry would pass the ceiling: the Horse passes. */
  | 'pass';

/** How a Horse answers a rebuy offer, from one reading. */
export function horseRebuyStanceOf(reading: GuaranteeCoverReading | null): HorseRebuyStance {
  if (!reading) return 'ordinary';
  const covered = cents(reading.netCoverage);
  if (covered < cents(reading.guarantee)) return 'ordinary';
  return covered + cents(reading.entryWorth) <= ceilingCents(reading) ? 'thinFieldOnly' : 'pass';
}

/**
 * How many more Horse add-ons fit. Null is "no limit known": the owner's 80% stands alone. While the guarantee
 * is still short the answer is never fewer than cover it with a quarter to spare, so a refused purchase cannot
 * turn this rule into an overlay: cover rounds up, room under the ceiling rounds down.
 */
export function horseAddOnsThatFit(reading: GuaranteeCoverReading | null): number | null {
  if (!reading) return null;
  const worth = cents(reading.entryWorth);
  if (worth <= 0) return null;
  const covered = cents(reading.netCoverage);
  const toCeiling = Math.max(0, Math.floor((ceilingCents(reading) - covered) / worth));
  const short = cents(reading.guarantee) - covered;
  const toCover = short > 0 ? Math.ceil((short * ADD_ON_COVER_SPARE) / worth) : 0;
  return Math.max(toCeiling, toCover);
}

/**
 * This cycle's late Horse entries once the ceiling is counted. Only ever lowers `want`, and only for an event
 * that is already covered: cover, pace and the closing rescue belong to the guard and are never reduced here.
 */
export function horseLateEntriesThatFit(
  reading: GuaranteeCoverReading | null,
  want: number,
  /** False for a free entry: it adds nothing to the pool. */
  entryIsPaid: boolean
): number {
  const asked = Math.max(0, Math.floor(Number(want) || 0));
  if (!reading || !entryIsPaid) return asked;
  const covered = cents(reading.netCoverage);
  if (covered < cents(reading.guarantee)) return asked;
  const worth = cents(reading.entryWorth);
  if (worth <= 0) return asked;
  return Math.min(asked, Math.max(0, Math.floor((ceilingCents(reading) - covered) / worth)));
}

/* ── THE GUARD'S LATEST READING, KNOWN TO THE WHOLE ENGINE ─────────────────── */

const readings = new Map<string, { reading: GuaranteeCoverReading; until: number }>();

/** The guard's reading for one event this cycle. Null clears it: not known is today's behaviour. */
export function markGuaranteeCover(
  tournamentId: string,
  reading: GuaranteeCoverReading | null,
  nowMs: number = Date.now()
): void {
  if (!tournamentId) return;
  if (reading) readings.set(tournamentId, { reading, until: nowMs + COVER_READING_TTL_MS });
  else readings.delete(tournamentId);
}

/** The standing reading for an event, or null once it has lapsed. */
export function guaranteeCoverNow(
  tournamentId: string | null | undefined,
  nowMs: number = Date.now()
): GuaranteeCoverReading | null {
  if (!tournamentId) return null;
  const mark = readings.get(tournamentId);
  if (!mark) return null;
  if (mark.until <= nowMs) {
    readings.delete(tournamentId);
    return null;
  }
  return mark.reading;
}

/**
 * A Horse has just said yes to `entries` optional buys. They count at once, so the Horses answering in the two
 * minutes before the guard reads the ledger again do not all spend the same room.
 */
export function noteHorseOptionalBuys(
  tournamentId: string | null | undefined,
  entries: number,
  nowMs: number = Date.now()
): void {
  const reading = guaranteeCoverNow(tournamentId, nowMs);
  const n = Math.floor(Number(entries) || 0);
  if (!reading || !tournamentId || n <= 0) return;
  const mark = readings.get(tournamentId);
  if (!mark) return;
  mark.reading = {
    ...reading,
    netCoverage: (cents(reading.netCoverage) + n * cents(reading.entryWorth)) / 100,
  };
}

/** How a Horse answers a rebuy offer in this event right now. */
export function horseRebuyStanceNow(
  tournamentId: string | null | undefined,
  nowMs: number = Date.now()
): HorseRebuyStance {
  return horseRebuyStanceOf(guaranteeCoverNow(tournamentId, nowMs));
}

/** Test seam. */
export function resetGuaranteeCoverReadings(): void {
  readings.clear();
}
