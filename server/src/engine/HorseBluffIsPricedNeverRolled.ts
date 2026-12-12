/**
 * horseBluffIsPricedNeverRolled (PLO / Horse strategy lane lead-19, worker nocoin19, 2026-12-11; default OFF, read
 * `=== true`).
 *
 * OWNER RULING: no Horse decision may be decided by a coin flip; decisions come from the math.
 *
 * WHY. With the three determinism options on (horseCoreEvIsDeterministic, preflopDecisionIsDeterministic,
 * horseEstimatesAreSeededPerNode), the people-present decisions whose action flips with the random draw still number
 * about 1,031 a day (nocoin19 census, 20 seeds over the Dec 10 CST day). The largest remaining sources are bluff
 * FREQUENCY TABLES rolled against a random number: the flop/turn bluff table (HorseFlopTurnBluffRange), the V7
 * barrel-plan intent, its continuation roll and its one-and-done give-up roll, and the heads-up and multiway river
 * bluff tables (HorseRiverBluffRange, HorseMultiwayRiverBluff), each with a size drawn from a band.
 *
 * WHAT. With the option on, each of those sites keeps its own eligibility (who is a bluff candidate: the draws,
 * blockers and lines the tables already name) and its own size band, but:
 *   - the size is the band's midpoint (u = 0.5), never a draw;
 *   - the bet is placed exactly when it is worth more than the check:
 *         EV(bet)   = F P + (1 - F) [ eqCalled (P + 2 s) - s ]
 *         EV(check) = eq P
 *     with P the pot, s the bet, eq the hand's equity, F the chance every opponent folds (the product of each
 *     opponent's own fold share), and eqCalled the equity against the part of the range that continues,
 *     (eq - F / 2) / (1 - F) clamped to [0, 1]: the folded part is the weakest share of his range, of which the hand is
 *     credited half (no card-level estimate of it is available at these sites). A tie checks.
 *   - the barrel-plan intent is the same price taken on the next street (the pot after a called bet at the plan's
 *     size, the plan's continuation size, the same equity), never a draw.
 * Each opponent's fold share to a bet s into P is m s / (P + s) (the equilibrium fold scaled by m, at most 0.95):
 *   - PLO4/PLO5, turn and river: people's measured fold multiplier for the street, the bettor's line and the size cell,
 *     read from the PER-PLAYER fold table (each person counted once; a cell one player holds over 1/3 of carries its
 *     parent: HorseOmahaPeopleTables, omahaPeopleTablesArePerPlayer's frame); then HIS OWN durable fold-to-bet record
 *     moves it (omahaV38HisFoldMultiplier, the person population of the game);
 *   - the flop, and every other game: no per-player people table exists, so the anchor is the equilibrium (m = 1), and
 *     his own record moves it against the equilibrium fold of a two-thirds pot bet (0.4) with 16 pseudo-answers.
 * Implied: the option turns on horseCoreEvIsDeterministic, preflopDecisionIsDeterministic and
 * horseEstimatesAreSeededPerNode for its decision (HorseLogic.decide), so one switch removes every source the census
 * ranks above the tables as well. No identity input, no unshown card, no clock. Off: nothing here is evaluated.
 *
 * Record: docs/horse-option-authority.d/horseBluffIsPricedNeverRolled.md.
 */
import { omahaPeopleFoldMultiplier, type OmahaPeopleFoldLine } from './HorseOmahaPeopleFold.js';
import { withOmahaPeopleTablesPerPlayer } from './HorseOmahaPeopleTables.js';
import { omahaV38HisFoldMultiplier } from './HorseOmahaV38PeopleFold.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** The most any one opponent folds to any bet in this price. */
export const PRICED_BLUFF_MAX_FOLD = 0.95;
/** The anchor fold of his own record where no per-player people table exists: a two-thirds pot bet's equilibrium. */
export const PRICED_BLUFF_RECORD_ANCHOR = 0.4;
/** Pseudo-answers his record is shrunk to the anchor with (OMAHA_FLOP_BET_PERSON_FOLD_FIT.priorStrength). */
export const PRICED_BLUFF_RECORD_PRIOR = 16;
/** The share of the folded part of his range the hand is credited with when called. */
export const PRICED_BLUFF_FOLDED_SHARE_WON = 0.5;

export type PricedBluffStreet = 'flop' | 'turn' | 'river';

export interface PricedBluffOpponent {
  /** his durable fold-to-a-first-postflop-bet counters (HorseMind.foldToBetCountersOf), or null */
  counters: { hit: number; opp: number } | null;
}

export interface PricedBluffSpot {
  /** gs.gameVariant */
  variant: string;
  street: PricedBluffStreet;
  /** the Horse's line from the street before (agg: he made its last wager; vsAgg: another did; chk: nobody) */
  line: OmahaPeopleFoldLine;
  /** the pot the bet goes into */
  pot: number;
  /** the bet */
  wager: number;
  /** the hand's equity */
  equity: number;
  opponents: readonly PricedBluffOpponent[];
}

export interface PricedBluffVerdict {
  bet: boolean;
  /** the chance every opponent folds */
  fold: number;
  evBet: number;
  evCheck: number;
}

/** One opponent's fold share to `wager` into `pot`. */
export function pricedBluffFoldShare(
  variant: string,
  street: PricedBluffStreet,
  line: OmahaPeopleFoldLine,
  pot: number,
  wager: number,
  counters: { hit: number; opp: number } | null
): number {
  if (!fin(pot) || !fin(wager) || !(pot > 0) || !(wager > 0)) return 0;
  const game = String(variant ?? '').toLowerCase();
  const ratio = wager / pot;
  const eqFold = wager / (pot + wager);
  const omaha = game === 'plo4' || game === 'plo5';
  let m = 1;
  if (omaha && street !== 'flop') {
    const people = withOmahaPeopleTablesPerPlayer(true, () =>
      omahaPeopleFoldMultiplier(game, street, line, ratio)
    );
    m = fin(people.m) && people.m >= 0 ? people.m : 1;
  }
  const opp = counters && fin(counters.opp) && counters.opp > 0 ? counters.opp : 0;
  if (opp > 0) {
    if (omaha) m = omahaV38HisFoldMultiplier(game, m, counters);
    else {
      const hit = clamp(fin(counters!.hit) ? counters!.hit : 0, 0, opp);
      const a = PRICED_BLUFF_RECORD_ANCHOR;
      const d = (hit + PRICED_BLUFF_RECORD_PRIOR * a) / (opp + PRICED_BLUFF_RECORD_PRIOR);
      m = (m * d) / a;
    }
  }
  if (!fin(m) || m < 0) m = 1;
  return clamp(m * eqFold, 0, PRICED_BLUFF_MAX_FOLD);
}

/** The bet against the check (see the header). Pure. */
export function pricedBluffVerdict(spot: PricedBluffSpot): PricedBluffVerdict {
  const P = spot.pot;
  const s = spot.wager;
  const eq = clamp(fin(spot.equity) ? spot.equity : 0, 0, 1);
  const evCheck = eq * (fin(P) ? P : 0);
  if (!fin(P) || !fin(s) || !(P > 0) || !(s > 0) || spot.opponents.length === 0)
    return { bet: false, fold: 0, evBet: evCheck, evCheck };
  let F = 1;
  for (const o of spot.opponents)
    F *= pricedBluffFoldShare(spot.variant, spot.street, spot.line, P, s, o.counters);
  const eqCalled = F < 1 ? clamp((eq - PRICED_BLUFF_FOLDED_SHARE_WON * F) / (1 - F), 0, 1) : 0;
  const evBet = F * P + (1 - F) * (eqCalled * (P + 2 * s) - s);
  return { bet: evBet - evCheck > 1e-9 * P, fold: F, evBet, evCheck };
}

/** The line of `seat` on `street` from the public action of the street before (preflop raises for the flop). */
export function pricedBluffLineOf(
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  street: PricedBluffStreet,
  seat: number
): OmahaPeopleFoldLine {
  const prev = street === 'flop' ? 'preflop' : street === 'turn' ? 'flop' : 'turn';
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (String(a.stage) === prev && (act === 'bet' || act === 'raise' || act === 'all_in'))
      last = a.seat;
  }
  return last === null ? 'chk' : last === seat ? 'agg' : 'vsAgg';
}
