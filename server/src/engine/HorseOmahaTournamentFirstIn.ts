/**
 * OMAHA TOURNAMENT SHORT-HANDED FIRST-IN (owner order, Dan 2026-11-12;
 * extended by W9A across PLO4/PLO5/PLO6 with depth-aware open sizing and
 * HU <= 60bb / 3-max Spin BTN <= 50bb / closing BB ICM-priced defense).
 *
 * What the hands showed: in PLO4/5/6 tournaments the hand is folded to the big
 * blind in 51 to 63 percent of heads-up hands and 61 to 69 percent of
 * three-handed hands; heads-up the small blind folds its first action 47 to 71
 * percent of the time at every depth (docs/changelog/2026-11-13-omaha-
 * tournament-first-in.md).
 *
 * Cause (HorsePreflop.ts). The Omaha preflop score is correctly calibrated: it
 * is the Hold'em score at the same percentile (HorseEval omahaPreflopStrength),
 * so there is no Hold'em-versus-Omaha scale defect. The fold comes from bar
 * structure. In a PLO tournament an unopened pot whose pot raise is a quarter
 * of the stack or more (about 14 BB or less) goes to the commitment zone, whose
 * stack-off bar (0.56 from the small blind, about the top 16 percent) has NO
 * heads-up or blind-versus-blind case; deeper, the regular open path's own
 * blind-versus-blind bar (0.24 heads-up, 0.30 otherwise) admits about 45 to 48
 * percent. The heads-up big blind facing one raise meets the same zone's
 * call-off bar.
 *
 * This module replaces a FOLD the preflop engine chose, and only a fold, in
 * the measured spots, by the hand's percentile among Omaha hands of its size
 * (HorseEval omahaPreflopPercentile: a cached reservoir of random hands of the
 * same hole-card count, built on its own generator; it never touches the
 * decision random stream). It stands aside wherever the engine folds on
 * purpose for another reason: All-In-Or-Fold tables, a locked satellite seat,
 * tables larger than were measured, and stacks deeper than were measured. The
 * tournament utility arbiter (Phase 7) still evaluates and owns the final
 * action.
 *
 * FULL TABLE, SMALL BLIND FOLDED TO (item 4, 2026-11-15). At four to eight
 * players dealt the short-handed rule stands aside. There, in PLO4 and PLO5
 * only, the small blind folded to with the big blind alone, at an effective
 * stack of 20 BB or less, pot-raises its top 40 percent of Omaha hands
 * (fullTableSbStealShare, flat) instead of the engine's fold. The big blind's
 * decision is not touched. It stands aside on the money bubble (the feed's
 * near-bubble line, and its flag), hand-for-hand, in any satellite, at
 * All-In-Or-Fold tables and when the field or the payout is unknown. The
 * 14-20 BB band was in the evaluation's grid, but at 18 BB the candidate
 * never acted against the declared fields, so the measured value comes from
 * 10 and 14 BB.
 */
import type { Card } from '../types.js';
import {
  W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB,
  resolveW9aActiveTableSeats,
  shouldW9aDefendBigBlindClosingSingleOpen,
  shouldW9aShortHandedOpenFirstIn,
} from './HorseOmahaTournamentPreflopDiscipline.js';
import type { PreflopIntent, PreflopPosition } from './HorsePreflop.js';

export interface OmahaTournamentFirstInParams {
  /** True heads-up table, small blind first in: share of hands played. */
  headsUpShare: number;
  /** Small blind against the big blind alone at a larger measured table. */
  blindVsBlindShare: number;
  /** Deepest effective stack (big blinds) the module acts at heads-up. Deeper, the engine's fold stands. */
  maxStackBB: number;
  /** Deepest effective stack (big blinds) at a three-handed table paying one
   *  place (a winner-take-all spin). Measured 2026-11-14 (spin, seed 93002,
   *  22/25/30 BB, PLO4+PLO5): +0.14 to +0.22 BB per hand pooled against every
   *  opponent at every depth, no cell below zero. Heads-up the same extension
   *  lost to the re-shoving opponent in PLO5 at 30 BB, so heads-up keeps
   *  maxStackBB. */
  winnerTakeAllMaxStackBB: number;
  /** Largest table (players dealt in) the module acts at. */
  maxTableSize: number;
  /** Heads-up big blind against one raise: share defended. */
  bigBlindDefendShare: number;
  /** ... and the dearest price (call / final pot) it defends at. */
  bigBlindMaxPrice: number;
  /** Three-handed winner-take-all big blind closing the action against one
   *  raise (the third player folded): share defended. 0 leaves the fold.
   *  Measured 2026-11-13 (spin, seed 90006, 12/15/20 BB): pooled +0.13 to
   *  +0.19 BB per hand against every opponent, no cell below zero. */
  bigBlindClosingShare: number;
  /** Three-handed final table with pay jumps (every player left is paid),
   *  small blind against the big blind alone: share of hands played (no big
   *  blind call there; ceiling maxStackBB). 0 stands aside. Measured
   *  2026-11-14 (payouts 25/17/13, seed 97003, 8/12/20 BB, PLO4+PLO5,
   *  conserved ICM equity): +0.008 to +0.023 percent of the pool per hand
   *  pooled against every opponent, no cell below zero. */
  payJumpBlindVsBlindShare: number;
  /** Four to eight players dealt, PLO4 or PLO5 only, the small blind folded
   *  to with the big blind alone, effective stack at most
   *  fullTableSbStealMaxStackBB: share of hands that pot-raise instead of the
   *  engine's fold (flat; the risk premium does not narrow it). Never on the
   *  money bubble, hand-for-hand or in a satellite. 0 stands aside. Measured
   *  under a protocol frozen before running (ITEM4-PROTOCOL.md section B;
   *  6 and 8 handed, PLO4 and PLO5, 10/14/18 BB, 4,000 deal groups per cell,
   *  conserved prize equity): +0.0017 percent of the pool per hand pooled
   *  (SE 0.00015), no cell below -1 SE, and still positive against a big
   *  blind that re-shoves or calls its top half. */
  fullTableSbStealShare: number;
  /** Deepest effective stack (big blinds) the full-table small blind acts at. */
  fullTableSbStealMaxStackBB: number;
}

export const OMAHA_TOURNAMENT_FIRST_IN: OmahaTournamentFirstInParams = {
  headsUpShare: 1,
  blindVsBlindShare: 1,
  maxStackBB: 20,
  winnerTakeAllMaxStackBB: 30,
  maxTableSize: 3,
  bigBlindDefendShare: 0.75,
  bigBlindMaxPrice: 0.5,
  bigBlindClosingShare: 0.75,
  payJumpBlindVsBlindShare: 0.6,
  fullTableSbStealShare: 0.4,
  fullTableSbStealMaxStackBB: 20,
};

/** The players-dealt range the full-table small blind rule was measured at. */
const FULL_TABLE_MIN_DEALT = 4;
const FULL_TABLE_MAX_DEALT = 8;

export interface OmahaTournamentFirstInInput {
  /** The hand's percentile among Omaha hands of its size, 0 (worst) to 1. */
  percentile: number;
  position: PreflopPosition;
  /** Opponents still holding cards (all-in players included). */
  liveOpponents: number;
  /** Players dealt in at the table. */
  tableSize: number;
  effectiveStackBB: number;
  raises: number;
  limpers: number;
  callers: number;
  toCall: number;
  stack: number;
  pot: number;
  /** The engine's tournament risk premium for this decision (0 to 0.15; at most
   *  0.01 with two players left in the tournament). It narrows every share. */
  riskPremium: number;
  /** The table is All-In-Or-Fold: the engine's own AoF ranges stand. */
  allInOrFold: boolean;
  /** A satellite seat is locked: the engine's deliberate folds stand. */
  satelliteLocked: boolean;
  /** Players left in the whole tournament (trusted context; NaN when
   *  unknown). The rule acts only when every remaining player is at this
   *  table: on a real money bubble with other tables still running, the
   *  2026-11-13 evaluation (R3, seed 90005, 10 left, 9 paid) lost to the
   *  adaptive opponent in every cell, scored in ICM equity. */
  playersLeft: number;
  /** Paid places among the players left (trusted payout curve; NaN when
   *  unknown). Three-handed with one place paid (a winner-take-all spin) the
   *  full rule acts; with pay jumps and every player left paid only the
   *  small blind against the big blind alone acts, at payJumpBlindVsBlindShare
   *  (the 2026-11-13 R4 rejection rested on a scoring error: a busted player
   *  was valued at 0, not its locked prize); a money bubble or an unknown
   *  payout stands aside. Heads-up, ICM is chip-proportional and this does
   *  not apply. */
  paidPlacesLeft: number;
  /** Hole cards per hand. The full-table small blind rule acts only at 4 or 5
   *  (PLO4, PLO5: the evaluated variants); absent stands aside. */
  holeCount?: number;
  /** Trusted tournament context: the feed's near-bubble flag. */
  nearBubble?: boolean;
  /** Trusted tournament context: hand-for-hand is on or expected. */
  handForHand?: boolean;
  /** Trusted tournament context: the event is a satellite. */
  satellite?: boolean;
  /** W9A live tournament discipline gate & inputs (absent when W9A is inactive). */
  w9aTourneyActive?: boolean;
  w9aOpenRaiseTo?: number;
  isButton?: boolean;
  holeCards?: readonly Card[];
  pairwiseBf?: number;
  coveredByStackBehind?: boolean;
  bigBlind?: number;
  currentBet?: number;
  pricePot?: number;
  heroTotalChips?: number;
  raiserPosition?: PreflopPosition | null;
}

/** True when the full-table small blind rule, and not the short-handed rule,
 *  owns this table: four to eight players dealt with its share on. */
export function omahaSmallBlindStealTable(
  i: Pick<OmahaTournamentFirstInInput, 'tableSize'>,
  p: OmahaTournamentFirstInParams = OMAHA_TOURNAMENT_FIRST_IN
): boolean {
  return (
    p.fullTableSbStealShare > 0 &&
    i.tableSize >= FULL_TABLE_MIN_DEALT &&
    i.tableSize <= FULL_TABLE_MAX_DEALT
  );
}

/**
 * The replacement for a fold, or null when the fold stands. Callers apply it
 * only to Omaha high tournaments and only when the existing engine folded.
 */
export function omahaTournamentFirstIn(
  i: OmahaTournamentFirstInInput,
  p: OmahaTournamentFirstInParams = OMAHA_TOURNAMENT_FIRST_IN
): PreflopIntent | null {
  if (!(i.toCall > 0) || !Number.isFinite(i.percentile)) return null;
  if (i.allInOrFold || i.satelliteLocked) return null;

  const openIntent = (): PreflopIntent =>
    i.w9aTourneyActive === true &&
    typeof i.w9aOpenRaiseTo === 'number' &&
    Number.isFinite(i.w9aOpenRaiseTo) &&
    i.w9aOpenRaiseTo > 0
      ? { a: 'raiseTo', to: i.w9aOpenRaiseTo }
      : { a: 'jam' };

  if (omahaSmallBlindStealTable(i, p)) {
    // PLO4 and PLO5 only: PLO6 was not evaluated at these tables.
    if (i.holeCount !== 4 && i.holeCount !== 5) return null;
    // Never on the bubble, hand-for-hand or in a satellite.
    if (i.nearBubble === true || i.handForHand === true || i.satellite === true) return null;
    const left = i.playersLeft;
    const paid = i.paidPlacesLeft;
    // Unknown field or payout: stand aside.
    if (!(left >= 2) || !(paid >= 1)) return null;
    // The feed's near-bubble line (TournamentBrainContext), as evaluated.
    if (left > paid && left <= Math.max(paid + 1, Math.ceil(paid * 1.15))) return null;
    if (!(i.effectiveStackBB > 0) || i.effectiveStackBB > p.fullTableSbStealMaxStackBB) return null;
    if (i.raises === 0 && i.limpers === 0 && i.position === 'sb' && i.liveOpponents === 1)
      return i.percentile >= 1 - p.fullTableSbStealShare ? openIntent() : null;
    return null;
  }

  // W9A extended PLO4 / PLO5 / PLO6 short-handed & Spin / HU first-in and closing-BB defense:
  if (i.w9aTourneyActive === true && i.effectiveStackBB > W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB) {
    const activeSeats = resolveW9aActiveTableSeats({
      tableSize: i.tableSize,
      playersLeft: i.playersLeft,
      liveOpponents: i.liveOpponents,
      raises: i.raises,
      limpers: i.limpers,
      position: i.position,
    });
    if (
      i.raises === 0 &&
      i.limpers === 0 &&
      activeSeats <= 3 &&
      shouldW9aShortHandedOpenFirstIn({
        holeCards: i.holeCards,
        holeCount: i.holeCount,
        percentile: i.percentile,
        effectiveStartBB: i.effectiveStackBB,
        position: i.position,
        isButton: i.isButton === true,
        liveOpponents: i.liveOpponents,
        tableSize: activeSeats,
        playersLeft: i.playersLeft,
        raises: i.raises,
        limpers: i.limpers,
        pairwiseBf: i.pairwiseBf ?? 1,
        coveredByStackBehind: i.coveredByStackBehind,
      })
    ) {
      return openIntent();
    }
    if (
      i.position === 'bb' &&
      i.raises === 1 &&
      i.limpers === 0 &&
      i.callers === 0 &&
      i.liveOpponents === 1 &&
      typeof i.bigBlind === 'number' &&
      i.bigBlind > 0 &&
      typeof i.currentBet === 'number' &&
      shouldW9aDefendBigBlindClosingSingleOpen({
        holeCards: i.holeCards,
        holeCount: i.holeCount,
        percentile: i.percentile,
        toCall: i.toCall,
        currentBet: i.currentBet,
        bigBlind: i.bigBlind,
        stack: i.stack,
        heroTotalChips: i.heroTotalChips ?? i.stack + Math.max(0, i.currentBet - i.toCall),
        effectiveStartBB: i.effectiveStackBB,
        pricePot: i.pricePot ?? i.pot,
        raiserPosition: i.raiserPosition ?? null,
        activeTableSeats: activeSeats,
        pairwiseBf: i.pairwiseBf ?? 1,
      })
    ) {
      return { a: 'call' };
    }
  }

  if (!(i.tableSize >= 2) || i.tableSize > p.maxTableSize) return null;
  if (!(i.playersLeft >= 2) || i.playersLeft > i.tableSize) return null;
  const payJumps = i.tableSize > 2 && i.paidPlacesLeft !== 1;
  if (payJumps && !(i.paidPlacesLeft > 1 && i.paidPlacesLeft >= i.playersLeft)) return null;
  const ceilingBB = i.tableSize > 2 && !payJumps ? p.winnerTakeAllMaxStackBB : p.maxStackBB;
  if (!(i.effectiveStackBB > 0) || i.effectiveStackBB > ceilingBB) return null;
  // Two points of range for each point of the engine's own risk premium,
  // never more than half the range.
  const narrowed = Math.min(0.5, Math.max(0, i.riskPremium) * 2);
  const plays = (share: number) => share > 0 && i.percentile >= 1 - (share - narrowed);
  if (i.raises === 0 && i.limpers === 0) {
    // Under W9A at <= 10bb, short-stack unopened pots were already partitioned between
    // commit-opens, 2.0bb min-opens, and deliberate trash/high-BF folds; do not force junk opens.
    if (i.w9aTourneyActive === true && i.effectiveStackBB <= W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB) {
      return null;
    }
    if (i.position === 'sb' && i.liveOpponents === 1) {
      const share =
        i.tableSize <= 2
          ? p.headsUpShare
          : payJumps
            ? p.payJumpBlindVsBlindShare
            : p.blindVsBlindShare;
      return plays(share) ? openIntent() : null;
    }
    return null;
  }
  // With pay jumps the big blind keeps the engine's fold.
  if (payJumps) return null;
  if (
    i.position === 'bb' &&
    i.raises === 1 &&
    i.limpers === 0 &&
    i.callers === 0 &&
    i.liveOpponents === 1
  ) {
    if (i.w9aTourneyActive === true) return null;
    const call = Math.min(i.toCall, i.stack);
    const price = call / (i.pot + call);
    const share = i.tableSize <= 2 ? p.bigBlindDefendShare : p.bigBlindClosingShare;
    if (price <= p.bigBlindMaxPrice && plays(share)) return { a: 'call' };
  }
  return null;
}
