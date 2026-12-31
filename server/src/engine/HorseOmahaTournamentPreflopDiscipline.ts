/**
 * W9A: PLO4 / PLO5 / PLO6 Tournament Preflop Open Sizing, BB False `ploCommitZone` Fix,
 * 15-25bb Open-vs-3-Bet Commit-Defense Floor + `SPR < 0.45` OOP 4-Bet Commitment, and
 * Short-Handed / 3-Max Spin / 2-Left Spin HU / HU SNG Blind Defense (`PLO-OWNER lead-29 W9A`).
 *
 * Pure, deterministic, identity-blind source module:
 *  - Zero Math.random, zero fastRandom, zero Date.now
 *  - Identity-blind (one policy for every opponent, zero unshown hole-card reads)
 *  - Variant-calibrated across PLO4 (4 cards), PLO5 (5 cards), and PLO6 (6 cards)
 *    across all tournament formats (mtt, sng, spin 3-max & 2-left HU, hu_sng, pko,
 *    mystery_bounty, and satellite).
 */
import type { Card } from '../types.js';
import {
  omahaPreflopDefenceEquity,
  omahaPreflopDefenceRangeWidth,
  omahaPreflopDefenceShape,
} from './HorseOmahaPreflopReraiseDefence.js';
import type { PreflopPosition } from './HorsePreflop.js';

export const W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB = 10;
export const W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB = 28;
export const W9A_PLO_TOURNEY_MID_OPEN_CAP_BB = 45;
export const W9A_PLO_TOURNEY_FACING_CALL_COMMIT_RATIO = 0.28;
export const W9A_PLO_TOURNEY_OOP_FOUR_BET_MAX_SPR = 0.45;
export const W9A_PLO_TOURNEY_OOP_FOUR_BET_MIN_EQUITY = 0.48;
export const W9A_PLO_TOURNEY_HU_MAX_BB = 60;
export const W9A_PLO_TOURNEY_SPIN_BTN_MAX_BB = 50;
export const W9A_PLO_TOURNEY_MAX_LIGHT_THREE_BET_SHARE = 0.32;
export const W9A_PLO_TOURNEY_MIN_LIGHT_THREE_BET_EFF_BB = 25;
const PLAYABLE_OMAHA_MIN_SHAPE = -0.045;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const RANK_NUM: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

export interface W9aSurvivalRead {
  readonly active?: boolean;
  readonly pairwiseBf: number;
  readonly microStacksAlive: number;
  readonly runwayShoveBf: number | null;
  readonly hasReshoveStackBehind: boolean;
  readonly coveredByStackBehind: boolean;
  readonly coveredByEntrantInPot: boolean;
  readonly nearBubble: boolean;
}

export function isW9aOmahaTournamentActive(input: {
  readonly mode?: 'cash' | 'tournament';
  readonly isOmaha: boolean;
  readonly isPotLimit: boolean;
  readonly isFixedLimit?: boolean;
  readonly isHiLo?: boolean;
  readonly allInOrFold?: boolean;
  readonly holeCount?: number;
  readonly holeCards?: readonly Card[];
  readonly w8bTourneySurvival?: W9aSurvivalRead;
}): boolean {
  if (input.mode !== 'tournament') return false;
  if (!input.isOmaha || !input.isPotLimit) return false;
  if (input.isFixedLimit === true || input.isHiLo === true || input.allInOrFold === true) {
    return false;
  }
  const surv = input.w8bTourneySurvival;
  if (!surv || surv.active === false) return false;
  const hc = input.holeCount ?? input.holeCards?.length ?? 0;
  return hc === 4 || hc === 5 || hc === 6;
}

/**
 * Exact nonlinear Malmuth-Harville ICM required equity transformation:
 *   requiredEq = (potOdds * effBf) / (1 + potOdds * (effBf - 1))
 */
export function icmNonlinearRequiredEquity(potOdds: number, effBf: number): number {
  const p = clamp(fin(potOdds) ? potOdds : 1, 0, 1);
  const bf = fin(effBf) && effBf > 1 ? effBf : 1;
  if (p <= 0 || p >= 1 || bf <= 1) return p;
  return (p * bf) / (1 + p * (bf - 1));
}

/**
 * Scales pairwise tournament-life bubble factor for non-all-in preflop calls:
 *  - When a call leaves <= 35% of Hero's starting stack behind, Hero is pot-committed
 *    to the hand and pays the full pairwise bubble factor.
 *  - When a call leaves > 35% of Hero's starting stack behind (e.g., 1bb BB call off 15bb
 *    or 2bb min-3-bet call off 20bb), survival pressure scales smoothly with sqrt(riskShare).
 */
export function effectiveCallBubbleFactor(
  pairwiseBf: number,
  callChips: number,
  remainingStackBeforeCall: number,
  heroTotalChips: number
): number {
  const bf = fin(pairwiseBf) && pairwiseBf > 1 ? pairwiseBf : 1;
  if (bf <= 1) return 1;
  const total = Math.max(1, heroTotalChips);
  const call = clamp(callChips, 0, Math.max(0, remainingStackBeforeCall));
  const behindAfterCall = Math.max(0, remainingStackBeforeCall - call);
  if (behindAfterCall / total <= 0.35 || call >= remainingStackBeforeCall - 1e-6) {
    return bf;
  }
  const riskShare = clamp(call / total, 0, 1);
  return 1 + (bf - 1) * clamp(Math.sqrt(riskShare), 0.15, 1);
}

/**
 * Rejects structurally self-dead Omaha hands (quads in hand, trips in 4/5-card PLO,
 * 4+ of one suit in PLO4/PLO5, 5+ of one suit in PLO6, or 6-card completely rainbow rags).
 */
export function isStructurallySelfDeadOmahaHand(cards: readonly Card[] | undefined): boolean {
  if (!cards || cards.length < 4 || cards.length > 6) return false;
  const n = cards.length;
  const rankCounts = new Map<number, number>();
  const suitCounts = new Map<string, number>();
  let highCards = 0;

  for (const c of cards) {
    const r = RANK_NUM[c.rank] ?? 0;
    if (r <= 0) return true;
    if (r >= 10) highCards++;
    rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
  }

  let maxRank = 0;
  for (const cnt of rankCounts.values()) {
    if (cnt > maxRank) maxRank = cnt;
  }
  if (maxRank >= 4 || (n <= 5 && maxRank >= 3)) return true;

  let suitedPairs = 0;
  let maxSuit = 0;
  for (const cnt of suitCounts.values()) {
    if (cnt >= 2) suitedPairs++;
    if (cnt > maxSuit) maxSuit = cnt;
  }
  if ((n <= 5 && maxSuit >= 4) || maxSuit >= 5) return true;

  // In 6-card PLO, a 0-suit (4+1+1 offsuit impossible in 4 suits for 6 cards, except 3+1+1+1 with 0 clean 2-card suits
  // if self-blocked, or 2+2+1+1 scattered low cards): reject rainbow/dangler trash without any pair >= TT or connected cluster.
  if (n === 6 && suitedPairs === 0) return true;
  if (suitedPairs === 0 && highCards <= 1 && maxRank < 2) return true;

  return false;
}

/**
 * Verifies that an Omaha hand has playable connected or suited structure and is not
 * structurally self-dead (e.g. quads in hand, trips in 4/5-card PLO, 4+ of one suit in PLO4/5,
 * 5+ of one suit in PLO6, dangler-heavy low trash, or scattered rainbow offsuit rags).
 */
export function isPlayableConnectedOrSuitedOmahaHand(cards: readonly Card[]): boolean {
  const n = cards.length;
  if (n < 4 || n > 6) return false;

  const rankCounts = new Map<number, number>();
  const suitCounts = new Map<string, number>();
  const distinctRanks: number[] = [];
  let lowCardCount = 0;

  for (const c of cards) {
    const r = RANK_NUM[c.rank] ?? 0;
    if (r <= 0) return false;
    if (r <= 7) lowCardCount++;
    const prevR = rankCounts.get(r) ?? 0;
    if (prevR === 0) distinctRanks.push(r);
    rankCounts.set(r, prevR + 1);
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
  }

  let maxRankMult = 0;
  for (const count of rankCounts.values()) {
    if (count > maxRankMult) maxRankMult = count;
  }
  if (maxRankMult >= 4 || (n <= 5 && maxRankMult >= 3)) return false;

  let suitedPairs = 0;
  let maxSuitMult = 0;
  for (const count of suitCounts.values()) {
    if (count >= 2) suitedPairs++;
    if (count > maxSuitMult) maxSuitMult = count;
  }
  if ((n <= 5 && maxSuitMult >= 4) || maxSuitMult >= 5) return false;

  const hasHighPair = [...rankCounts.entries()].some(([r, cnt]) => cnt >= 2 && r >= 10);
  const hasPremiumPair = [...rankCounts.entries()].some(([r, cnt]) => cnt >= 2 && r >= 12);
  const hasSuitedAce = cards.some((c) => c.rank === 'A' && (suitCounts.get(c.suit) ?? 0) >= 2);
  const hasNutOrKingSuit = cards.some(
    (c) => (c.rank === 'A' || c.rank === 'K') && (suitCounts.get(c.suit) ?? 0) >= 2
  );

  if (lowCardCount > Math.floor(n / 2) && !hasSuitedAce && !hasPremiumPair) {
    return false;
  }

  if (omahaPreflopDefenceShape(cards) < PLAYABLE_OMAHA_MIN_SHAPE && !hasHighPair && !hasSuitedAce) {
    return false;
  }

  distinctRanks.sort((a, b) => a - b);
  const midHighRanks = distinctRanks.filter((r) => r >= 6);
  let hasTightThreeCardCluster = false;
  for (let i = 0; i + 2 < midHighRanks.length; i++) {
    if (midHighRanks[i + 2]! - midHighRanks[i]! <= 3) {
      hasTightThreeCardCluster = true;
      break;
    }
  }
  let hasTightFourCardRundown = false;
  for (let i = 0; i + 3 < midHighRanks.length; i++) {
    if (midHighRanks[i + 3]! - midHighRanks[i]! <= 4) {
      hasTightFourCardRundown = true;
      break;
    }
  }

  if (n === 6) {
    if (suitedPairs < 1) return false;
    return (
      (hasNutOrKingSuit && (suitedPairs >= 2 || hasTightThreeCardCluster || hasHighPair)) ||
      (hasPremiumPair && suitedPairs >= 1 && (hasTightThreeCardCluster || suitedPairs >= 2)) ||
      (suitedPairs >= 2 && (hasTightFourCardRundown || hasTightThreeCardCluster))
    );
  }

  return (
    hasSuitedAce ||
    (hasHighPair && suitedPairs >= 1) ||
    (suitedPairs >= 2 && (hasTightThreeCardCluster || hasNutOrKingSuit)) ||
    (suitedPairs >= 1 && hasTightThreeCardCluster) ||
    hasTightFourCardRundown
  );
}

/**
 * Upgrade 1 & Upgrade 2: Honest `ploCommitZone` trigger under W9A.
 *  - `unopened`: only ultra-short stacks (`effStartBB <= 10`) enter the short-stack open partition;
 *    `10 < effStartBB <= 28` opens `2.0-2.15bb` cleanly instead of `3.5-4.5bb` commit-opens.
 *  - `!unopened` (`raises >= 1`): triggers ONLY on the call cost (`callCommitRatio >= 0.28`),
 *    never on the hypothetical pot-3-bet cost (`potRaiseCost / stack`), eliminating the false
 *    `ploCommitZone` trap on `10-26bb` Big Blinds facing `2.0-3.0bb` opens and `20bb` IP openers
 *    facing `3bb -> 5bb` min-3-bets (`Spot #1`).
 */
export function shouldEnterW9aPloCommitZone(input: {
  readonly unopened: boolean;
  readonly effectiveStartBB: number;
  readonly toCall: number;
  readonly stack: number;
}): boolean {
  if (input.unopened) {
    return (
      input.effectiveStartBB > 0 && input.effectiveStartBB <= W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB
    );
  }
  const stack = Math.max(0, input.stack);
  if (!(stack > 0)) return true;
  const callCommitRatio = Math.min(Math.max(0, input.toCall), stack) / stack;
  return callCommitRatio >= W9A_PLO_TOURNEY_FACING_CALL_COMMIT_RATIO;
}

/**
 * Upgrade 1: Depth-aware deterministic PLO4 / PLO5 / PLO6 tournament preflop open sizing:
 *  - `10 < effBB <= 28`: `2.0bb-2.15bb` (`minRaise` / `2.0-2.15 * openUnit`)
 *  - `28 < effBB <= 45`: `2.2bb-2.5bb`
 *  - `effBB > 45`:       `2.5bb-3.0bb`
 *  - `effBB <= 10`:      `2.0bb` min-open (when called for non-commit steals; commit-opens use `potRaiseTo`).
 * Zero RNG, zero card-strength tell; clamped strictly to `[minRaiseTo, ceilingTo]`.
 */
export function computeW9aOmahaTournamentOpenRaiseTo(input: {
  readonly effectiveStartBB: number;
  readonly openUnit: number;
  readonly bigBlind: number;
  readonly currentBet: number;
  readonly toCall: number;
  readonly heroStack: number;
  readonly potRaiseTo: number;
  readonly limpers: number;
  readonly anteInPlay: boolean;
  readonly isButton: boolean;
  readonly position: PreflopPosition;
}): number {
  const unit =
    fin(input.openUnit) && input.openUnit > 0 ? input.openUnit : Math.max(1, input.bigBlind);
  const bb = fin(input.bigBlind) && input.bigBlind > 0 ? input.bigBlind : unit;
  const heroBet = Math.max(0, input.currentBet - input.toCall);
  const heroMaxTo = heroBet + Math.max(0, input.heroStack);
  const ceilingTo = Math.max(0, Math.min(input.potRaiseTo, heroMaxTo));
  const minRaiseStep = Math.max(unit, input.currentBet - heroBet, bb);
  const legalMinTo = Math.min(ceilingTo, Math.max(unit * 2, input.currentBet + minRaiseStep));

  if (ceilingTo <= legalMinTo + 1e-9) {
    return ceilingTo;
  }

  const eff = Math.max(0, input.effectiveStartBB);
  const lateStealSeat = input.isButton || input.position === 'sb';
  let mult: number;

  if (eff <= W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB) {
    mult = 2.0;
  } else if (eff <= W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB) {
    const t = clamp(
      (eff - W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB) /
        (W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB - W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB),
      0,
      1
    );
    const raw = 2.0 + 0.12 * t + (input.anteInPlay ? 0.03 : 0) - (lateStealSeat ? 0.02 : 0);
    mult = clamp(raw, 2.0, 2.15);
  } else if (eff <= W9A_PLO_TOURNEY_MID_OPEN_CAP_BB) {
    const t = clamp(
      (eff - W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB) /
        (W9A_PLO_TOURNEY_MID_OPEN_CAP_BB - W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB),
      0,
      1
    );
    const raw = 2.2 + 0.25 * t + (input.anteInPlay ? 0.05 : 0) - (lateStealSeat ? 0.03 : 0);
    mult = clamp(raw, 2.2, 2.5);
  } else {
    const t = clamp((eff - W9A_PLO_TOURNEY_MID_OPEN_CAP_BB) / 40, 0, 1);
    const raw = 2.5 + 0.42 * t + (input.anteInPlay ? 0.08 : 0) - (lateStealSeat ? 0.05 : 0);
    mult = clamp(raw, 2.5, 3.0);
  }

  const limperAdd =
    input.limpers > 0
      ? input.limpers * (eff <= W9A_PLO_TOURNEY_MIN_OPEN_CAP_BB ? 0.75 : 1.0) * unit
      : 0;
  const rawTarget = mult * unit + limperAdd;
  const wholeChips = Number.isInteger(bb) && bb >= 2;
  const snapped = wholeChips ? Math.round(rawTarget) : Math.round(rawTarget * 100) / 100;
  return clamp(snapped, legalMinTo, ceilingTo);
}

/**
 * Upgrade 1 (`effBB <= 10` short-stack unopened partition):
 *  - Keeps commit-open (`potRaiseTo`) ONLY for coordinated top hands that call a 3-bet jam at pairwise `BF`.
 *  - Uses `2.0bb` min-open for playable non-committing late/SB hands when `effBB >= 5.5` and `BF < 1.55`.
 *  - Folds unplayable or high-BF covered marginal hands so Horses never put 30%-35% of stack in to fold.
 */
export function evaluateW9aShortStackUnopenedPartition(input: {
  readonly holeCards?: readonly Card[];
  readonly strength: number;
  readonly percentile: number;
  readonly effectiveStartBB: number;
  readonly heroTotalChips: number;
  readonly pot: number;
  readonly potRaiseTo: number;
  readonly minOpenTo: number;
  readonly position: PreflopPosition;
  readonly isButton: boolean;
  readonly activeTableSeats: number;
  readonly liveOpponents: number;
  readonly pairwiseBf: number;
  readonly runwayShoveBf: number | null;
  readonly coveredByStackBehind: boolean;
}): { readonly kind: 'commit_pot_open' | 'min_open' | 'fold'; readonly to?: number } {
  const cards = input.holeCards;
  if (isStructurallySelfDeadOmahaHand(cards)) {
    return { kind: 'fold' };
  }

  const bf = Math.max(1, fin(input.runwayShoveBf) ? input.runwayShoveBf : input.pairwiseBf);
  const effBB = Math.max(0, input.effectiveStartBB);
  const coordinated =
    cards && cards.length >= 4
      ? isPlayableConnectedOrSuitedOmahaHand(cards)
      : input.strength >= 0.62;

  // Ultra-micro stack (<= 3.8bb): a 2bb raise and a pot raise are both pot-committing.
  if (effBB <= 3.8) {
    const eqVsCall =
      cards && cards.length >= 4
        ? (omahaPreflopDefenceEquity(cards, [], 0.62) ?? input.percentile)
        : input.percentile;
    const req = icmNonlinearRequiredEquity(0.38, bf);
    if ((coordinated || input.percentile >= 0.55) && eqVsCall >= req) {
      return { kind: 'commit_pot_open', to: input.potRaiseTo };
    }
    return { kind: 'fold' };
  }

  // Test whether the hand is a coordinated top hand that can call a 3-bet jam after committing `potRaiseTo`:
  const commitInvested = Math.min(input.heroTotalChips, input.potRaiseTo);
  const remainToCallJam = Math.max(0, input.heroTotalChips - commitInvested);
  const deadBlindsAndAntes = Math.max(0, input.pot);
  const totalJamPot = Math.max(1, 2 * input.heroTotalChips + deadBlindsAndAntes * 0.5);
  const jamCallPotOdds = remainToCallJam / totalJamPot;
  const reqEqVsReshove = icmNonlinearRequiredEquity(jamCallPotOdds, bf);
  const reshoveWidth =
    input.activeTableSeats <= 2 ? 0.28 : input.activeTableSeats === 3 ? 0.24 : 0.18;
  const eqVsReshove =
    cards && cards.length >= 4
      ? (omahaPreflopDefenceEquity(cards, [], reshoveWidth) ?? 0)
      : input.strength;

  if (
    coordinated &&
    input.percentile >= 0.66 &&
    input.strength >= 0.56 &&
    eqVsReshove >= reqEqVsReshove + 0.025
  ) {
    return { kind: 'commit_pot_open', to: input.potRaiseTo };
  }

  // Non-committing 2.0bb min-open option (risks 20%-32% instead of 35%-55% pot-open):
  const isHu = input.liveOpponents === 1 && input.activeTableSeats <= 2;
  const isStealSeat =
    isHu || input.isButton || input.position === 'sb' || input.position === 'late';
  const highBubbleCoverHazard = bf >= 1.5 && input.coveredByStackBehind;

  if (effBB >= 5.5 && !highBubbleCoverHazard && coordinated && isStealSeat) {
    const baseMinPct = isHu ? 0.3 : input.isButton || input.position === 'sb' ? 0.44 : 0.56;
    const bfTighten = Math.max(0, bf - 1) * 0.32;
    if (input.percentile >= clamp(baseMinPct + bfTighten, 0.25, 0.88)) {
      return { kind: 'min_open', to: input.minOpenTo };
    }
  }

  return { kind: 'fold' };
}

/**
 * Resolves effective active table seat count so a 3-max Spin after 3rd place busts
 * (`playersLeft === 2`, `liveOpponents === 1`) is treated as true 2-handed Heads-Up
 * even when `seatsPerTable` / `maxSeats` was 3.
 */
export function resolveW9aActiveTableSeats(input: {
  readonly tableSize?: number;
  readonly playersLeft?: number;
  readonly liveOpponents: number;
  readonly raises: number;
  readonly limpers: number;
  readonly position: PreflopPosition;
}): number {
  const rawTable = fin(input.tableSize) && input.tableSize >= 2 ? input.tableSize : Number.NaN;
  const left = fin(input.playersLeft) && input.playersLeft >= 2 ? input.playersLeft : Number.NaN;
  if (left === 2 && input.liveOpponents === 1) {
    return 2;
  }
  if (Number.isFinite(rawTable)) {
    return Number.isFinite(left) ? Math.min(rawTable, left) : rawTable;
  }
  if (
    input.raises === 0 &&
    input.limpers === 0 &&
    input.position === 'sb' &&
    input.liveOpponents === 1
  ) {
    return 2;
  }
  return Math.max(2, input.liveOpponents + 1);
}

/**
 * Upgrade 4A/4B/4C: Short-handed & Heads-Up unopened first-in predicate across PLO4, PLO5, and PLO6:
 *  - Heads-Up (`liveOpponents === 1 && activeTableSeats <= 2`, `10 < effBB <= 60`):
 *    opens playable / top-78% hands (`2.0-2.15bb` at `<=28bb`, `2.2-2.8bb` deeper), eliminating
 *    the `36%-49%` PLO5/PLO6 HU SB open-fold anomaly and weak offsuit SB limp-folds.
 *  - 3-Handed Spin / 3-Max Button (`activeTableSeats === 3`, `isButton`, `10 < effBB <= 50`):
 *    opens top `52%-58%` connected/suited hands narrowed by `pairwiseBf` on pay-jump FTs,
 *    eliminating the `72%` 3-max Spin Button open-fold leak across PLO4, PLO5, and PLO6.
 *  - 3-Handed SB folded to (`activeTableSeats === 3`, `position === 'sb'`, `liveOpponents === 1`, `10 < effBB <= 50`):
 *    opens top `60%-66%` playable hands narrowed by `pairwiseBf` to `2.0-2.5bb`.
 */
export function shouldW9aShortHandedOpenFirstIn(input: {
  readonly holeCards?: readonly Card[];
  readonly holeCount?: number;
  readonly percentile: number;
  readonly effectiveStartBB: number;
  readonly position: PreflopPosition;
  readonly isButton: boolean;
  readonly liveOpponents: number;
  readonly tableSize?: number;
  readonly playersLeft?: number;
  readonly raises: number;
  readonly limpers: number;
  readonly pairwiseBf: number;
  readonly coveredByStackBehind?: boolean;
}): boolean {
  if (input.raises !== 0 || input.limpers !== 0) return false;
  if (!fin(input.percentile) || !(input.effectiveStartBB > W9A_PLO_TOURNEY_SHORT_COMMIT_MAX_BB)) {
    return false;
  }
  if (isStructurallySelfDeadOmahaHand(input.holeCards)) return false;

  const activeSeats = resolveW9aActiveTableSeats({
    tableSize: input.tableSize,
    playersLeft: input.playersLeft,
    liveOpponents: input.liveOpponents,
    raises: input.raises,
    limpers: input.limpers,
    position: input.position,
  });
  const hc = input.holeCount ?? input.holeCards?.length ?? 4;
  const playable =
    input.holeCards && input.holeCards.length >= 4
      ? isPlayableConnectedOrSuitedOmahaHand(input.holeCards)
      : input.percentile >= 0.42;
  const bf = Math.max(1, fin(input.pairwiseBf) ? input.pairwiseBf : 1);

  // (1) True Heads-Up (including 2-left HU phase of a 3-max Spin): up to effBB <= 60
  if (
    activeSeats <= 2 &&
    input.liveOpponents === 1 &&
    (input.position === 'sb' || input.isButton)
  ) {
    if (input.effectiveStartBB > W9A_PLO_TOURNEY_HU_MAX_BB) return false;
    // Top ~78% share (`percentile >= 0.22`), or any playable connected/suited Omaha structure:
    if (playable) return true;
    return input.percentile >= (hc >= 6 ? 0.25 : hc === 5 ? 0.23 : 0.22);
  }

  // (2) 3-Max Spin / 3-Handed Final Table Button: 10 < effBB <= 50
  const isThreeMaxButton =
    activeSeats === 3 && input.liveOpponents === 2 && (input.isButton || input.position === 'late');
  if (isThreeMaxButton) {
    if (input.effectiveStartBB > W9A_PLO_TOURNEY_SPIN_BTN_MAX_BB) return false;
    // Top 54%-58% connected/suited percentile, narrowed by pairwiseBf on pay-jump final tables:
    const baseShare = hc === 4 ? 0.57 : hc === 5 ? 0.55 : 0.53;
    const bfNarrow =
      Math.max(0, bf - 1) * 0.28 + (bf >= 1.35 && input.coveredByStackBehind ? 0.08 : 0);
    const targetShare = clamp(baseShare - bfNarrow, 0.22, baseShare);
    const minPct = 1 - targetShare;
    if (
      playable &&
      input.holeCards &&
      input.holeCards.length >= 4 &&
      (omahaPreflopDefenceEquity(input.holeCards, [], 0.5) ?? 0) >=
        0.475 + Math.max(0, bf - 1) * 0.12
    ) {
      return true;
    }
    if (hc >= 5 && input.percentile < 0.6 && !playable) return false;
    return input.percentile >= minPct && (playable || input.percentile >= 0.56);
  }

  // (3) 3-Max Spin / 3-Handed SB folded to (BB alone): 10 < effBB <= 50
  if (activeSeats === 3 && input.position === 'sb' && input.liveOpponents === 1) {
    if (input.effectiveStartBB > W9A_PLO_TOURNEY_SPIN_BTN_MAX_BB) return false;
    const baseShare = hc === 4 ? 0.66 : hc === 5 ? 0.63 : 0.6;
    const bfNarrow =
      Math.max(0, bf - 1) * 0.3 + (bf >= 1.35 && input.coveredByStackBehind ? 0.08 : 0);
    const targetShare = clamp(baseShare - bfNarrow, 0.24, baseShare);
    const minPct = 1 - targetShare;
    if (!playable && input.percentile < 0.58) return false;
    return input.percentile >= minPct;
  }

  return false;
}

/**
 * Upgrade 4: Eliminates `SB limp -> fold to normal iso-raise` burn in HU / Spins / BvB.
 * Only hands with playable connected/suited structure AND sufficient card-ID equity (`>= 36%`)
 * to call a `3bb` iso-raise IP are permitted to open-limp SB when not raised.
 */
export function canW9aOmahaSbLimpCallIso(holeCards: readonly Card[] | undefined): boolean {
  if (!holeCards || holeCards.length < 4 || holeCards.length > 6) return false;
  if (isStructurallySelfDeadOmahaHand(holeCards)) return false;
  if (!isPlayableConnectedOrSuitedOmahaHand(holeCards)) return false;
  const eq = omahaPreflopDefenceEquity(holeCards, [], 0.28);
  return eq !== null && fin(eq) && eq >= 0.36;
}

/**
 * Upgrade 4: Prices SB limper IP facing a single BB iso-raise (`raises === 1`) across PLO4, PLO5, PLO6.
 */
export function shouldW9aCallSbLimpFacingIsoRaise(input: {
  readonly holeCards?: readonly Card[];
  readonly toCall: number;
  readonly stack: number;
  readonly heroTotalChips: number;
  readonly pricePot: number;
  readonly pairwiseBf: number;
  readonly isoRaiserWidth?: number;
}): boolean {
  const cards = input.holeCards;
  if (!cards || cards.length < 4 || cards.length > 6) return false;
  if (isStructurallySelfDeadOmahaHand(cards)) return false;
  if (!isPlayableConnectedOrSuitedOmahaHand(cards)) return false;

  const call = Math.min(Math.max(0, input.toCall), Math.max(0, input.stack));
  if (!(call > 0) || !(input.pricePot > 0)) return false;
  const potAfterCall = input.pricePot + call;
  const potOdds = call / potAfterCall;
  if (potOdds > 0.35 + 1e-9) return false;

  const callBf = effectiveCallBubbleFactor(
    input.pairwiseBf,
    call,
    input.stack,
    input.heroTotalChips
  );
  const icmReq = icmNonlinearRequiredEquity(potOdds, callBf);
  const width = clamp(fin(input.isoRaiserWidth) ? input.isoRaiserWidth : 0.28, 0.14, 0.65);
  const eq = omahaPreflopDefenceEquity(cards, [], width);
  if (eq === null || !fin(eq)) return false;

  const sprAfterCall = Math.max(0, input.stack - call) / potAfterCall;
  const depthFactor = clamp(sprAfterCall / 3.5, 0.2, 1);
  const cardMargin = 0.012 * Math.max(0, cards.length - 4);
  const shapeCredit = clamp(omahaPreflopDefenceShape(cards) * 0.25, -0.015, 0.015);
  const ipMargin = Math.max(0.005, (0.018 + cardMargin) * depthFactor - shapeCredit);

  return eq + 1e-9 >= icmReq + ipMargin;
}

/**
 * Upgrade 2 & Upgrade 4: Prices Big Blind closing action facing a single `2.0-3.5bb` open
 * across PLO4, PLO5, and PLO6 (`HU <= 60bb`, `3-Max Spin`, `MTT`, `PKO`, `Satellite`) on:
 *   icmReq = (potOdds * effBF) / (1 + potOdds * (effBF - 1))
 * plus variant-calibrated 4/5/6-card postflop realization (`isPlayableConnectedOrSuitedOmahaHand`).
 */
export function shouldW9aDefendBigBlindClosingSingleOpen(input: {
  readonly holeCards?: readonly Card[];
  readonly holeCount?: number;
  readonly percentile: number;
  readonly toCall: number;
  readonly currentBet: number;
  readonly bigBlind: number;
  readonly stack: number;
  readonly heroTotalChips: number;
  readonly effectiveStartBB: number;
  readonly pricePot: number;
  readonly raiserPosition: PreflopPosition | null;
  readonly activeTableSeats: number;
  readonly pairwiseBf: number;
  readonly bountyOverlayBB?: number;
  readonly coversRaiser?: boolean;
  readonly raiserBustable?: boolean;
  readonly tightOpener?: boolean;
  readonly wideOpener?: boolean;
}): boolean {
  const bb = fin(input.bigBlind) && input.bigBlind > 0 ? input.bigBlind : 1;
  const call = Math.min(Math.max(0, input.toCall), Math.max(0, input.stack));
  if (!(call > 0) || !(input.stack > 0) || !(input.pricePot > 0)) return false;

  const openToBB = input.currentBet / bb;
  if (openToBB > 3.65 + 1e-6) return false;

  // Respect callCommitRatio < 0.28 for flat-call defense (larger calls are all-in/commit calls):
  if (call / input.stack >= W9A_PLO_TOURNEY_FACING_CALL_COMMIT_RATIO) return false;

  const cards = input.holeCards;
  if (isStructurallySelfDeadOmahaHand(cards)) return false;

  const hc = input.holeCount ?? cards?.length ?? 4;
  const playable =
    cards && cards.length >= 4
      ? isPlayableConnectedOrSuitedOmahaHand(cards)
      : input.percentile >= 0.44;

  const bountyChips =
    input.coversRaiser === true &&
    input.raiserBustable === true &&
    fin(input.bountyOverlayBB) &&
    input.bountyOverlayBB > 0
      ? input.bountyOverlayBB * bb
      : 0;
  const potAfterCall = input.pricePot + call + bountyChips;
  const potOdds = call / Math.max(1, potAfterCall);

  // Structural discipline: 5/6-card OOP flats against larger pot-opens require coordinated/suited structure;
  // against a cheap <=2.2bb min-open laying <=22% pot odds, upper-half hands without self-dead cards may also defend.
  const bbIsIpPostflop = input.raiserPosition === 'sb' && input.activeTableSeats >= 3;
  if (!playable) {
    if (hc >= 6 && !(potOdds <= 0.21 && input.percentile >= 0.4)) return false;
    if (hc === 5 && !(potOdds <= 0.22 && input.percentile >= 0.35)) return false;
    if (hc === 4 && !(potOdds <= 0.23 && input.percentile >= 0.3)) return false;
  }

  const callBf = effectiveCallBubbleFactor(
    input.pairwiseBf,
    call,
    input.stack,
    input.heroTotalChips
  );
  const icmReq = icmNonlinearRequiredEquity(potOdds, callBf);

  let openerWidth =
    input.activeTableSeats <= 2
      ? 0.72
      : input.activeTableSeats === 3
        ? input.raiserPosition === 'sb'
          ? 0.58
          : 0.52
        : input.raiserPosition === 'sb'
          ? 0.46
          : input.raiserPosition === 'late'
            ? 0.38
            : input.raiserPosition === 'middle'
              ? 0.25
              : 0.17;
  if (input.tightOpener === true) openerWidth *= 0.72;
  else if (input.wideOpener === true) openerWidth = Math.min(0.82, openerWidth * 1.25);
  openerWidth = clamp(openerWidth, 0.12, 0.82);

  const eq =
    cards && cards.length >= 4
      ? omahaPreflopDefenceEquity(cards, [], openerWidth)
      : 0.34 + 0.28 * input.percentile;
  if (eq === null || !fin(eq)) return false;

  const effBehind = Math.max(
    0,
    Math.min(input.stack - call, Math.max(0, input.effectiveStartBB * bb - input.currentBet))
  );
  const sprAfterCall = effBehind / Math.max(1, input.pricePot + call);
  const depthScale = clamp(sprAfterCall / 3.5, 0.25, 1.0);
  const variantOopAdd = 0.014 * Math.max(0, hc - 4);
  const baseRealizationMargin = (bbIsIpPostflop ? 0.018 : 0.05) + variantOopAdd;
  const shapeCredit =
    cards && cards.length >= 4 ? clamp(omahaPreflopDefenceShape(cards) * 0.25, -0.015, 0.015) : 0;
  const requiredEq = icmReq + Math.max(0.01, baseRealizationMargin * depthScale - shapeCredit);

  return eq + 1e-9 >= requiredEq;
}

/**
 * Blocks uncalibrated light PLO bluff 3-bets and bluff squeezes in tournaments when
 * they commit >= 32% of stack, occur at shallow <= 25bb stacks, lack playable structure,
 * or face high bubble-factor cover risk.
 */
export function shouldBlockW9aOmahaLightThreeBet(input: {
  readonly holeCards?: readonly Card[];
  readonly proposedRaiseTo: number;
  readonly heroTotalChips: number;
  readonly effectiveStartBB: number;
  readonly pairwiseBf: number;
  readonly coveredByEntrantInPot: boolean;
}): boolean {
  if (input.effectiveStartBB <= W9A_PLO_TOURNEY_MIN_LIGHT_THREE_BET_EFF_BB) return true;
  if (
    input.proposedRaiseTo / Math.max(1, input.heroTotalChips) >=
    W9A_PLO_TOURNEY_MAX_LIGHT_THREE_BET_SHARE
  ) {
    return true;
  }
  if (input.pairwiseBf >= 1.3 && input.coveredByEntrantInPot) return true;
  if (isStructurallySelfDeadOmahaHand(input.holeCards)) return true;
  if (
    input.holeCards &&
    input.holeCards.length >= 4 &&
    !isPlayableConnectedOrSuitedOmahaHand(input.holeCards)
  ) {
    return true;
  }
  return false;
}

/**
 * Upgrade 3: Prices an Omaha tournament opener facing a 3-bet (`raises === 2`) across
 * PLO4, PLO5, and PLO6 (`MTT`, `Spin`, `HU SNG`, `PKO`, `Mystery Bounty`, `Satellite`)
 * using exact card-ID Monte Carlo equity (`omahaPreflopDefenceEquity`) and nonlinear
 * Malmuth-Harville ICM required equity:
 *  - Rescues `15-25bb` `Open -> Fold to 3-Bet` dead-zone folds (including `Spot #1` `3bb -> 5bb` IP).
 *  - Upgrades `sprAfterCall < 0.45` OOP continuations with `equity >= 0.48 + icmMargin` to
 *    pot-4-bet commitment (`'four_bet'`) instead of flatting `67%` of stack OOP into `SPR 0.20`.
 */
export function evaluateW9aOmahaOpenerFacingThreeBet(input: {
  readonly holeCards?: readonly Card[];
  readonly toCall: number;
  readonly currentBet: number;
  readonly bigBlind: number;
  readonly stack: number;
  readonly heroTotalChips: number;
  readonly effectiveStartBB: number;
  readonly pricePot: number;
  readonly inPosition: boolean;
  readonly activeTableSeats: number;
  readonly pairwiseBf: number;
  readonly reopenAllowed: boolean;
  readonly raiserIsAllIn: boolean;
  readonly bountyOverlayBB?: number;
  readonly coversRaiser?: boolean;
  readonly raiserBustable?: boolean;
  readonly reraiseRate?: number | null;
  readonly tightReRaiser?: boolean;
  readonly wideReRaiser?: boolean;
}): 'four_bet' | 'call' | 'fold' | null {
  const cards = input.holeCards;
  if (!cards || cards.length < 4 || cards.length > 6) return null;

  const bb = fin(input.bigBlind) && input.bigBlind > 0 ? input.bigBlind : 1;
  const call = Math.min(Math.max(0, input.toCall), Math.max(0, input.stack));
  if (!(call > 0) || !(input.stack > 0) || !(input.pricePot > 0)) return null;

  const heroInvested = Math.max(0, input.heroTotalChips - input.stack);
  const effTotal = Math.max(1, Math.min(input.heroTotalChips, input.effectiveStartBB * bb));
  const investedEffectiveShare = Math.min(heroInvested, effTotal) / effTotal;

  const bountyChips =
    input.coversRaiser === true &&
    input.raiserBustable === true &&
    fin(input.bountyOverlayBB) &&
    input.bountyOverlayBB > 0
      ? input.bountyOverlayBB * bb
      : 0;
  const potAfterCall = input.pricePot + call + bountyChips;
  const potOdds = call / Math.max(1, potAfterCall);

  if (potOdds > 0.42 + 1e-9) return 'fold';
  if (isStructurallySelfDeadOmahaHand(cards)) return 'fold';

  const playable = isPlayableConnectedOrSuitedOmahaHand(cards);
  if (!playable && investedEffectiveShare < 0.24 && !(input.inPosition && potOdds <= 0.21)) {
    return 'fold';
  }

  const basePrior =
    input.activeTableSeats <= 2 ? 0.11 : input.activeTableSeats === 3 ? 0.09 : 0.075;
  let rate = fin(input.reraiseRate) && input.reraiseRate > 0 ? input.reraiseRate : basePrior;
  if (!fin(input.reraiseRate)) {
    if (input.tightReRaiser === true) rate *= 0.65;
    else if (input.wideReRaiser === true) rate = Math.min(0.28, rate * 1.6);
  }
  const villainWidth = clamp(omahaPreflopDefenceRangeWidth(rate, 2), 0.07, 0.52);

  const equity = omahaPreflopDefenceEquity(cards, [], villainWidth);
  if (equity === null || !fin(equity)) return null;

  const callBf = effectiveCallBubbleFactor(
    input.pairwiseBf,
    call,
    input.stack,
    input.heroTotalChips
  );
  const icmRequiredEq = icmNonlinearRequiredEquity(potOdds, callBf);
  const icmMargin = Math.max(0, icmRequiredEq - potOdds);

  const villainBehindEst = Math.max(0, input.effectiveStartBB * bb - input.currentBet);
  const effBehindAfterCall = Math.max(0, Math.min(input.stack - call, villainBehindEst));
  const sprAfterCall = effBehindAfterCall / Math.max(1, input.pricePot + call);

  const shapeCredit = clamp(omahaPreflopDefenceShape(cards) * 0.25, -0.015, 0.015);
  const postflopMargin = Math.max(
    0,
    clamp(sprAfterCall, 0, 1.2) *
      ((input.inPosition ? 0.014 : 0.042) + 0.008 * Math.max(0, cards.length - 4)) -
      shapeCredit
  );

  if (equity + 1e-9 < icmRequiredEq + postflopMargin) {
    return 'fold';
  }

  // Upgrade `sprAfterCall < 0.45` OOP dead flats (and high-equity shallow IP commits) to pot-4-bet commitment:
  const canPotFourBet =
    input.reopenAllowed && !input.raiserIsAllIn && input.stack > call + 0.005 && potOdds > 0.15;
  if (
    canPotFourBet &&
    sprAfterCall < W9A_PLO_TOURNEY_OOP_FOUR_BET_MAX_SPR &&
    playable &&
    equity + 1e-9 >= (input.inPosition ? 0.5 : W9A_PLO_TOURNEY_OOP_FOUR_BET_MIN_EQUITY) + icmMargin
  ) {
    return 'four_bet';
  }

  return 'call';
}
