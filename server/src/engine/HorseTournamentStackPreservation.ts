/**
 * Track W8B: Tournament Pairwise ICM, Stack-Preservation, Making-The-Money (Bubble),
 * Pay-Ladder & Satellite Survival Engine across NLH, PLO4, PLO5, PLO6
 * (Regular MTTs, PKOs, Mystery Bounties, Flat Bounties, and Satellites).
 *
 * Pure, deterministic, identity-blind source module:
 *  - Purely functional (no RNG calls, no wall-clock reads)
 *  - Identity-blind (reads public seat stacks, cards, bets, and tournament payouts only)
 *  - Never mutates caller GameState or gs.tournament in place
 *  - Bounded < 1.0 ms CPU budget across all field sizes (exact 2^N Malmuth-Harville
 *    for <= 10 players, blind-runway satellite seat equity for <= 60 satellite seats,
 *    and 32-point permutation-invariant Plackett-Luce quadrature for 11+ multi-table fields).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import { holdemPreflopScore } from './HorseEval.js';
import { holdemClass } from './HorseGtoOpeningRanges.js';
import {
  HOLDEM_CLASSES,
  holdemClassOf,
  holdemOpenJamRange,
  holdemTopRange,
  noteAllInCallWakeContext,
  rejamWidth,
  setHoldemAllInCallIsoFrame,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  deductPkoBustCostFromBountyOverlay,
  hasFundedTournamentBounty,
  isSinglePaidWinnerTakeAllStage,
  tournamentDecisionNowMs,
} from './HorseTournamentIcmAndPkoContinuity.js';
import { isPlayableConnectedOrSuitedOmahaHand } from './HorseOmahaHuCashAndCommitDefense.js';
import {
  omahaPreflopDefenceEquity,
  omahaPreflopDefenceRangeWidth,
} from './HorseOmahaPreflopReraiseDefence.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { satelliteSeatEquity } from './HorseSatelliteSeatEquity.js';
import {
  clearTournamentUtilityPostflopEquityRead,
  payoutWeightOfPools,
} from './HorseTournamentUtility.js';
import { isFlatPayoutCurve, pairwiseBubbleFactor, withIcmBustPaysPlace } from './IcmModel.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';

/** Smooth pre-bubble onset ratio (`playersLeft <= ceil(spotsPaid * 1.35)`). */
export const W8B_PRE_BUBBLE_ONSET_RATIO = 1.35;
/** Extended pre-bubble onset ratio for multi-seat satellites (`playersLeft <= ceil(K * 1.50)`). */
export const W8B_SATELLITE_ONSET_RATIO = 1.5;
/** Satellite seat-locked pairwise bubble factor ceiling (`loss / gain` in seat probability). */
export const W8B_SATELLITE_MAX_BUBBLE_FACTOR = 8.0;
/** Regular MTT / bounty pairwise bubble factor ceiling. */
export const W8B_MTT_MAX_BUBBLE_FACTOR = 5.0;
/** Minimum pairwise BF at which lone-jam calls (`chart_bb_defend`) enforce exact ICM required equity. */
export const W8B_LONE_JAM_CALL_MIN_BF = 1.18;
/** Minimum pairwise BF at which `<= 15bb` first-in open-jams apply runway-dampened `BF_shove` with micro-stacks alive. */
export const W8B_OPEN_JAM_RUNWAY_MIN_BF = 1.25;
/** Micro-stack ceiling in big blinds (`<= min(6bb, 0.50 * heroBB)`) for imminent bubble/ladder bust pressure. */
export const W8B_MICRO_STACK_MAX_BB = 6.0;
/** Micro-stack ceiling as a fraction of Hero's stack (`<= min(6bb, 0.50 * heroBB)`). */
export const W8B_MICRO_STACK_HERO_SHARE = 0.5;
/** Runway M floor and span for first-in `BF_shove = 1 + (BF - 1) * clamp((M - 2) / 6, 0.20, 0.80) * microFactor`. */
export const W8B_RUNWAY_M_FLOOR = 2.0;
export const W8B_RUNWAY_M_SPAN = 6.0;
export const W8B_RUNWAY_DAMP_MIN = 0.2;
export const W8B_RUNWAY_DAMP_MAX = 0.8;
/** Non-all-in tournament light 3-bet / squeeze stack-share ceiling (`32%` of Hero's total stack). */
export const W8B_MAX_LIGHT_THREE_BET_STACK_SHARE = 0.32;
/** Effective depth (in big blinds) at or below which light tournament 3-bets must either jam high-FE blockers or fold. */
export const W8B_SHALLOW_THREE_BET_JAM_OR_FOLD_BB = 26;
/** Maximum pairwise BF at which `12-16bb` reshove-vulnerable hands (`33-77, A2s-A9s`) or `<=26bb` blocker 3-bet jams shove. */
export const W8B_DIRECT_SHOVE_MAX_BF = 1.45;
/** Pairwise BF above which marginal non-premium opens into covering stacks with dying micro-stacks open-fold. */
export const W8B_HIGH_PRESSURE_OPEN_FOLD_BF = 1.55;
/** OOP non-all-in `p.call_open_bar` flat stack-cost cap (`>= 25%` of stack) when `pairwiseBF >= 1.45` and covered. */
export const W8B_OOP_BUBBLE_FLAT_MAX_STACK_SHARE = 0.25;
/** Pairwise BF threshold for short-all-in floor guard, NLH bubble survival, and EP/CO fragile open-folds. */
export const W8B_SURVIVAL_GATE_BF = 1.35;
/** Lowered PLO4/PLO5/PLO6 tournament pairwise BF survival onset (`1.15`, closing the `1.15-1.35` near-bubble/FT gap). */
export const W9B_OMAHA_SURVIVAL_MIN_BF = 1.15;
/** Pairwise BF threshold (`1.18`) for capping non-premium `> 32%`-stack PLO pot-limit light 3-bets & squeezes. */
export const W9B_OMAHA_LIGHT_THREE_BET_MIN_BF = 1.18;
/** Pairwise BF threshold (`1.22`) for blocking uncoordinated `>= 20%`-stack OOP PLO cold-calls. */
export const W9B_OMAHA_OOP_FLAT_MIN_BF = 1.22;
/** Pairwise BF threshold (`1.32`) for unopened (`raises === 0`) PLO bubble pot-open protection with micro-stacks alive. */
export const W9B_OMAHA_UNOPENED_BUBBLE_MIN_BF = 1.32;
/** Minimum opponent stack-commitment share (`85%`) qualifying as a covered bounty knockout opportunity. */
export const W9B_BOUNTY_COMMIT_THRESHOLD = 0.85;
/** Minimum uncapped stack depth (in big blinds) behind Hero creating an overcall / isolation side-pot hazard. */
export const W8B_UNCAPPED_BEHIND_MIN_BB = 8.0;
/** Per-seat wake-behind isolation / overcall equity realization discount when Hero is not capped all-in. */
export const W8B_WAKE_BEHIND_PER_SEAT_DISCOUNT = 0.032;
/** Maximum cumulative wake-behind / live-multiway equity realization discount. */
export const W8B_WAKE_BEHIND_MAX_DISCOUNT = 0.115;
/** Covered active Mystery Bounty minimum survival weight (busting forfeits both regular ladder and future chest draws). */
export const W8B_COVERED_ACTIVE_MYSTERY_MIN_WEIGHT = 0.85;

type TournamentSnapshot = NonNullable<HorseGameStateV2['tournament']>;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

let activeStackPreservationFrame = false;

/**
 * Live-on W8B activation gate:
 *  - Active in live production (`omahaOpponentLifetimeHud: true`, `tournamentUtilityStackScaledMargin: true`,
 *    `holdemTournamentAllInCallIsPriced: true` in `docs/horse-option-switch-state.json`).
 *  - Off (`false`) when `opts = {}` (`horse-flag-off-check.sh` -> 0 baseline changes) AND when
 *    `{ tournamentUtilityStackScaledMargin: true }` is probed in single-switch isolation tests.
 */
export function isTournamentStackPreservationActive(
  opts?: {
    readonly omahaOpponentLifetimeHud?: unknown;
    readonly tournamentUtilityStackScaledMargin?: unknown;
    readonly holdemTournamentAllInCallIsPriced?: unknown;
  } | null
): boolean {
  if (!opts) return false;
  if (opts.omahaOpponentLifetimeHud === true) return true;
  return (
    opts.tournamentUtilityStackScaledMargin === true &&
    opts.holdemTournamentAllInCallIsPriced === true
  );
}

export function setTournamentStackPreservationFrame(active: boolean): boolean {
  const prev = activeStackPreservationFrame;
  activeStackPreservationFrame = active;
  setHoldemAllInCallIsoFrame(active);
  clearTournamentUtilityPostflopEquityRead();
  return prev;
}

export function isTournamentStackPreservationFrameActive(): boolean {
  return activeStackPreservationFrame;
}

/** Strong `12-22bb` NLH hands that min-raise `2.0-2.2bb` and price `<= 22bb` reshove calls on pot odds + pairwise BF. */
const STRONG_MIN_RAISE_HOLD_CLASSES: ReadonlySet<string> = new Set([
  'AA',
  'KK',
  'QQ',
  'JJ',
  'TT',
  '99',
  '88',
  'AKs',
  'AQs',
  'AJs',
  'ATs',
  'KQs',
  'AKo',
  'AQo',
  'AJo',
]);

/** Reshove-vulnerable medium pairs & suited-Ace blockers (`12-16bb`) that keep direct open-shove when `BF < 1.45`. */
const DIRECT_SHOVE_BLOCKER_OR_PAIR_CLASSES: ReadonlySet<string> = new Set([
  '77',
  '66',
  '55',
  '44',
  '33',
  '22',
  'A9s',
  'A8s',
  'A7s',
  'A6s',
  'A5s',
  'A4s',
  'A3s',
  'A2s',
]);

/** Fragile offsuit hands at `12-19bb` in EP/MP (or CO under pay-jump pressure) that open-fold instead of raise-folding. */
const FRAGILE_OFFSUIT_EARLY_MID_CLASSES: ReadonlySet<string> = new Set([
  'QTo',
  'K9o',
  'JTo',
  'Q9o',
  'K8o',
  'J9o',
  'T9o',
  'A8o',
  'A7o',
  'A6o',
  'K7o',
  'Q8o',
  'J8o',
  'T8o',
  '98o',
]);

/** High-fold-equity blocker / playable value-wedge classes eligible to 3-bet jam at `<= 26bb` when `BF < 1.45`. */
const SHALLOW_THREE_BET_JAM_BLOCKER_CLASSES: ReadonlySet<string> = new Set([
  'A5s',
  'A4s',
  'A3s',
  'A2s',
  'A9s',
  'A8s',
  'A7s',
  'A6s',
  'KQs',
  'KJs',
  'QJs',
  '77',
  '66',
  '55',
]);

/** True monsters allowed to enter a cold 4-bet / `raises >= 2` all-in war with 0 chips invested (`QQ+, AKs`, plus `JJ/AKo` at low BF). */
const COLD_FOUR_BET_ULTRA_PREMIUM_CLASSES: ReadonlySet<string> = new Set(['AA', 'KK', 'QQ', 'AKs']);

export interface ReconciledTournamentField {
  readonly stacks: number[];
  readonly heroIdx: number;
  readonly playersLeft: number;
  readonly spotsPaid: number;
  readonly isSatellite: boolean;
  readonly payouts: number[];
  readonly microStacksAlive: number;
  readonly minOtherStackBB: number;
}

export interface PairwiseTournamentBfRead {
  readonly bubbleFactor: number;
  readonly rawPairwiseBf: number;
  readonly regularPoolWeight: number;
  readonly spotsPaid: number;
  readonly playersLeft: number;
  readonly isSatellite: boolean;
  readonly microStacksAlive: number;
  readonly minOtherStackBB: number;
  readonly heroCoversCounterparty: boolean;
  readonly coveredBountyOverlayChips: number;
}

function playerTotalChips(p: SeatPlayer): number {
  const stack = fin(p.stack) ? Math.max(0, p.stack) : 0;
  const bet = fin(p.bet) ? Math.max(0, p.bet) : 0;
  const inv = fin(p.totalInvested) ? Math.max(bet, p.totalInvested) : bet;
  return Math.max(0, stack + inv);
}

/**
 * Derives provisional paid seat count `K` for satellites when `spotsPaid` is missing or `0`
 * during late-reg / transitional stage snapshots (`K = max(guaranteedSeats, floor(prizePool / seatValue))`).
 */
export function deriveSatellitePaidSeats(t: TournamentSnapshot): number {
  const rawPaid = fin(t.spotsPaid) && t.spotsPaid > 0 ? Math.floor(t.spotsPaid) : 0;
  const rec = t as unknown as Record<string, unknown>;
  const satSeats =
    fin(rec.satelliteSeats) && rec.satelliteSeats > 0 ? Math.floor(rec.satelliteSeats) : 0;
  const gtdSeats =
    fin(rec.guaranteedSeats) && rec.guaranteedSeats > 0 ? Math.floor(rec.guaranteedSeats) : 0;
  const seatVal =
    fin(rec.seatValueCents) && rec.seatValueCents > 0
      ? rec.seatValueCents
      : fin(rec.ticketValueCents) && rec.ticketValueCents > 0
        ? rec.ticketValueCents
        : fin(rec.targetBuyInCents) && rec.targetBuyInCents > 0
          ? rec.targetBuyInCents
          : 0;
  const poolSeats =
    seatVal > 0 && fin(t.prizePoolCents) && t.prizePoolCents > 0
      ? Math.floor(t.prizePoolCents / seatVal)
      : 0;
  const ladderPositive = Array.isArray(t.payoutPct)
    ? t.payoutPct.filter((x) => fin(x) && x > 0)
    : [];
  let ladderSeats = 0;
  if (ladderPositive.length >= 2) {
    const first = ladderPositive[0]!;
    ladderSeats = ladderPositive.filter((x) => x >= first * 0.5).length;
  } else if (ladderPositive.length === 1) {
    ladderSeats = 1;
  }
  return Math.max(rawPaid, satSeats, gtdSeats, poolSeats, ladderSeats);
}

function syntheticTopHeavyPayouts(spotsPaid: number): number[] {
  const k = Math.max(2, Math.min(512, spotsPaid));
  const out = new Array<number>(k);
  let sum = 0;
  for (let i = 0; i < k; i++) {
    // Smooth top-heavy MTT payout curve matching real tournament jump ratios (~1.42x FT steps, flat tail min-cashes)
    const v = 1 / Math.pow(i + 1, 0.72);
    out[i] = v;
    sum += v;
  }
  for (let i = 0; i < k; i++) out[i] = (out[i]! / sum) * 100;
  return out;
}

/**
 * Reconciles live table player chip totals (`gs.players`) into `tournament.stacks`
 * so both same-table and remote-table `1-8bb` micro-stacks are accurately represented
 * and recently busted `0`-chip seats never remain as phantom stacks.
 */
export function reconcileTournamentStacksWithLiveTable(input: {
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot;
  readonly heroUserId?: string;
  readonly heroTotalChips: number;
}): ReconciledTournamentField | null {
  const { gs, tournament: t } = input;
  if (isSinglePaidWinnerTakeAllStage(t)) return null;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const heroTotal = fin(input.heroTotalChips) ? Math.max(0, input.heroTotalChips) : 0;
  if (!(heroTotal > 0)) return null;

  const rawLadder = Array.isArray(t.payoutPct) ? t.payoutPct.filter((x) => fin(x) && x > 0) : [];
  const isSatellite =
    t.satellite === true || (rawLadder.length >= 2 && isFlatPayoutCurve([...rawLadder]));

  const spotsPaid = isSatellite
    ? deriveSatellitePaidSeats(t)
    : fin(t.spotsPaid) && t.spotsPaid > 0
      ? Math.floor(t.spotsPaid)
      : rawLadder.length;

  // Never apply ICM in 1-paid winner-take-all events (HU SNGs, 1-winner Spins, 1-seat WTA satellites).
  if (spotsPaid < 2) return null;

  // Collect live on-table players with chips > 0 (busted 0-chip seats are excluded).
  const tablePlayers = Array.isArray(gs.players) ? gs.players : [];
  const liveTable: Array<{ userId: string; seat: number; total: number }> = [];
  for (const p of tablePlayers) {
    if (!p) continue;
    const isHero =
      typeof input.heroUserId === 'string' && input.heroUserId.length > 0
        ? p.user_id === input.heroUserId
        : false;
    const total = isHero ? heroTotal : playerTotalChips(p);
    if (total > 0) {
      liveTable.push({ userId: p.user_id ?? `seat-${p.seat}`, seat: p.seat, total });
    }
  }
  if (input.heroUserId && !liveTable.some((x) => x.userId === input.heroUserId)) {
    liveTable.push({ userId: input.heroUserId, seat: -1, total: heroTotal });
  }
  if (liveTable.length === 0) {
    liveTable.push({ userId: input.heroUserId ?? 'hero', seat: -1, total: heroTotal });
  }

  // First try exact player-ID reconciliation when `stackByUser` holds every dealt table player and total field chips match.
  let mergedStacks: number[] | null = null;
  if (
    t.stackByUser &&
    typeof t.stackByUser === 'object' &&
    Array.isArray(t.stacks) &&
    t.stacks.length >= liveTable.length
  ) {
    const feed = t.stackByUser;
    const names = Object.keys(feed);
    if (names.length === t.stacks.length) {
      let allKnown = true;
      let delta = 0;
      const updates = new Map<string, number>();
      const tableUserSet = new Set<string>();
      for (const lp of liveTable) {
        tableUserSet.add(lp.userId);
        const held = Object.prototype.hasOwnProperty.call(feed, lp.userId) ? feed[lp.userId] : 0;
        if (!(fin(held) && held > 0)) {
          allKnown = false;
          break;
        }
        updates.set(lp.userId, lp.total);
        delta += lp.total - held;
      }
      // Account for any 0-chip busted seat at this table whose chips moved to a tablemate this hand:
      if (allKnown && Math.abs(delta) > 0.5) {
        for (const p of tablePlayers) {
          if (!p || playerTotalChips(p) > 0 || tableUserSet.has(p.user_id)) continue;
          const held = Object.prototype.hasOwnProperty.call(feed, p.user_id) ? feed[p.user_id] : 0;
          if (fin(held) && held > 0) {
            updates.set(p.user_id, 0);
            delta -= held;
          }
        }
      }
      if (allKnown && Math.abs(delta) <= Math.max(1, bb * 0.05)) {
        const next: number[] = [];
        for (const uid of names) {
          const val = updates.has(uid) ? updates.get(uid)! : feed[uid]!;
          if (fin(val) && val > 0) next.push(val);
        }
        mergedStacks = next;
      }
    }
  }

  // Fallback reconciliation: remove each table player's prior snapshot slot (by stackByUser or closest chip slot)
  // including any 0-chip busted table player still present in `stackByUser`, then splice exact live table stacks.
  let remotePool: number[] = [];
  if (mergedStacks !== null) {
    const pool = mergedStacks.slice();
    for (const lp of liveTable) {
      let bestIdx = -1;
      let bestDiff = Infinity;
      for (let i = 0; i < pool.length; i++) {
        const d = Math.abs(pool[i]! - lp.total);
        if (d < bestDiff) {
          bestDiff = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) pool.splice(bestIdx, 1);
    }
    remotePool = pool;
  } else if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    const pool = t.stacks.filter((s) => fin(s) && s > 0).slice();
    // Remove busted 0-chip seats at this table if stackByUser still holds their pre-bust stack
    for (const p of tablePlayers) {
      if (!p || playerTotalChips(p) > 0) continue;
      const oldVal = t.stackByUser?.[p.user_id];
      if (fin(oldVal) && oldVal > 0) {
        const idx = pool.findIndex((s) => Math.abs(s - oldVal) <= Math.max(1, bb * 0.25));
        if (idx >= 0) pool.splice(idx, 1);
      }
    }
    // Remove one slot per live table player
    for (const lp of liveTable) {
      if (pool.length === 0) break;
      const snapshotVal = t.stackByUser?.[lp.userId];
      let idx =
        fin(snapshotVal) && snapshotVal > 0
          ? pool.findIndex((s) => Math.abs(s - snapshotVal) <= 0.5)
          : -1;
      if (idx < 0) {
        let bestIdx = -1;
        let bestDiff = Infinity;
        for (let i = 0; i < pool.length; i++) {
          const d = Math.abs(pool[i]! - lp.total);
          if (d < bestDiff) {
            bestDiff = d;
            bestIdx = i;
          }
        }
        const rawLeft = fin(t.playersLeft) && t.playersLeft > 0 ? Math.floor(t.playersLeft) : 0;
        if (
          bestIdx >= 0 &&
          (bestDiff <= Math.max(bb * 8, lp.total * 0.4) ||
            (rawLeft > 0 && pool.length + liveTable.length > rawLeft))
        ) {
          idx = bestIdx;
        }
      }
      if (idx >= 0) pool.splice(idx, 1);
    }
    remotePool = pool;
  } else {
    // Field stack array absent: keep every exact live table stack and deterministically synthesize remote seats
    const reportedLeft =
      fin(t.playersLeft) && t.playersLeft > liveTable.length
        ? Math.floor(t.playersLeft)
        : liveTable.length;
    const remoteCount = Math.max(0, reportedLeft - liveTable.length);
    if (remoteCount > 0) {
      const avg =
        fin(t.avgStackChips) && t.avgStackChips > 0
          ? t.avgStackChips
          : liveTable.reduce((acc, x) => acc + x.total, 0) / liveTable.length;
      const totalExpected = avg * reportedLeft;
      const tableSum = liveTable.reduce((acc, x) => acc + x.total, 0);
      const remoteAvg = Math.max(
        bb * 2,
        (totalExpected - tableSum) / remoteCount > bb
          ? (totalExpected - tableSum) / remoteCount
          : avg
      );
      for (let i = 0; i < remoteCount; i++) {
        const frac = remoteCount > 1 ? i / (remoteCount - 1) : 0.5;
        remotePool.push(Math.max(1, Math.round(remoteAvg * (0.55 + 0.9 * frac))));
      }
    }
  }

  // Sort remote stacks descending so order is 100% permutation-invariant.
  remotePool.sort((a, b) => b - a);

  // Place live table players first (in deterministic seat/userId order), followed by sorted remote stacks.
  const orderedLocal = liveTable
    .slice()
    .sort((a, b) => (a.seat !== b.seat ? a.seat - b.seat : a.userId.localeCompare(b.userId)));

  let heroIdx = orderedLocal.findIndex(
    (x) =>
      (input.heroUserId && x.userId === input.heroUserId) ||
      (!input.heroUserId && Math.abs(x.total - heroTotal) <= 1e-6)
  );
  if (heroIdx < 0) heroIdx = 0;

  const stacks = [...orderedLocal.map((x) => x.total), ...remotePool];
  stacks[heroIdx] = heroTotal;

  const reportedLeft = fin(t.playersLeft) && t.playersLeft > 0 ? Math.floor(t.playersLeft) : 0;
  const playersLeft = Math.max(
    stacks.length,
    reportedLeft > stacks.length && !Array.isArray(t.stacks) ? reportedLeft : stacks.length
  );

  let payouts: number[];
  if (isSatellite) {
    if (rawLadder.length >= spotsPaid && isFlatPayoutCurve([...rawLadder])) {
      payouts = rawLadder.slice(0, Math.max(spotsPaid + 1, rawLadder.length));
    } else {
      payouts = Array.from({ length: spotsPaid }, () => 100 / spotsPaid);
    }
  } else if (rawLadder.length >= Math.min(spotsPaid, stacks.length) && rawLadder.length >= 2) {
    payouts = rawLadder.slice();
  } else {
    payouts = syntheticTopHeavyPayouts(spotsPaid);
  }

  const microCapChips = Math.min(
    W8B_MICRO_STACK_MAX_BB * bb,
    W8B_MICRO_STACK_HERO_SHARE * heroTotal
  );
  let microStacksAlive = 0;
  let minOtherChips = Infinity;
  for (let i = 0; i < stacks.length; i++) {
    if (i === heroIdx) continue;
    const s = stacks[i]!;
    if (!(s > 0)) continue;
    if (s < minOtherChips) minOtherChips = s;
    if (s <= microCapChips + 1e-6) microStacksAlive++;
  }

  return {
    stacks,
    heroIdx,
    playersLeft,
    spotsPaid,
    isSatellite,
    payouts,
    microStacksAlive,
    minOtherStackBB: Number.isFinite(minOtherChips) ? minOtherChips / bb : Infinity,
  };
}

const QUADRATURE_POINTS = 32;
const GAUSS_INV_SQRT_2PI = 0.3989422804014327;

/**
 * Deterministic, permutation-invariant 32-point Plackett-Luce quadrature for `11+` player fields.
 * Zero PRNG draws, `< 0.12ms` even on 800-player fields, exact DP for `n <= 48` or low-variance tails,
 * and discrete Gaussian continuity kernel for large high-variance background fields.
 */
function quadraturePairwiseBubbleFactor(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIdx: number,
  villainIdx: number,
  riskChips: number,
  maxBf: number
): number {
  const n = stacks.length;
  const heroStack = stacks[heroIdx] ?? 0;
  const villainStack = stacks[villainIdx] ?? 0;
  const paidDepth = Math.min(n, payouts.length);
  if (!(heroStack > 0) || !(villainStack > 0) || paidDepth < 2) return 1;
  const risk = Math.min(riskChips, heroStack, villainStack);
  if (!(risk > 0)) return 1;

  // Fixed background stacks (everyone except Hero and Villain)
  const bg: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === heroIdx || i === villainIdx) continue;
    const s = stacks[i]!;
    if (s > 0) bg.push(s);
  }
  const m = bg.length;

  const evalHeroEquity = (hChips: number, vChips: number): number => {
    if (!(hChips > 0)) {
      // Hero busted: finishes behind every surviving player (place index = liveSurvivors)
      const survivors = m + (vChips > 0 ? 1 : 0);
      return payouts[survivors] ?? 0;
    }
    const maxK = Math.min(m, paidDepth - 1);
    const useExactDp = m <= 46;
    const dp = useExactDp ? new Float64Array(maxK + 2) : null;
    let totalEq = 0;

    for (let g = 0; g < QUADRATURE_POINTS; g++) {
      const u = (g + 0.5) / QUADRATURE_POINTS;
      // Hero's exponential finishing clock t = -ln(1 - u) / hChips
      const t = -Math.log(1 - u) / hChips;
      const pV = vChips > 0 ? 1 - Math.exp(-vChips * t) : 0;

      let eNoV = 0;
      let eWithV = 0;

      // Compute exact DP or Gaussian kernel cleanly:
      if (useExactDp && dp !== null) {
        dp.fill(0);
        dp[0] = 1;
        let activeTop = 0;
        for (let i = 0; i < m; i++) {
          const p = 1 - Math.exp(-bg[i]! * t);
          if (!(p > 1e-12)) continue;
          const q = 1 - p;
          const nextTop = Math.min(maxK, activeTop + 1);
          if (nextTop > activeTop) {
            dp[nextTop] = dp[activeTop]! * p;
          }
          for (let k = activeTop; k >= 1; k--) {
            dp[k] = dp[k]! * q + dp[k - 1]! * p;
          }
          dp[0] = dp[0]! * q;
          activeTop = nextTop;
        }
        for (let k = 0; k <= activeTop; k++) {
          const prob = dp[k]!;
          if (!(prob > 0)) continue;
          eNoV += prob * (payouts[k] ?? 0);
          if (k + 1 < paidDepth) eWithV += prob * (payouts[k + 1] ?? 0);
        }
      } else {
        let mu = 0;
        let variance = 0;
        for (let i = 0; i < m; i++) {
          const p = 1 - Math.exp(-bg[i]! * t);
          mu += p;
          variance += p * (1 - p);
        }
        if (mu - 5.5 * Math.sqrt(Math.max(1, variance)) > paidDepth) {
          continue;
        }
        if (variance < 2.25) {
          // Poisson tail approximation near k ~ 0 or k ~ m
          const sd = Math.sqrt(Math.max(0.04, variance));
          const lo = Math.max(0, Math.floor(mu - 5 * sd - 1));
          const hi = Math.min(maxK, Math.ceil(mu + 5 * sd + 1));
          let mass = 0;
          let sum0 = 0;
          let sum1 = 0;
          for (let k = lo; k <= m && k <= Math.ceil(mu + 5 * sd + 2); k++) {
            const z = (k - mu) / sd;
            const w = Math.exp(-0.5 * z * z);
            mass += w;
            if (k <= hi) {
              sum0 += w * (payouts[k] ?? 0);
              if (k + 1 < paidDepth) sum1 += w * (payouts[k + 1] ?? 0);
            }
          }
          if (mass > 0) {
            eNoV = sum0 / mass;
            eWithV = sum1 / mass;
          }
        } else {
          const sd = Math.sqrt(variance);
          const invSd = 1 / sd;
          const lo = Math.max(0, Math.floor(mu - 5 * sd));
          const hi = Math.min(maxK, Math.ceil(mu + 5 * sd));
          if (lo <= hi) {
            // Normalize over full integer range [max(0, floor(mu-5sd)), min(m, ceil(mu+5sd))]
            const fullHi = Math.min(m, Math.ceil(mu + 5 * sd));
            let mass = 0;
            for (let k = lo; k <= fullHi; k++) {
              const z = (k - mu) * invSd;
              mass += GAUSS_INV_SQRT_2PI * invSd * Math.exp(-0.5 * z * z);
            }
            if (mass > 0) {
              for (let k = lo; k <= hi; k++) {
                const z = (k - mu) * invSd;
                const prob = (GAUSS_INV_SQRT_2PI * invSd * Math.exp(-0.5 * z * z)) / mass;
                eNoV += prob * (payouts[k] ?? 0);
                if (k + 1 < paidDepth) eWithV += prob * (payouts[k + 1] ?? 0);
              }
            }
          }
        }
      }

      totalEq += (1 - pV) * eNoV + pV * eWithV;
    }

    return totalEq / QUADRATURE_POINTS;
  };

  const eqNow = evalHeroEquity(heroStack, villainStack);
  const eqUp = evalHeroEquity(heroStack + risk, villainStack - risk);
  const eqDown = evalHeroEquity(heroStack - risk, villainStack + risk);

  const gain = Math.max(0, eqUp - eqNow);
  const loss = Math.max(0, eqNow - eqDown);
  if (!(loss > gain)) return 1;
  if (!(gain > 1e-7)) return maxBf;
  return clamp(loss / gain, 1, maxBf);
}

/**
 * Computes exact tournament chip-equivalent value of knocking out a covered all-in
 * or `>= 85%`-committed opponent across PKO (`50%` immediate cash head), Flat/Regular KO
 * (`100%` immediate head), and active Mystery Bounty (`100%` of `mysteryMeanCents`),
 * deducting Hero's ICM elimination cost via `deductPkoBustCostFromBountyOverlay` whenever
 * Hero is also covered in the pot or risking `>= 75%` / `< 3bb` remaining on a pay-jump stage.
 */
export function computeCoveredBountyChipOverlay(input: {
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly targetUserId?: string;
  readonly targetTotalChips: number;
  readonly targetCommittedChips?: number;
  readonly targetIsAllIn?: boolean;
  readonly heroTotalChips: number;
  readonly bigBlind: number;
  readonly maxInPotOpponentChips?: number;
  readonly totalFieldChipsOverride?: number;
}): number {
  const t = input.tournament;
  if (!t || t.satellite === true) return 0;
  if (!hasFundedTournamentBounty({ tournament: t, targetUserId: input.targetUserId })) {
    return 0;
  }

  const heroTotal = fin(input.heroTotalChips) ? Math.max(0, input.heroTotalChips) : 0;
  const targetTotal = fin(input.targetTotalChips) ? Math.max(0, input.targetTotalChips) : 0;
  if (!(heroTotal > 0) || !(targetTotal > 0) || heroTotal < targetTotal - 1e-6) {
    return 0;
  }

  const committed = fin(input.targetCommittedChips)
    ? Math.max(0, input.targetCommittedChips)
    : input.targetIsAllIn === true
      ? targetTotal
      : 0;
  const isKnockoutEligible =
    input.targetIsAllIn === true || committed >= targetTotal * W9B_BOUNTY_COMMIT_THRESHOLD - 1e-6;
  if (!isKnockoutEligible) return 0;

  let collectibleCents = 0;
  if (t.isMysteryBounty === true) {
    if (t.mysteryBountyStage !== 'active') return 0;
    if (fin(t.mysteryChestsLeft) && t.mysteryChestsLeft <= 0) return 0;
    collectibleCents =
      fin(t.mysteryMeanCents) && t.mysteryMeanCents > 0
        ? t.mysteryMeanCents
        : fin(t.bountyPoolCents) && t.bountyPoolCents > 0 && fin(t.playersLeft) && t.playersLeft > 0
          ? t.bountyPoolCents / t.playersLeft
          : 0;
  } else {
    const hasExplicitHead =
      typeof input.targetUserId === 'string' &&
      input.targetUserId.length > 0 &&
      t.bountyByUser != null &&
      Object.prototype.hasOwnProperty.call(t.bountyByUser, input.targetUserId) &&
      fin(t.bountyByUser[input.targetUserId]);
    const rawHeadCents = hasExplicitHead
      ? Math.max(0, t.bountyByUser![input.targetUserId!]!)
      : fin(t.meanBountyCents) && t.meanBountyCents > 0
        ? t.meanBountyCents
        : fin(t.bountyPoolCents) && t.bountyPoolCents > 0 && fin(t.entrants) && t.entrants > 0
          ? t.bountyPoolCents / t.entrants
          : fin(t.buyInCents) && t.buyInCents > 0 && fin(t.bountyFactor) && t.bountyFactor > 0
            ? t.buyInCents * t.bountyFactor
            : 0;
    collectibleCents = t.isPko === true ? rawHeadCents * 0.5 : rawHeadCents;
  }
  if (!(collectibleCents > 0)) return 0;

  const startingChips =
    fin(t.startingStackChips) && t.startingStackChips > 0 ? t.startingStackChips : 0;
  let totalChipsInPlay =
    fin(input.totalFieldChipsOverride) && input.totalFieldChipsOverride > 0
      ? input.totalFieldChipsOverride
      : 0;
  if (!(totalChipsInPlay > 0) && Array.isArray(t.stacks) && t.stacks.length > 0) {
    let sum = 0;
    for (const s of t.stacks) if (fin(s) && s > 0) sum += s;
    if (sum >= heroTotal) totalChipsInPlay = sum;
  }
  if (
    !(totalChipsInPlay > 0) &&
    fin(t.avgStackChips) &&
    t.avgStackChips > 0 &&
    fin(t.playersLeft) &&
    t.playersLeft > 0
  ) {
    totalChipsInPlay = t.avgStackChips * t.playersLeft;
  }
  if (!(totalChipsInPlay > 0) && fin(t.entrants) && t.entrants > 0 && startingChips > 0) {
    totalChipsInPlay = t.entrants * startingChips;
  }

  let liveBountyCents = 0;
  if (t.isMysteryBounty === true) {
    liveBountyCents =
      fin(t.mysteryChestsLeft) &&
      t.mysteryChestsLeft > 0 &&
      fin(t.mysteryMeanCents) &&
      t.mysteryMeanCents > 0
        ? t.mysteryChestsLeft * t.mysteryMeanCents
        : fin(t.bountyPoolCents) && t.bountyPoolCents > 0
          ? t.bountyPoolCents
          : 0;
  } else if (
    fin(t.meanBountyCents) &&
    t.meanBountyCents > 0 &&
    fin(t.playersLeft) &&
    t.playersLeft > 0
  ) {
    liveBountyCents = t.meanBountyCents * t.playersLeft;
  } else if (fin(t.bountyPoolCents) && t.bountyPoolCents > 0) {
    if (fin(t.entrants) && t.entrants > 0 && fin(t.playersLeft) && t.playersLeft > 0) {
      const ratio = clamp(t.playersLeft / t.entrants, 0.05, 1);
      liveBountyCents = t.bountyPoolCents * (t.isPko === true ? Math.sqrt(ratio) : ratio);
    } else {
      liveBountyCents = t.bountyPoolCents;
    }
  }

  const recT = t as unknown as Record<string, unknown>;
  const finalPoolPerChip =
    fin(recT.finalPoolCentsPerChip) && recT.finalPoolCentsPerChip > 0
      ? recT.finalPoolCentsPerChip
      : null;
  const prizeCents = fin(t.prizePoolCents) && t.prizePoolCents > 0 ? t.prizePoolCents : 0;

  let centsPerChip = 0;
  if (finalPoolPerChip !== null && totalChipsInPlay > 0) {
    centsPerChip = finalPoolPerChip + liveBountyCents / totalChipsInPlay;
  } else if (prizeCents + liveBountyCents > 0 && totalChipsInPlay > 0) {
    centsPerChip = (prizeCents + liveBountyCents) / totalChipsInPlay;
  } else if (fin(t.buyInCents) && t.buyInCents > 0 && startingChips > 0) {
    centsPerChip = t.buyInCents / startingChips;
  }
  if (!(centsPerChip > 0) || !Number.isFinite(centsPerChip)) return 0;

  const rawOverlayChips = collectibleCents / centsPerChip;
  if (!(rawOverlayChips > 0) || !Number.isFinite(rawOverlayChips)) return 0;

  const bb = fin(input.bigBlind) && input.bigBlind > 0 ? input.bigBlind : 1;
  const maxOpp =
    fin(input.maxInPotOpponentChips) && input.maxInPotOpponentChips > 0
      ? input.maxInPotOpponentChips
      : targetTotal;

  return deductPkoBustCostFromBountyOverlay({
    rawOverlayChips,
    tournament: t,
    targetUserId: input.targetUserId,
    heroTotalChips: heroTotal,
    targetTotalChips: targetTotal,
    bigBlind: bb,
    maxLiveOpponentChips: maxOpp,
  });
}

/**
 * Computes deterministic pairwise `BF(Hero, EffectivePotVillain, riskChips)` with reconciled
 * field + live-table micro-stacks, equal-seat satellite `[1/K, ..., 1/K]` runway equity,
 * Mystery Bounty / PKO regular-prize-pool weighting, smooth `1.35x` pre-bubble onset (or
 * all multi-paid stages when `includeAllMultiPaidStages` is true), and optional covered
 * bounty chip overlay across committed opponents.
 */
export function computePairwiseTournamentBubbleFactor(input: {
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly heroUserId?: string;
  readonly heroTotalChips: number;
  readonly opponentUserId?: string;
  readonly opponentTotalChips?: number;
  readonly riskChips?: number;
  readonly includeAllMultiPaidStages?: boolean;
  readonly coveredBountyTargets?: readonly SeatPlayer[];
  readonly heroMatchedTotalChips?: number;
}): PairwiseTournamentBfRead {
  const neutral: PairwiseTournamentBfRead = {
    bubbleFactor: 1,
    rawPairwiseBf: 1,
    regularPoolWeight: 1,
    spotsPaid: 0,
    playersLeft: 0,
    isSatellite: false,
    microStacksAlive: 0,
    minOtherStackBB: Infinity,
    heroCoversCounterparty: true,
    coveredBountyOverlayChips: 0,
  };
  const { gs, tournament: t } = input;
  if (!t) return neutral;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const reconciled = reconcileTournamentStacksWithLiveTable({
    gs,
    tournament: t,
    heroUserId: input.heroUserId,
    heroTotalChips: input.heroTotalChips,
  });

  let coveredBountyOverlayChips = 0;
  if (Array.isArray(input.coveredBountyTargets) && input.coveredBountyTargets.length > 0) {
    const totalFieldSum = reconciled
      ? reconciled.stacks.reduce((acc, s) => acc + Math.max(0, s), 0)
      : 0;
    let maxInPotOpp = 0;
    for (const opp of input.coveredBountyTargets) {
      if (!opp) continue;
      const tot = playerTotalChips(opp);
      if (tot > maxInPotOpp) maxInPotOpp = tot;
    }
    const heroMatched = fin(input.heroMatchedTotalChips)
      ? Math.max(0, input.heroMatchedTotalChips)
      : input.heroTotalChips;
    for (const opp of input.coveredBountyTargets) {
      if (!opp) continue;
      const oppTot = playerTotalChips(opp);
      const oppBet = fin(opp.bet) ? Math.max(0, opp.bet) : 0;
      const oppCommitted = opp.is_all_in
        ? oppTot
        : Math.min(oppTot, Math.max(oppBet, Math.min(oppTot, heroMatched)));
      coveredBountyOverlayChips += computeCoveredBountyChipOverlay({
        tournament: t,
        targetUserId: opp.user_id,
        targetTotalChips: oppTot,
        targetCommittedChips: oppCommitted,
        targetIsAllIn: opp.is_all_in === true,
        heroTotalChips: input.heroTotalChips,
        bigBlind: bb,
        maxInPotOpponentChips: maxInPotOpp,
        totalFieldChipsOverride: totalFieldSum > 0 ? totalFieldSum : undefined,
      });
    }
  }

  if (!reconciled) {
    return coveredBountyOverlayChips > 0 ? { ...neutral, coveredBountyOverlayChips } : neutral;
  }

  const {
    stacks,
    heroIdx,
    playersLeft,
    spotsPaid,
    isSatellite,
    payouts,
    microStacksAlive,
    minOtherStackBB,
  } = reconciled;

  // Heads-up (2 players left) plays chip-EV (in regular MTTs 2nd is locked and 1st-2nd is WTA; in >=2-seat satellites both already won).
  if (playersLeft <= 2 || stacks.length <= 2) {
    return {
      ...neutral,
      spotsPaid,
      playersLeft,
      isSatellite,
      microStacksAlive,
      minOtherStackBB,
      coveredBountyOverlayChips,
    };
  }

  const onsetRatio = isSatellite ? W8B_SATELLITE_ONSET_RATIO : W8B_PRE_BUBBLE_ONSET_RATIO;
  const maxOnsetPlayers = Math.max(spotsPaid + 1, Math.ceil(spotsPaid * onsetRatio));
  const payJumpActive =
    t.inMoney === true ||
    playersLeft <= spotsPaid ||
    t.handForHand === true ||
    t.handForHandExpected === true ||
    t.nearBubble === true ||
    playersLeft <= maxOnsetPlayers;

  if (!payJumpActive && input.includeAllMultiPaidStages !== true) {
    return {
      ...neutral,
      spotsPaid,
      playersLeft,
      isSatellite,
      microStacksAlive,
      minOtherStackBB,
      coveredBountyOverlayChips,
    };
  }

  // Locate EffectivePotVillain in reconciled stacks (preferring explicit opponentUserId / opponentTotalChips, never passive field leader).
  const heroTotal = stacks[heroIdx]!;
  let targetVillainChips =
    fin(input.opponentTotalChips) && input.opponentTotalChips > 0 ? input.opponentTotalChips : 0;
  if (!(targetVillainChips > 0)) {
    // Fallback when caller did not specify opponent: deepest live active opponent at this table
    for (const p of gs.players ?? []) {
      if (!p || p.is_folded || (p.is_sitting_out && !p.is_all_in)) continue;
      if (input.heroUserId && p.user_id === input.heroUserId) continue;
      const tot = playerTotalChips(p);
      if (tot > targetVillainChips) targetVillainChips = tot;
    }
  }

  let villainIdx = -1;
  if (input.opponentUserId) {
    const tablePlayers = (gs.players ?? [])
      .filter((p) => p && playerTotalChips(p) > 0)
      .sort((a, b) =>
        a.seat !== b.seat ? a.seat - b.seat : (a.user_id ?? '').localeCompare(b.user_id ?? '')
      );
    const localIdx = tablePlayers.findIndex((p) => p.user_id === input.opponentUserId);
    if (localIdx >= 0 && localIdx < stacks.length && localIdx !== heroIdx) {
      villainIdx = localIdx;
    }
  }
  if (villainIdx < 0 && targetVillainChips > 0) {
    let bestDiff = Infinity;
    for (let i = 0; i < stacks.length; i++) {
      if (i === heroIdx || !(stacks[i]! > 0)) continue;
      const d = Math.abs(stacks[i]! - targetVillainChips);
      if (d < bestDiff) {
        bestDiff = d;
        villainIdx = i;
      }
    }
  }
  if (villainIdx < 0) {
    // Pick closest covering opponent in stacks, else largest remaining stack
    let bestScore = Infinity;
    for (let i = 0; i < stacks.length; i++) {
      if (i === heroIdx || !(stacks[i]! > 0)) continue;
      const covers = stacks[i]! >= heroTotal;
      const score = (covers ? 0 : 1e12) + Math.abs(stacks[i]! - heroTotal);
      if (score < bestScore) {
        bestScore = score;
        villainIdx = i;
      }
    }
  }
  if (villainIdx < 0) {
    return {
      ...neutral,
      spotsPaid,
      playersLeft,
      isSatellite,
      microStacksAlive,
      minOtherStackBB,
      coveredBountyOverlayChips,
    };
  }

  const workStacks = stacks.slice();
  if (targetVillainChips > 0) {
    workStacks[villainIdx] = targetVillainChips;
  }
  const villainTotal = workStacks[villainIdx]!;
  const heroCoversCounterparty = heroTotal >= villainTotal - 1e-6;
  const effRisk = Math.min(
    fin(input.riskChips) && input.riskChips > 0
      ? input.riskChips
      : Math.min(heroTotal, villainTotal),
    heroTotal,
    villainTotal
  );
  if (!(effRisk > 0)) {
    return {
      ...neutral,
      spotsPaid,
      playersLeft,
      isSatellite,
      microStacksAlive,
      minOtherStackBB,
      heroCoversCounterparty,
      coveredBountyOverlayChips,
    };
  }

  // Compute regular-prize-pool weight:
  let regularPoolWeight = 1;
  if (!isSatellite) {
    const basePoolWeight = clamp(payoutWeightOfPools(t), 0, 1);
    if (!(basePoolWeight > 0)) {
      // 100% bounty-only event ($0 regular prize pool): zero regular ICM.
      return {
        ...neutral,
        regularPoolWeight: 0,
        spotsPaid,
        playersLeft,
        isSatellite: false,
        microStacksAlive,
        minOtherStackBB,
        heroCoversCounterparty,
        coveredBountyOverlayChips,
      };
    }
    if (t.isMysteryBounty === true) {
      const chestsExhausted = fin(t.mysteryChestsLeft) && t.mysteryChestsLeft <= 0;
      if (t.mysteryBountyStage !== 'active' || chestsExhausted) {
        // Pre-bounty stage (must survive into bounty stage!) or post-chest FT: full regular survival weight 1.0
        regularPoolWeight = 1;
      } else if (!heroCoversCounterparty) {
        // Covered in active Mystery Bounty: 0 immediate chest upside on call, forfeits regular ladder + future chest draws
        regularPoolWeight = Math.max(basePoolWeight, W8B_COVERED_ACTIVE_MYSTERY_MIN_WEIGHT);
      } else {
        regularPoolWeight = clamp(basePoolWeight, 0.35, 1);
      }
    } else if (t.isPko === true || t.isBounty === true || (t.bountyFactor ?? 0) > 0) {
      regularPoolWeight = basePoolWeight;
    }
  }
  // When rebuy / re-entry / late-reg is open well outside the bubble, damp early-stage ICM weight:
  if (
    !payJumpActive &&
    (t.rebuyOpen === true || t.reentryOpen === true || t.lateRegistrationOpen === true)
  ) {
    regularPoolWeight *= 0.35;
  }

  const maxBf = isSatellite ? W8B_SATELLITE_MAX_BUBBLE_FACTOR : W8B_MTT_MAX_BUBBLE_FACTOR;
  let rawPairwiseBf = 1;

  if (workStacks.length <= 10 && !isSatellite) {
    rawPairwiseBf = withIcmBustPaysPlace(true, () =>
      pairwiseBubbleFactor(workStacks, payouts, heroIdx, villainIdx, effRisk)
    );
  } else if (isSatellite && workStacks.length <= 60) {
    // Blind-runway-aware satellite seat equity (captures micro-stacks about to blind out before Hero!)
    const sb = fin(gs.smallBlind) && gs.smallBlind > 0 ? gs.smallBlind : bb * 0.5;
    const ante = fin(gs.ante) && gs.ante > 0 ? gs.ante : 0;
    const dealt = Math.max(
      2,
      (gs.players ?? []).filter((p) => !p.is_sitting_out || p.is_all_in).length
    );
    const orbitBB = (sb + bb + (gs.bigBlindAnte === true ? ante : ante * dealt)) / bb;
    const bustsNeeded = Math.max(0, playersLeft - spotsPaid);
    const runwayChips =
      bustsNeeded > 0 ? Math.min(heroTotal * 0.55, orbitBB * (bustsNeeded + 1) * bb * 0.5) : 0;

    const eqNow = satelliteSeatEquity(workStacks, heroIdx, payouts, runwayChips);
    const upStacks = workStacks.slice();
    upStacks[heroIdx] = heroTotal + effRisk;
    upStacks[villainIdx] = Math.max(0, villainTotal - effRisk);
    const eqUp = satelliteSeatEquity(upStacks, heroIdx, payouts, runwayChips);
    const downStacks = workStacks.slice();
    downStacks[heroIdx] = Math.max(0, heroTotal - effRisk);
    downStacks[villainIdx] = villainTotal + effRisk;
    const eqDown = satelliteSeatEquity(downStacks, heroIdx, payouts, runwayChips);

    let satRunwayBf = 1;
    if (eqNow !== null && eqUp !== null && eqDown !== null) {
      const gain = Math.max(0, eqUp - eqNow);
      const loss = Math.max(0, eqNow - eqDown);
      if (loss > gain) {
        satRunwayBf = gain > 1e-6 ? clamp(loss / gain, 1, maxBf) : maxBf;
      }
    }
    const quadBf = quadraturePairwiseBubbleFactor(
      workStacks,
      payouts,
      heroIdx,
      villainIdx,
      effRisk,
      maxBf
    );
    rawPairwiseBf = Math.max(satRunwayBf, quadBf);
  } else {
    rawPairwiseBf = quadraturePairwiseBubbleFactor(
      workStacks,
      payouts,
      heroIdx,
      villainIdx,
      effRisk,
      maxBf
    );
  }

  // Covered-Horse PKO / Bounty survival floor: when Hero is COVERED (`!heroCoversCounterparty`),
  // Hero can win $0 immediate bounty on this hand AND busting forfeits both regular ladder equity
  // and all future bounty-hunting equity over shorter micro-stacks. Never crush `regularPoolWeight`
  // to ~0.50 when covered near the bubble / ITM / FT (`microStacksAlive >= 1` or `rawPairwiseBf >= 1.25`).
  if (
    !isSatellite &&
    !heroCoversCounterparty &&
    (t.isPko === true || t.isBounty === true || (t.bountyFactor ?? 0) > 0) &&
    (payJumpActive || microStacksAlive >= 1) &&
    (microStacksAlive >= 1 || rawPairwiseBf >= W8B_OPEN_JAM_RUNWAY_MIN_BF)
  ) {
    const microBoost = microStacksAlive >= 1 ? 0.1 * (1 - regularPoolWeight) : 0;
    const coveredWeightFloor = clamp(
      0.5 + 0.35 * (1 - regularPoolWeight) + microBoost,
      0.675,
      W8B_COVERED_ACTIVE_MYSTERY_MIN_WEIGHT
    );
    regularPoolWeight = Math.max(regularPoolWeight, coveredWeightFloor);
  }

  const effectiveBf = rawPairwiseBf > 1 ? 1 + (rawPairwiseBf - 1) * regularPoolWeight : 1;

  return {
    bubbleFactor: clamp(effectiveBf, 1, maxBf),
    rawPairwiseBf,
    regularPoolWeight,
    spotsPaid,
    playersLeft,
    isSatellite,
    microStacksAlive,
    minOtherStackBB,
    heroCoversCounterparty,
    coveredBountyOverlayChips,
  };
}

/**
 * Computes pairwise Malmuth-Harville `BF` across ALL multi-paid (`spotsPaid >= 2`) and
 * multi-seat satellite stages (including mid-tournament `15-50` players from the money where
 * `payJumpBubbleFactor` previously returned `null` / `1.0`), returning `1.0` in 1-paid WTA / HU.
 */
export function computeEffectiveTournamentBubbleFactor(input: {
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly heroUserId?: string;
  readonly heroTotalChips: number;
  readonly opponentUserId?: string;
  readonly opponentTotalChips?: number;
  readonly riskChips?: number;
  readonly coveredBountyTargets?: readonly SeatPlayer[];
  readonly heroMatchedTotalChips?: number;
}): PairwiseTournamentBfRead {
  return computePairwiseTournamentBubbleFactor({
    ...input,
    includeAllMultiPaidStages: true,
  });
}

/**
 * Exact ICM required equity transformation:
 *   `requiredEq = (chipPotOdds * effBF) / (1 + chipPotOdds * (effBF - 1))`
 * Identical to `(call * effBF) / (netWinnable + call * effBF)` where `chipPotOdds = call / (netWinnable + call)`.
 */
export function icmRequiredEquityFromPotOdds(chipPotOdds: number, effBf: number): number {
  const c = clamp(chipPotOdds, 0, 1);
  const bf = fin(effBf) && effBf > 1 ? effBf : 1;
  const denom = 1 + c * (bf - 1);
  return denom > 0 ? clamp((c * bf) / denom, 0, 0.995) : c;
}

/**
 * R2a: Evaluates whether a lone-jam call (`chart_bb_defend` / `p.nash_call` / `p.solver_short_call`)
 * must fold under pairwise ICM (`pairwiseBF >= 1.18`).
 * PLAYERS BEHIND: discounts Hero's realization when uncapped live stacks (`>= 8bb`) remain behind Hero yet to act.
 */
export function evaluateTournamentLoneJamIcmFold(input: {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly opts: HorseDecideOpts;
  readonly jammer: SeatPlayer;
  readonly jammerBehind: number;
  readonly anteBB: number;
  readonly netWinnableChips: number;
  readonly rawBountyOverlayChips: number;
}): {
  readonly mustFold: boolean;
  readonly bubbleFactor: number;
  readonly equity: number;
  readonly requiredEquity: number;
} | null {
  if (!isTournamentStackPreservationActive(input.opts)) return null;

  const { player, gs, tournament: t, jammer } = input;
  if (!t || player.cards.length !== 2) return null;
  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const toCall = Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0));
  const call = Math.min(toCall, Math.max(0, player.stack ?? 0));
  if (!(call > 0)) return null;

  const heroTotal = playerTotalChips(player);
  const jammerTotal = playerTotalChips(jammer);
  const heroBB = heroTotal / bb;
  const jammerBB = jammerTotal / bb;

  const bfRead = computePairwiseTournamentBubbleFactor({
    gs,
    tournament: t,
    heroUserId: player.user_id,
    heroTotalChips: heroTotal,
    opponentUserId: jammer.user_id,
    opponentTotalChips: jammerTotal,
    riskChips: Math.min(heroTotal, jammerTotal),
  });

  const isStoneMoneyBubble = bfRead.spotsPaid >= 2 && bfRead.playersLeft === bfRead.spotsPaid + 1;
  const isFinalTableWithMicroAlive =
    bfRead.spotsPaid >= 2 && bfRead.playersLeft <= 9 && bfRead.microStacksAlive >= 1;

  // Never exempt Satellites (`bfRead.isSatellite`), stone money bubbles, or Final Tables with a micro-stack alive
  // from real `effectiveBf` pricing (forcing `bf = 1.0`). Preserve the >=20bb vs <=8bb chip-play rule elsewhere:
  if (
    !bfRead.isSatellite &&
    !isStoneMoneyBubble &&
    !isFinalTableWithMicroAlive &&
    gs.allInOrFold !== true &&
    heroBB >= 20 &&
    jammerBB <= 8
  ) {
    return null;
  }

  const minLoneJamBf =
    isStoneMoneyBubble || isFinalTableWithMicroAlive ? 1.05 : W8B_LONE_JAM_CALL_MIN_BF;
  if (!(bfRead.bubbleFactor >= minLoneJamBf)) return null;

  // Deduct PKO / bounty bust cost when Hero covers a funded bounty jammer, or compute covered bounty overlay
  // directly so survival `effectiveBf` and bounty chip value are always priced together mathematically:
  let maxLiveOppChips = jammerTotal;
  let uncappedBehindCount = 0;
  for (const p of gs.players ?? []) {
    if (!p || p.seat === player.seat || p.is_folded || (p.is_sitting_out && !p.is_all_in)) continue;
    const tot = playerTotalChips(p);
    if (tot > maxLiveOppChips) maxLiveOppChips = tot;
    if (p.seat !== jammer.seat && !p.is_all_in && (p.bet ?? 0) < (gs.currentBet ?? 0) - 1e-6) {
      if (tot / bb >= W8B_UNCAPPED_BEHIND_MIN_BB) uncappedBehindCount++;
    }
  }

  const netBountyOverlay =
    heroTotal >= jammerTotal - 1e-6 &&
    hasFundedTournamentBounty({ tournament: t, targetUserId: jammer.user_id })
      ? input.rawBountyOverlayChips > 0
        ? deductPkoBustCostFromBountyOverlay({
            rawOverlayChips: input.rawBountyOverlayChips,
            tournament: t,
            targetUserId: jammer.user_id,
            heroTotalChips: heroTotal,
            targetTotalChips: jammerTotal,
            bigBlind: bb,
            maxLiveOpponentChips: maxLiveOppChips,
          })
        : computeCoveredBountyChipOverlay({
            tournament: t,
            targetUserId: jammer.user_id,
            targetTotalChips: jammerTotal,
            targetCommittedChips: jammerTotal,
            targetIsAllIn: true,
            heroTotalChips: heroTotal,
            bigBlind: bb,
            maxInPotOpponentChips: maxLiveOppChips,
          })
      : 0;

  const effWinnable = Math.max(1e-6, input.netWinnableChips + netBountyOverlay);
  const chipPotOdds = call / (effWinnable + call);
  const requiredEquity = icmRequiredEquityFromPotOdds(chipPotOdds, bfRead.bubbleFactor);

  const effDepthBB = Math.min(heroBB, jammerBB);
  const jammerRange = holdemOpenJamRange(
    Math.max(1, input.jammerBehind),
    effDepthBB,
    Math.max(0, input.anteBB)
  );
  const rawEq = equityVsRange(player.cards, jammerRange);
  if (rawEq === null || !fin(rawEq)) return null;

  const heroAllInByCall = call >= (player.stack ?? 0) - 1e-6;
  const wakeDiscount = computeWakeBehindCallHazard({
    uncappedBehindCount,
    uncappedInPotCount: 0,
    heroAllInByCall,
  });
  const effectiveEq = Math.max(0, rawEq - wakeDiscount);

  return {
    mustFold: effectiveEq + 1e-9 < requiredEquity,
    bubbleFactor: bfRead.bubbleFactor,
    equity: effectiveEq,
    requiredEquity,
  };
}

/**
 * R2b: Waiting-cost runway-dampened `BF_shove` for `<= 15bb` first-in open-jams (`chart_open_jam` / `p.push_fold_open_jam`)
 * when `pairwiseBF >= 1.25` AND at least one micro-stack (`<= min(6bb, 0.50 * heroBB)`) is alive in the reconciled field:
 *   `BF_shove = 1 + (BF - 1) * clamp((M - 2.0) / 6.0, 0.20, 0.80) * microAliveFactor`
 * Desperate `<= 5bb` (`M <= 2`) stacks keep `clamp = 0.20` and jam wide to survive blinds, while `9-15bb` stacks
 * (`7c761ecd` `11bb` `ATo` MP) tighten marginal bottom-of-chart jams when `2-6bb` field micro-stacks are dying.
 */
export function computeRunwayDampenedOpenJamBubbleFactor(input: {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly opts: HorseDecideOpts;
  readonly deepestBehindPlayer: SeatPlayer | null;
  readonly anteOrbitBB: number;
}): number | null {
  if (!isTournamentStackPreservationActive(input.opts)) return null;

  const { player, gs, tournament: t, deepestBehindPlayer } = input;
  if (!t) return null;
  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const sb = fin(gs.smallBlind) && gs.smallBlind > 0 ? gs.smallBlind : bb * 0.5;
  const heroTotal = playerTotalChips(player);
  const heroBB = heroTotal / bb;
  if (!(heroBB > 0) || heroBB > 15.5) return null;

  const oppChips = deepestBehindPlayer ? playerTotalChips(deepestBehindPlayer) : heroTotal;
  const bfRead = computePairwiseTournamentBubbleFactor({
    gs,
    tournament: t,
    heroUserId: player.user_id,
    heroTotalChips: heroTotal,
    opponentUserId: deepestBehindPlayer?.user_id,
    opponentTotalChips: oppChips,
    riskChips: Math.min(heroTotal, oppChips),
  });

  if (!(bfRead.bubbleFactor >= W8B_OPEN_JAM_RUNWAY_MIN_BF) || bfRead.microStacksAlive < 1) {
    return null;
  }

  const orbitCostBB = Math.max(1.5, sb / bb + 1 + Math.max(0, input.anteOrbitBB));
  const mRatio = heroBB / orbitCostBB;
  const runwayDamp = clamp(
    (mRatio - W8B_RUNWAY_M_FLOOR) / W8B_RUNWAY_M_SPAN,
    W8B_RUNWAY_DAMP_MIN,
    W8B_RUNWAY_DAMP_MAX
  );
  const microAliveFactor = clamp(
    0.78 +
      0.11 * Math.min(2, bfRead.microStacksAlive - 1) +
      (bfRead.minOtherStackBB <= 3.5 ? 0.11 : 0),
    0.78,
    1.0
  );
  const bfShove = 1 + (bfRead.bubbleFactor - 1) * runwayDamp * microAliveFactor;
  return bfShove > 1.02 ? bfShove : null;
}

/**
 * R3a: Partitions `12-22bb` NLH tournament unopened hands above the positional direct-shove cap:
 *  - `'open_fold'`: fragile offsuit EP/MP hands (`QTo, K9o, JTo` at `12-19bb`), or marginal non-strong opens
 *    into covering big stacks when `pairwiseBF >= 1.55` with dying micro-stacks alive (`<= 6bb`);
 *  - `'direct_shove'`: reshove-vulnerable medium pairs & suited-Ace blockers (`33-77, A2s-A9s` at `12-16bb`
 *    with `12-25bb` or covering stacks behind and `pairwiseBF < 1.45`);
 *  - `'min_raise_hold'`: strong hands (`88+, AJo+, ATs+, KQs`) or playable suited hands at low BF that min-raise `2.0-2.2bb`.
 */
export function partitionTournamentShortOpenIntent(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly position: 'early' | 'middle' | 'late' | 'sb' | 'bb';
  readonly isButton: boolean;
  readonly dealtTableSize: number;
  readonly limpers: number;
  readonly heroDepthBB: number;
  readonly effectiveDepthBB: number;
  readonly hasReshoveStackBehind: boolean;
  readonly coveredByStackBehind: boolean;
  readonly pairwiseBf: number;
  readonly microStacksAlive: number;
}): 'open_fold' | 'direct_shove' | 'min_raise_hold' | null {
  if (!input.holeCards || input.holeCards.length !== 2 || input.limpers > 0) return null;
  if (input.dealtTableSize <= 2) return null;
  const effBB = Math.min(input.heroDepthBB, input.effectiveDepthBB);
  if (!(effBB > 12 && effBB <= 22)) return null;

  const posCap =
    input.position === 'sb' || input.isButton ? 20 : input.position === 'late' ? 15 : 12;
  if (effBB <= posCap) return null;

  const cls = holdemClass(input.holeCards[0]!, input.holeCards[1]!);
  if (!cls) return null;

  // 1) Strong continue hands (`88+, AJo+, ATs+, KQs`): open min-raise and defend vs <= 22bb reshoves on pot odds + BF!
  if (STRONG_MIN_RAISE_HOLD_CLASSES.has(cls)) {
    return 'min_raise_hold';
  }

  // 2) Under severe bubble/FT pressure (`pairwiseBF >= 1.55`) with micro-stacks dying (`>= 1` stack <= 6bb)
  // and a covering stack behind yet to act, marginal non-strong opens open-fold instead of burning 2.2bb!
  if (
    input.pairwiseBf >= W8B_HIGH_PRESSURE_OPEN_FOLD_BF &&
    input.microStacksAlive >= 1 &&
    input.coveredByStackBehind
  ) {
    return 'open_fold';
  }

  // 3) Fragile offsuit hands (`QTo, K9o, JTo`, offsuit weak non-broadway) at `12-19bb` in EP/MP (or CO at `BF >= 1.35`):
  const isOffsuit = cls.length === 3 && cls.endsWith('o');
  if (
    effBB <= 19.5 &&
    isOffsuit &&
    (input.position === 'early' ||
      input.position === 'middle' ||
      (input.position === 'late' && !input.isButton && input.pairwiseBf >= W8B_SURVIVAL_GATE_BF)) &&
    (FRAGILE_OFFSUIT_EARLY_MID_CLASSES.has(cls) ||
      holdemPreflopScore(input.holeCards[0]!, input.holeCards[1]!, false) < 0.62)
  ) {
    return 'open_fold';
  }

  // 4) Reshove-vulnerable medium pocket pairs & suited-Ace blockers (`33-77, A2s-A9s`) at `12-16bb`
  // with `12-25bb` / covering stacks behind and `pairwiseBF < 1.45`: keep direct open-shove!
  if (
    effBB <= 16.5 &&
    input.pairwiseBf < W8B_DIRECT_SHOVE_MAX_BF &&
    input.hasReshoveStackBehind &&
    DIRECT_SHOVE_BLOCKER_OR_PAIR_CLASSES.has(cls) &&
    (cls !== '22' || effBB <= 14.5)
  ) {
    return 'direct_shove';
  }

  return 'min_raise_hold';
}

/**
 * R3b: Prices a `12-22bb` NLH opener facing a `<= 22bb` 3-bet reshove (`raises === 2`, closed / heads-up)
 * on exact pot odds (`2.0-2.2bb` already invested!) + pairwise `BF`, eliminating `Raise -> Fold` burns
 * with `88+, AJo+, ATs+, KQs` (`d6040382`, `41912659`, `925e7d67`) while folding when `pairwiseBF` makes it `-EV` (`47b5848a`).
 */
export function shouldCallTournamentOpenerFacingReshove(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly heroInvestedChips: number;
  readonly heroRemainingChips: number;
  readonly toCallChips: number;
  readonly potBeforeCallChips: number;
  readonly bigBlind: number;
  readonly shoverTotalChips: number;
  readonly pairwiseBf: number;
}): boolean | null {
  if (!input.holeCards || input.holeCards.length !== 2) return null;
  const bb = input.bigBlind > 0 ? input.bigBlind : 1;
  const heroTotal = input.heroInvestedChips + input.heroRemainingChips;
  const effTotalBB = Math.min(heroTotal, input.shoverTotalChips) / bb;
  if (!(input.heroInvestedChips >= bb * 1.8) || effTotalBB > 22.5) return null;

  const cls = holdemClass(input.holeCards[0]!, input.holeCards[1]!);
  if (!cls || !STRONG_MIN_RAISE_HOLD_CLASSES.has(cls)) return null;

  const call = Math.min(input.toCallChips, input.heroRemainingChips);
  if (!(call > 0)) return null;
  // Strip any uncallable excess from potBeforeCallChips if shover covers Hero
  const matched = input.heroInvestedChips + call;
  const uncallable = Math.max(0, input.shoverTotalChips - matched);
  const netWinnable = Math.max(1e-6, input.potBeforeCallChips - uncallable);
  const chipPotOdds = call / (netWinnable + call);
  const reqEq = icmRequiredEquityFromPotOdds(chipPotOdds, input.pairwiseBf);

  const shoverRange = holdemTopRange(rejamWidth(effTotalBB));
  const eq = equityVsRange(input.holeCards, shoverRange);
  if (eq === null || !fin(eq)) return null;
  return eq >= reqEq;
}

/**
 * R3c: Caps non-all-in tournament light 3-bet / squeeze bluffs so a Horse NEVER puts in `>= 32%` of its stack
 * non-all-in with a light bluff (`K2s` `14bb / 23.5bb` in Hand `d67e4689`):
 *  - At `<= 26bb` effective (or when `proposedRaiseTo >= 0.32 * heroTotalChips`):
 *    - High-FE blocker classes (`A2s-A9s, KQs, KJs, QJs, 55-77`) convert to direct 3-bet `jam` ONLY when
 *      `pairwiseBF < 1.45`, `callers === 0`, `raiserPosition !== 'early'`, and `raiserDepthBB >= 13`;
 *    - All other light non-value 3-bet / squeeze bluffs (`K2s`, weak suited rags, or high `BF >= 1.45`) return `'block'` (fold/flat).
 */
export function evaluateTournamentLightThreeBetStackCap(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly proposedRaiseToChips: number;
  readonly heroTotalChips: number;
  readonly effectiveStackBB: number;
  readonly raiserPosition: 'early' | 'middle' | 'late' | 'sb' | 'bb';
  readonly callers: number;
  readonly pairwiseBf: number;
  readonly raiserIsAllIn: boolean;
}): 'allow' | 'jam_blocker' | 'block' {
  if (!input.holeCards || input.holeCards.length !== 2) return 'block';
  const stackShare =
    input.heroTotalChips > 0 ? input.proposedRaiseToChips / input.heroTotalChips : 1;
  const inShallowOrHighShareTrap =
    stackShare >= W8B_MAX_LIGHT_THREE_BET_STACK_SHARE ||
    input.effectiveStackBB <= W8B_SHALLOW_THREE_BET_JAM_OR_FOLD_BB;

  if (!inShallowOrHighShareTrap) {
    // Even deeper, block light 3-bet bluffs on severe stone-bubble / FT cliffs (`BF >= 1.75`) against early opens
    if (input.pairwiseBf >= 1.75 && input.raiserPosition === 'early') return 'block';
    return 'allow';
  }

  if (
    input.raiserIsAllIn ||
    input.callers >= 1 ||
    input.pairwiseBf >= W8B_DIRECT_SHOVE_MAX_BF ||
    input.raiserPosition === 'early' ||
    input.effectiveStackBB < 12
  ) {
    return 'block';
  }

  const cls = holdemClass(input.holeCards[0]!, input.holeCards[1]!);
  if (cls && SHALLOW_THREE_BET_JAM_BLOCKER_CLASSES.has(cls)) {
    return 'jam_blocker';
  }
  return 'block';
}

/**
 * R3d: Extends W7A facing-oversize/jam discipline to cold 4-bet shoves (`raises >= 2` when Hero has invested
 * zero voluntary chips, `heroVoluntaryInvested === false` and `heroBet <= bb`):
 * `QJs, KQs, AJo, small/medium pairs (22-99)` NEVER cold-call or cold-reshove over a `raises >= 2` jam/committed war,
 * and `TT, AQo, AJs` also fold cold when `pairwiseBF >= 1.45` (with `JJ, AKo` priced against `overThreeBetJamWidth` at high BF).
 */
export function shouldBlockTournamentColdFourBetWar(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly raises: number;
  readonly heroVoluntarilyInvested: boolean;
  readonly toCallChips: number;
  readonly heroRemainingChips: number;
  readonly netWinnableChips: number;
  readonly effectiveDepthBB: number;
  readonly facingAllInOrCommittingWar: boolean;
  readonly pairwiseBf: number;
}): boolean {
  if (!input.holeCards || input.holeCards.length !== 2) return false;
  if (input.raises < 2 || input.heroVoluntarilyInvested || !input.facingAllInOrCommittingWar) {
    return false;
  }
  const cls = holdemClass(input.holeCards[0]!, input.holeCards[1]!);
  if (!cls) return true;

  const coldFourBetEquilibriumJamWidth = (effectiveDepthBB: number): number => {
    if (effectiveDepthBB <= 20) return 0.075;
    if (effectiveDepthBB <= 30) return 0.055;
    return 0.04;
  };

  // Ultra-premiums (`AA, KK, QQ, AKs`): check exact ICM equity only on extreme bubble/satellite cliffs (`BF >= 2.2`)
  if (COLD_FOUR_BET_ULTRA_PREMIUM_CLASSES.has(cls)) {
    if (input.pairwiseBf < 2.2 || cls === 'AA' || cls === 'KK') return false;
    const call = Math.min(input.toCallChips, input.heroRemainingChips);
    const c = call / Math.max(1e-6, input.netWinnableChips + call);
    const reqEq = icmRequiredEquityFromPotOdds(c, input.pairwiseBf);
    const eq = equityVsRange(
      input.holeCards,
      holdemTopRange(coldFourBetEquilibriumJamWidth(input.effectiveDepthBB))
    );
    return eq !== null && eq < reqEq;
  }

  // `JJ, AKo`: allowed cold vs `raises >= 2` jam ONLY when `pairwiseBF < 1.65` AND equity clears ICM required equity
  if (cls === 'JJ' || cls === 'AKo') {
    if (input.pairwiseBf >= 1.65) return true;
    const call = Math.min(input.toCallChips, input.heroRemainingChips);
    const c = call / Math.max(1e-6, input.netWinnableChips + call);
    const reqEq = icmRequiredEquityFromPotOdds(c, input.pairwiseBf);
    const eq = equityVsRange(
      input.holeCards,
      holdemTopRange(coldFourBetEquilibriumJamWidth(input.effectiveDepthBB))
    );
    return eq !== null && eq < reqEq;
  }

  // `TT, AQs`: allowed cold ONLY when `pairwiseBF < 1.35` and `raises === 2` and equity clears required equity
  if (
    (cls === 'TT' || cls === 'AQs') &&
    input.raises === 2 &&
    input.pairwiseBf < W8B_SURVIVAL_GATE_BF
  ) {
    const call = Math.min(input.toCallChips, input.heroRemainingChips);
    const c = call / Math.max(1e-6, input.netWinnableChips + call);
    const reqEq = icmRequiredEquityFromPotOdds(c, input.pairwiseBf);
    const eq = equityVsRange(
      input.holeCards,
      holdemTopRange(coldFourBetEquilibriumJamWidth(input.effectiveDepthBB))
    );
    return eq !== null ? eq < reqEq : true;
  }

  // Every weaker class (`22-99, AQo, AJo, AJs, ATs, KQs, QJs`, suited connectors, offsuit broadways) NEVER cold-calls/reshoves a cold 4-bet war!
  return true;
}

/**
 * R4a: Wake-behind & live-multiway isolation / side-pot equity discount when uncapped (`>= 8bb`) live opponents
 * remain behind Hero or have already entered the pot non-all-in while Hero still has chips behind.
 */
const TOP_40_HOLDEM_FLOOR_RANGE = holdemTopRange(0.4);

export function computeWakeBehindCallHazard(input: {
  readonly uncappedBehindCount: number;
  readonly uncappedInPotCount: number;
  readonly heroAllInByCall: boolean;
}): number {
  if (activeStackPreservationFrame) {
    noteAllInCallWakeContext({
      uncappedBehindCount: input.uncappedBehindCount,
      heroAllInByCall: input.heroAllInByCall,
    });
  }
  const behindPenalty =
    input.uncappedBehindCount > 0
      ? (input.heroAllInByCall ? 0.018 : W8B_WAKE_BEHIND_PER_SEAT_DISCOUNT) *
        Math.min(3, input.uncappedBehindCount)
      : 0;
  const liveSidePotPenalty =
    !input.heroAllInByCall && input.uncappedInPotCount > 0
      ? 0.038 * Math.min(2, input.uncappedInPotCount)
      : input.uncappedInPotCount > 0
        ? 0.02 * Math.min(2, input.uncappedInPotCount)
        : 0;
  return clamp(behindPenalty + liveSidePotPenalty, 0, W8B_WAKE_BEHIND_MAX_DISCOUNT);
}

/**
 * R4b: Multiway / wake-behind hand-class floor in `holdemAllInCallReference`:
 * When `>= 1` uncapped live players (`>= 8bb`) remain behind Hero OR `>= 2` opponents are already in the pot,
 * garbage hands like `42s` (`683f1375`), `52s` (`e09d3fa8`), and `K4o` (`37abb493`) NEVER flip `fold -> call`
 * (and fold multiway all-in + live-caller spots unless Hero already committed >= 50% of stack).
 */
export function shouldBlockTournamentMultiwayOrBehindGarbageCall(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly inPotCount: number;
  readonly uncappedBehindCount: number;
  readonly uncappedLiveInPotCount: number;
  readonly committed: boolean;
  readonly heroBB: number;
  readonly maxShoveBB: number;
  readonly isSatellite: boolean;
  readonly allInOrFold: boolean;
}): boolean {
  if (!input.holeCards || input.holeCards.length !== 2 || input.committed) return false;
  if (input.inPotCount < 2 && input.uncappedBehindCount < 1 && input.uncappedLiveInPotCount < 1) {
    return false;
  }
  // Preserve Dan's `< 3bb` lone-shove big-stack (`>= 20bb`) call floor when closing, SB, or BTN (<= 2 uncapped blinds behind)
  // with NO live non-all-in caller in the pot (`uncappedBehindCount >= 3` EP/MP/HJ/CO falls through to the bottom-55% trash filter):
  if (
    !input.isSatellite &&
    !input.allInOrFold &&
    input.inPotCount === 1 &&
    input.uncappedLiveInPotCount === 0 &&
    input.uncappedBehindCount < 3 &&
    input.heroBB >= 20 &&
    input.maxShoveBB < 3
  ) {
    return false;
  }

  const c0 = input.holeCards[0]!;
  const c1 = input.holeCards[1]!;
  const cls = holdemClassOf(c0, c1) ?? holdemClass(c0, c1);
  if (!cls) return false;
  if (
    input.inPotCount === 1 &&
    input.uncappedLiveInPotCount === 0 &&
    input.uncappedBehindCount >= 3 &&
    input.maxShoveBB < 3
  ) {
    const clsIdx = HOLDEM_CLASSES.indexOf(cls);
    const score = holdemPreflopScore(c0, c1, false);
    return (clsIdx >= 0 && TOP_40_HOLDEM_FLOOR_RANGE[clsIdx] <= 0) || score < 0.42;
  }
  const score = holdemPreflopScore(c0, c1, false);
  const isPair = c0.rank === c1.rank;
  const isSuited = c0.suit === c1.suit;

  if (isPair) {
    // Tiny pairs 22-44 fold multiway when an uncapped live caller is ALSO in the pot + players behind
    if (
      (cls === '22' || cls === '33' || cls === '44') &&
      input.inPotCount >= 2 &&
      input.uncappedLiveInPotCount >= 1
    ) {
      return true;
    }
    return false;
  }

  // Multiway pot (`inPotCount >= 2`) or live non-all-in caller already in pot:
  if (input.inPotCount >= 2 || input.uncappedLiveInPotCount >= 1) {
    // Reject all offsuit K-rag/Q-rag/J-rag/A-rag (< ATo / KJo / QJo) and all suited rags (`42s, 52s, 63s, 84s, K5s, Q6s`, etc.)
    if (!isSuited) {
      return score < 0.56;
    }
    // Suited: require genuine connected broadway / suited Ace (`A2s+`) / suited connector `65s+` (`score >= 0.48`)
    const hiRank = cls[0];
    const loRank = cls[1];
    if (hiRank === 'A') return false;
    const rankOrder = 'AKQJT98765432';
    const hiIdx = rankOrder.indexOf(hiRank ?? '');
    const loIdx = rankOrder.indexOf(loRank ?? '');
    // Suited connectors `65s, 76s, 87s, 98s, T9s, JTs` have gap === 1 and loIdx <= 8 ('6'); `54s` has loIdx === 9
    const isCleanSuitedConnector = hiIdx >= 0 && loIdx >= 0 && loIdx - hiIdx === 1 && loIdx <= 9;
    if (isCleanSuitedConnector && input.uncappedLiveInPotCount === 0) return false;
    return score < 0.5;
  }

  // Lone jam with `>= 1` uncapped (`>= 8bb`) stacks behind Hero yet to act:
  // Block sub-trash offsuit rags (`K2o-K6o`, `Q2o-Q8o`, `J2o-J8o`, `94o`, etc., `score < 0.26`) and suited deuce/trey non-Ace rags (`42s`, `52s`, `73s`)
  if (!isSuited) {
    return score < 0.26;
  }
  const rankOrder = 'AKQJT98765432';
  const hiIdx = rankOrder.indexOf(cls[0] ?? '');
  const loIdx = rankOrder.indexOf(cls[1] ?? '');
  // Non-Ace/King/Queen suited deuce/trey/four non-connector rags (`42s, 52s, 62s, 72s, 82s, 92s, T2s, J2s, 53s, 63s, 73s, 83s, 93s, 64s, 74s`)
  if (loIdx >= 10 && hiIdx >= 3 && loIdx - hiIdx >= 2) return true;
  if (loIdx === 12 && hiIdx >= 3) return true;
  return score < 0.33;
}

/**
 * R4c: Blocks OOP non-all-in `p.call_open_bar` cold-calls costing `>= 25%` of Hero's stack
 * on bubble / FT stages (`pairwiseBF >= 1.45`) when a covering stack has already entered (`64a14acf`).
 */
export function shouldBlockTournamentBubbleOopHighCostFlat(input: {
  readonly inPositionVsRaiser: boolean;
  readonly toCallChips: number;
  readonly heroRemainingChips: number;
  readonly heroTotalChips: number;
  readonly coveredByEntrantInPot: boolean;
  readonly pairwiseBf: number;
}): boolean {
  if (input.inPositionVsRaiser) return false;
  if (!(input.toCallChips > 0) || input.toCallChips >= input.heroRemainingChips - 1e-6) {
    // All-in call-offs are priced by `holdemAllInCallReference` / V38, not non-all-in OOP flatting
    return false;
  }
  if (!(input.pairwiseBf >= W8B_DIRECT_SHOVE_MAX_BF) || !input.coveredByEntrantInPot) {
    return false;
  }
  const shareOfRemaining =
    input.heroRemainingChips > 0 ? input.toCallChips / input.heroRemainingChips : 1;
  const shareOfTotal = input.heroTotalChips > 0 ? input.toCallChips / input.heroTotalChips : 1;
  return (
    shareOfRemaining >= W8B_OOP_BUBBLE_FLAT_MAX_STACK_SHARE ||
    shareOfTotal >= W8B_OOP_BUBBLE_FLAT_MAX_STACK_SHARE
  );
}

/**
 * R4d: Blocks offsuit-trash (`63o` in Hand `85874edd`) limp-isolation raises on `nearBubble` / `pairwiseBF >= 1.25` bubbles.
 */
export function shouldBlockTournamentBubbleTrashLimpIso(input: {
  readonly holeCards: readonly Card[] | undefined;
  readonly isOmaha: boolean;
  readonly strength: number;
  readonly limpers: number;
  readonly nearBubble: boolean;
  readonly pairwiseBf: number;
}): boolean {
  if (input.limpers < 1) return false;
  if (!input.nearBubble && !(input.pairwiseBf >= W8B_OPEN_JAM_RUNWAY_MIN_BF)) return false;
  if (input.isOmaha) {
    return input.strength < 0.56;
  }
  if (!input.holeCards || input.holeCards.length !== 2) return input.strength < 0.52;
  const c0 = input.holeCards[0]!;
  const c1 = input.holeCards[1]!;
  if (c0.rank === c1.rank) return false;
  const isSuited = c0.suit === c1.suit;
  const score = holdemPreflopScore(c0, c1, false);
  if (!isSuited) {
    // Block all offsuit trash (`63o, 85o, K4o, Q7o, J8o`, etc.) from iso-raising limpers on the bubble!
    return score < 0.58;
  }
  return score < 0.46;
}

/**
 * R4e: Guard for `HorseShortAllInCallFloor.ts` (`shortAllInCallFloor`) when W8B is active:
 *  1) NEVER override `fold -> all_in` on `gs.allInOrFold === true` tables when any uncapped live player
 *     in the pot or behind Hero has `(stack + bet) / bb > 3.0` (`e31c4907`: `42.8bb` `K2s` forced to shove over `1bb` micro-jam into `AA`!).
 *  2) NEVER override `fold -> call` when a live non-all-in opponent has ALREADY voluntarily entered the pot
 *     (`a29c8ed1`: `83o` forced to call `3.2bb` jam + `37.5bb` live caller with `47.1bb` BB behind on Nightly 35K bubble!).
 *  3) NEVER override `fold -> call` when `pairwiseBF >= 1.35` AND either `shoveBB >= 3.0` (where only Hero's posted blind
 *     made `toCallBB < 3.0`, as in `a29c8ed1`), OR `t.satellite === true` (`pairwiseBF >= 1.50` seat-locked satellite).
 */
export function shouldBlockShortAllInCallFloorOverride(input: {
  readonly hero: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly shoveBB: number;
}): boolean {
  if (!isTournamentStackPreservationFrameActive()) return false;
  const { hero, gs } = input;
  if (gs.stage !== 'preflop') return false;
  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const sb = fin(gs.smallBlind) && gs.smallBlind > 0 ? gs.smallBlind : bb * 0.5;
  const blinds = gs.blindSeats as
    | { smallBlind?: number | null; bigBlind?: number | null }
    | undefined;

  // Check live non-all-in opponents at the table:
  const history = (gs.actionHistory ?? []).filter((a) => a.stage === 'preflop');
  const voluntarySeats = new Set<number>();
  for (const a of history) {
    if (a.seat === hero.seat) continue;
    if (a.action === 'call' || a.action === 'raise' || a.action === 'bet') {
      voluntarySeats.add(a.seat);
    }
  }

  let hasLiveNonAllInVoluntaryEntrant = false;
  let hasUncappedLivePlayerOver3BB = false;
  let uncappedLivePlayersBehind = 0;
  const allInOpponents: SeatPlayer[] = [];
  const currentBet = fin(gs.currentBet) ? gs.currentBet : 0;

  for (const p of gs.players ?? []) {
    if (!p || p.seat === hero.seat || p.user_id === hero.user_id || p.is_folded) continue;
    if (p.is_sitting_out && !p.is_all_in) continue;
    if (p.is_all_in) {
      allInOpponents.push(p);
      continue;
    }

    const totalChips = playerTotalChips(p);
    const totalBB = totalChips / bb;
    if (totalBB > 3.0 + 1e-6) {
      hasUncappedLivePlayerOver3BB = true;
    }

    const postedForced = blinds?.bigBlind === p.seat ? bb : blinds?.smallBlind === p.seat ? sb : bb;
    const bet = fin(p.bet) ? p.bet : 0;
    const isVoluntary =
      voluntarySeats.has(p.seat) ||
      bet > postedForced + 1e-3 ||
      (blinds != null && p.seat !== blinds.bigBlind && p.seat !== blinds.smallBlind && bet > 1e-3);
    if (isVoluntary) {
      hasLiveNonAllInVoluntaryEntrant = true;
    } else if (totalBB >= W8B_UNCAPPED_BEHIND_MIN_BB && totalChips > currentBet + 0.5 * bb) {
      uncappedLivePlayersBehind++;
    }
  }

  // (1) AoF full-stack shove trap (`e31c4907`): going all_in risks up to 42.8bb into uncapped stacks behind, NOT < 3bb!
  if (gs.allInOrFold === true && hasUncappedLivePlayerOver3BB) {
    return true;
  }

  // (2) Live non-all-in caller already in the pot (`a29c8ed1`: 3.2bb jam + 37.5bb live caller + 47.1bb BB behind):
  if (hasLiveNonAllInVoluntaryEntrant) {
    return true;
  }

  const t = gs.tournament;

  // (3) Preflop multiway isolation guard (`4e4481c9`: `J8o` UTG forced `fold -> call` with 7 uncapped behind):
  // Keep 100% `< 3 bb` floor when closing action, Heads-Up, SB, or BTN (`uncappedLivePlayersBehind <= 2`),
  // but from UTG/MP/HJ/CO (`uncappedLivePlayersBehind >= 3`) with no covered bounty overlay > 1.5 bb, never force
  // `fold -> call` with bottom-55% trash!
  if (uncappedLivePlayersBehind >= 3) {
    const heroTotal = playerTotalChips(hero);
    let coveredBountyOverlayChips = 0;
    if (t && allInOpponents.length > 0) {
      let maxAllInTot = 0;
      for (const opp of allInOpponents) {
        const oppTot = playerTotalChips(opp);
        if (oppTot > maxAllInTot) maxAllInTot = oppTot;
      }
      for (const opp of allInOpponents) {
        const oppTot = playerTotalChips(opp);
        coveredBountyOverlayChips += computeCoveredBountyChipOverlay({
          tournament: t,
          targetUserId: opp.user_id,
          targetTotalChips: oppTot,
          targetCommittedChips: oppTot,
          targetIsAllIn: true,
          heroTotalChips: heroTotal,
          bigBlind: bb,
          maxInPotOpponentChips: maxAllInTot,
        });
      }
    }
    if (coveredBountyOverlayChips <= 1.5 * bb) {
      if (hero.cards && hero.cards.length === 2) {
        const cls =
          holdemClassOf(hero.cards[0]!, hero.cards[1]!) ??
          holdemClass(hero.cards[0]!, hero.cards[1]!);
        const clsIdx = cls ? HOLDEM_CLASSES.indexOf(cls) : -1;
        const score = holdemPreflopScore(hero.cards[0]!, hero.cards[1]!, false);
        if ((clsIdx >= 0 && TOP_40_HOLDEM_FLOOR_RANGE[clsIdx] <= 0) || score < 0.42) {
          return true;
        }
      } else if (hero.cards && hero.cards.length >= 4) {
        if (!isPlayableConnectedOrSuitedOmahaHand(hero.cards)) {
          return true;
        }
      }
    }
  }

  // (4) High ICM pay-jump / satellite cliff check when shoveBB >= 3.0 (blind-discounted toCallBB < 3.0) or in a satellite:
  if (t && (input.shoveBB >= 3.0 - 1e-6 || t.satellite === true)) {
    const heroTotal = playerTotalChips(hero);
    const bfRead = computePairwiseTournamentBubbleFactor({
      gs,
      tournament: t,
      heroUserId: hero.user_id,
      heroTotalChips: heroTotal,
      riskChips: Math.min(heroTotal, Math.max(bb * input.shoveBB, gs.toCall ?? bb)),
    });
    if (input.shoveBB >= 3.0 - 1e-6 && bfRead.bubbleFactor >= W8B_SURVIVAL_GATE_BF) {
      return true;
    }
    if (bfRead.isSatellite && bfRead.bubbleFactor >= 1.5) {
      return true;
    }
  }

  return false;
}

/**
 * R5 + W9B: Omaha (`PLO4 / PLO5 / PLO6`) Tournament Bubble, Pay-Ladder, Exact Bounty Overlay,
 * Light 3-Bet/Squeeze Cap & 3-Way Spin Multiway Stack-Preservation Engine.
 *  - Gap 1 (`raises === 0` Unopened Bubble Pots): prevents covered medium stacks (`BF >= 1.32`) with
 *    dying micro-stacks alive (`<= min(6bb, 0.5 * heroBB)`) and covering big stacks still to act behind
 *    from bloating unopened pots (`>= 18%` stack risk or uncoordinated offsuit hands).
 *  - Gap 2 & 3 (`BF >= 1.15`, OOP High-Cost Flats & Light 3-Bet/Squeeze Cap): enforces survival down to
 *    `BF >= 1.15`, blocks OOP cold-calls risking `>= 20%` of stack at `BF >= 1.22` with uncoordinated
 *    4/5/6-card hands, and caps non-premium pot-limit light 3-bets/squeezes (`> 32%` of Hero's total stack)
 *    under `BF >= 1.18` unless Hero's range equity clears `icmRequiredEquityFromPotOdds`.
 *  - Gap 4 (Exact PKO / KO / Mystery Bounty Chip Overlay): credits `computeCoveredBountyChipOverlay`
 *    (deducting PKO bust-cost when Hero is also covered) in `effectivePotOdds = call / (pot + call + bountyChips)`.
 *  - Gap 5 (Variant-Aware 4/5/6-Card & Shared-Memory `villainContinuedWidth` + 3-Way Spin Multiway Guard):
 *    conditions `villainContinuedWidth` on `decisionOpponentKnowledge` (`omaha.tournament.preflopRaise` / `threeBet`)
 *    and hole-card count (`4 / 5 / 6`), and applies multiway realization (`eq^1.35+`) + covered 3-handed WTA Spin
 *    risk when 2+ opponents are already all-in / committed (`Spot #10`).
 */
export function evaluateOmahaTournamentBubblePreservation(input: {
  readonly action: 'fold' | 'check' | 'call' | 'jam' | 'raiseTo';
  readonly raiseToChips?: number;
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly isHiLo: boolean;
  readonly raises: number;
  readonly callers: number;
  readonly opts: HorseDecideOpts;
}): {
  readonly overrideToFold: boolean;
  readonly bubbleFactor: number;
  readonly equity: number;
  readonly requiredEquity: number;
} | null {
  if (!isTournamentStackPreservationActive(input.opts)) return null;
  if (input.isHiLo) return null;
  if (input.action !== 'jam' && input.action !== 'raiseTo' && input.action !== 'call') {
    return null;
  }

  const { player, gs, tournament: t } = input;
  const hole = player.cards ?? [];
  if (!t || hole.length < 4 || hole.length > 6) return null;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const heroStack = fin(player.stack) ? Math.max(0, player.stack) : 0;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const heroTotal = heroStack + heroBet;
  const currentBet = fin(gs.currentBet) ? Math.max(0, gs.currentBet) : 0;
  const toCall = Math.max(0, currentBet - heroBet);
  const callChips = Math.min(toCall, heroStack);
  const rawPot = fin(gs.pot) ? Math.max(0, gs.pot) : currentBet + heroBet;
  if (!(heroTotal > 0) || !(heroStack > 0)) return null;

  const isRaiseOrJam = input.action === 'jam' || input.action === 'raiseTo';
  const potRaiseCap = Math.min(
    heroTotal,
    fin(gs.maxRaiseTo) && gs.maxRaiseTo > 0 ? gs.maxRaiseTo : currentBet + rawPot + toCall
  );
  const targetTotal =
    input.action === 'jam'
      ? gs.bettingStructure === 'pot_limit'
        ? potRaiseCap
        : heroTotal
      : input.action === 'raiseTo'
        ? Math.min(
            potRaiseCap,
            Math.max(
              currentBet,
              input.raiseToChips ?? Math.max(currentBet * 3, currentBet + rawPot + toCall)
            )
          )
        : heroBet + callChips;

  const isPlayableCoordinated = isPlayableConnectedOrSuitedOmahaHand(hole);
  const atMs = tournamentDecisionNowMs({ gs, decisionTimeMs: input.opts.decisionTimeMs });

  const resolveVillainWidth = (
    villainId: string | undefined,
    priorRaises: number,
    oppTotalChips: number
  ): number => {
    const holeWidthAdj = hole.length === 6 ? -0.02 : hole.length === 5 ? -0.01 : 0;
    let baseWidth =
      priorRaises >= 3
        ? 0.065
        : priorRaises === 2
          ? 0.11
          : isRaiseOrJam
            ? input.callers >= 1
              ? 0.16
              : oppTotalChips >= heroTotal * 1.8
                ? 0.22
                : 0.18
            : oppTotalChips >= heroTotal * 1.8
              ? 0.24
              : 0.2;
    if (input.opts.mind !== false && villainId && villainId !== player.user_id) {
      try {
        const statKey =
          priorRaises >= 2 ? 'omaha.tournament.threeBet' : 'omaha.tournament.preflopRaise';
        const prior = priorRaises >= 2 ? 0.07 : 0.19;
        const kn = decisionOpponentKnowledge(villainId, statKey, { prior, atMs });
        if (kn && kn.tier !== 'prior' && fin(kn.p) && kn.n > 0) {
          const weight = clamp(kn.n / (kn.n + 16), 0, 0.78);
          const blendedRate = prior * (1 - weight) + kn.p * weight;
          if (priorRaises >= 2) {
            baseWidth = clamp(omahaPreflopDefenceRangeWidth(blendedRate, priorRaises), 0.04, 0.52);
          } else {
            baseWidth = clamp(0.68 * (1 - Math.exp(-blendedRate / 0.25)), 0.1, 0.62);
          }
        }
      } catch {
        /* fallback to variant-anchored equilibrium width */
      }
    }
    return clamp(baseWidth + holeWidthAdj, 0.04, 0.62);
  };

  // =========================================================================
  // GAP 1: Unopened Bubble Pots (`raises === 0`)
  // =========================================================================
  if (input.raises < 1) {
    if (!isRaiseOrJam) return null;
    const preflopActed = new Set<number>();
    for (const a of gs.actionHistory ?? []) {
      if (a.stage === 'preflop' && (a.action === 'call' || a.action === 'check')) {
        preflopActed.add(a.seat);
      }
    }
    let coveringBehind: SeatPlayer | null = null;
    let liveBehindCount = 0;
    for (const p of gs.players ?? []) {
      if (!p || p.seat === player.seat || p.is_folded || p.is_all_in || p.is_sitting_out) continue;
      if (preflopActed.has(p.seat)) continue;
      liveBehindCount++;
      const pTot = playerTotalChips(p);
      if (
        pTot > heroTotal * 1.05 &&
        (coveringBehind === null || pTot > playerTotalChips(coveringBehind))
      ) {
        coveringBehind = p;
      }
    }
    if (!coveringBehind) return null;

    const openRisk = Math.max(0, targetTotal - heroBet);
    if (!(openRisk > 0)) return null;
    const openShareTotal = targetTotal / heroTotal;
    const openShareRem = openRisk / heroStack;
    if (openShareTotal < 0.18 && openShareRem < 0.18 && isPlayableCoordinated) {
      return null;
    }

    const covTotal = playerTotalChips(coveringBehind);
    const bfRead = computeEffectiveTournamentBubbleFactor({
      gs,
      tournament: t,
      heroUserId: player.user_id,
      heroTotalChips: heroTotal,
      opponentUserId: coveringBehind.user_id,
      opponentTotalChips: covTotal,
      riskChips: heroTotal,
    });
    if (!(bfRead.bubbleFactor >= W9B_OMAHA_UNOPENED_BUBBLE_MIN_BF) || bfRead.microStacksAlive < 1) {
      return null;
    }

    const openStepBfRead = computeEffectiveTournamentBubbleFactor({
      gs,
      tournament: t,
      heroUserId: player.user_id,
      heroTotalChips: heroTotal,
      opponentUserId: coveringBehind.user_id,
      opponentTotalChips: covTotal,
      riskChips: Math.min(heroTotal, covTotal, Math.max(openRisk, heroTotal * 0.45)),
    });
    const effOpenBf = 0.5 * (bfRead.bubbleFactor + openStepBfRead.bubbleFactor);
    const pSteal = Math.pow(
      clamp(0.58 - 0.04 * Math.max(0, hole.length - 4), 0.36, 0.6),
      Math.max(1, liveBehindCount)
    );
    const stealCredit = (pSteal / Math.max(0.2, 1 - pSteal)) * rawPot;
    const baseOpenReqEq = clamp(
      (openRisk * effOpenBf - stealCredit) / Math.max(1e-6, rawPot + openRisk * (1 + effOpenBf)),
      0.28,
      0.92
    );
    const uncoordPenalty = isPlayableCoordinated ? 0 : 0.085 + 0.015 * Math.max(0, hole.length - 4);
    const holeCardMargin = isPlayableCoordinated
      ? 0.008 * Math.max(0, hole.length - 4)
      : 0.015 * Math.max(0, hole.length - 4);
    const requiredEquity = clamp(baseOpenReqEq + uncoordPenalty + holeCardMargin, 0.34, 0.96);
    const defendWidth = clamp(
      resolveVillainWidth(coveringBehind.user_id, 1, covTotal) * 0.85,
      0.1,
      0.35
    );
    const equity = omahaPreflopDefenceEquity(hole, player.knownDeadCards ?? [], defendWidth);
    if (equity === null || !fin(equity)) return null;

    return {
      overrideToFold: equity + 1e-9 < requiredEquity,
      bubbleFactor: bfRead.bubbleFactor,
      equity,
      requiredEquity,
    };
  }

  // =========================================================================
  // GAPS 2, 3, 4 & 5: Raised Pots (`raises >= 1`)
  // =========================================================================
  let deepestInPotOpponent: SeatPlayer | null = null;
  const inPotOpponents: SeatPlayer[] = [];
  const committedOpponents: SeatPlayer[] = [];
  for (const p of gs.players ?? []) {
    if (!p || p.seat === player.seat || p.is_folded || (p.is_sitting_out && !p.is_all_in)) continue;
    const pTot = playerTotalChips(p);
    const pBet = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const inPot = p.is_all_in || pBet >= currentBet - 1e-6 || pBet > bb + 1e-6;
    if (!inPot) continue;
    inPotOpponents.push(p);
    if (p.is_all_in || pBet >= pTot * 0.45 || (input.raises >= 2 && pBet >= currentBet - 1e-6)) {
      committedOpponents.push(p);
    }
    if (deepestInPotOpponent === null || pTot > playerTotalChips(deepestInPotOpponent)) {
      deepestInPotOpponent = p;
    }
  }
  if (!deepestInPotOpponent) return null;

  const oppTotal = playerTotalChips(deepestInPotOpponent);
  const effContestMax = Math.min(heroTotal, oppTotal);
  const additionalRisk = Math.max(0, Math.min(targetTotal, effContestMax) - heroBet);
  if (!(additionalRisk > 0)) return null;

  const riskShareOfRemaining = additionalRisk / heroStack;
  const riskShareOfTotal = additionalRisk / heroTotal;
  const totalCommittedShare = Math.min(targetTotal, heroTotal) / heroTotal;

  const heroInPosition = actsAfterOnLaterStreets(gs, player.seat, deepestInPotOpponent.seat);

  const isMultiwayCommittedClash = committedOpponents.length >= 2 && totalCommittedShare >= 0.3;
  const isLightThreeBetOrSqueezeShare = isRaiseOrJam && totalCommittedShare > 0.32;
  const isOopHighCostColdCall =
    !isRaiseOrJam && !heroInPosition && (riskShareOfTotal >= 0.2 || riskShareOfRemaining >= 0.2);
  const isHighCommitCallOrRaise = isRaiseOrJam
    ? riskShareOfRemaining >= 0.32 || riskShareOfTotal >= 0.28 || isLightThreeBetOrSqueezeShare
    : riskShareOfRemaining >= 0.3 || riskShareOfTotal >= 0.26 || isOopHighCostColdCall;

  if (!isHighCommitCallOrRaise && !isMultiwayCommittedClash) {
    return null;
  }

  const proposedTotal = Math.min(targetTotal, heroTotal);
  const effectiveIcmExposureChips = Math.min(
    heroTotal,
    oppTotal,
    isRaiseOrJam
      ? proposedTotal >= heroTotal * 0.85
        ? heroTotal
        : Math.max(proposedTotal, proposedTotal * 1.35)
      : Math.max(heroBet + additionalRisk, (heroBet + additionalRisk) * 2.4)
  );
  const bfRead = computeEffectiveTournamentBubbleFactor({
    gs,
    tournament: t,
    heroUserId: player.user_id,
    heroTotalChips: heroTotal,
    opponentUserId: deepestInPotOpponent.user_id,
    opponentTotalChips: oppTotal,
    riskChips: effectiveIcmExposureChips,
    coveredBountyTargets: inPotOpponents,
    heroMatchedTotalChips: Math.min(targetTotal, heroTotal),
  });

  const bf = bfRead.bubbleFactor;
  if (!isMultiwayCommittedClash) {
    if (bf < W9B_OMAHA_SURVIVAL_MIN_BF) return null;
    if (
      isRaiseOrJam &&
      totalCommittedShare > 0.32 &&
      riskShareOfTotal < 0.28 &&
      bf < W9B_OMAHA_LIGHT_THREE_BET_MIN_BF
    ) {
      return null;
    }
    if (
      !isRaiseOrJam &&
      riskShareOfRemaining < 0.3 &&
      riskShareOfTotal < 0.26 &&
      (!isOopHighCostColdCall || bf < W9B_OMAHA_OOP_FLAT_MIN_BF)
    ) {
      return null;
    }
  }

  const bountyChips = bfRead.coveredBountyOverlayChips;

  // Compute effective pot-odds `c` including exact covered PKO / KO / Mystery Bounty chip overlay:
  let effectivePotOdds: number;
  if (isRaiseOrJam) {
    const effTarget = Math.min(targetTotal, effContestMax);
    const oppBet = Math.min(
      effTarget,
      fin(deepestInPotOpponent.bet) ? Math.max(0, deepestInPotOpponent.bet) : currentBet
    );
    const deadOther = Math.max(0, rawPot - oppBet - heroBet);
    const netWinnableWhenCalled = deadOther + effTarget + heroBet + bountyChips;
    const rawCalledOdds = additionalRisk / Math.max(1e-6, netWinnableWhenCalled + additionalRisk);
    const oppCallMoreBB = Math.max(0, effTarget - oppBet) / bb;
    const estFoldProb =
      input.raises >= 2 || deepestInPotOpponent.is_all_in
        ? 0
        : input.callers >= 1
          ? clamp(0.1 * (oppCallMoreBB / 10), 0, 0.12)
          : oppTotal >= heroTotal * 2
            ? clamp(0.14 * (oppCallMoreBB / 10), 0, 0.18)
            : clamp(0.22 * (oppCallMoreBB / 12), 0, 0.25);
    const uncalledGain = rawPot;
    const foldCredit =
      (estFoldProb / Math.max(0.2, 1 - estFoldProb)) *
      (uncalledGain / Math.max(1e-6, netWinnableWhenCalled + additionalRisk));
    effectivePotOdds = clamp(rawCalledOdds - foldCredit * 0.5, 0.08, 0.58);
  } else {
    const matched = heroBet + callChips;
    let uncallable = 0;
    for (const p of gs.players ?? []) {
      if (p && p.seat !== player.seat) {
        uncallable += Math.max(0, (p.bet ?? 0) - matched);
      }
    }
    const netWinnable = Math.max(1e-6, rawPot - uncallable + bountyChips);
    effectivePotOdds = callChips / (netWinnable + callChips);
  }

  const baseReqEq = icmRequiredEquityFromPotOdds(effectivePotOdds, bf);
  const holeCountPenalty = 0.016 * Math.max(0, hole.length - 4);
  const multiwaySqueezePenalty = input.callers >= 1 ? 0.028 * Math.min(2, input.callers) : 0;
  const nonAllInFlatPostflopPenalty =
    !isRaiseOrJam && callChips < heroStack - bb * 0.5
      ? (heroInPosition ? 0.025 : 0.045) + (!heroInPosition && !isPlayableCoordinated ? 0.065 : 0)
      : 0;
  const lightThreeBetShapePenalty =
    isRaiseOrJam && totalCommittedShare > 0.32 && !isPlayableCoordinated ? 0.055 : 0;
  const heroCoveredInMultiway =
    isMultiwayCommittedClash &&
    committedOpponents.some((p) => playerTotalChips(p) >= heroTotal - 1e-6);
  const isThreeHandedWta =
    isSinglePaidWinnerTakeAllStage(t) &&
    ((t.playersLeft ?? 0) === 3 ||
      (gs.players ?? []).filter((p) => playerTotalChips(p) > 0).length === 3);
  const multiwayCoveredClashPenalty = heroCoveredInMultiway
    ? isThreeHandedWta
      ? 0.055
      : 0.035
    : 0;

  const requiredEquity = clamp(
    baseReqEq +
      holeCountPenalty +
      multiwaySqueezePenalty +
      nonAllInFlatPostflopPenalty +
      lightThreeBetShapePenalty +
      multiwayCoveredClashPenalty,
    0.16,
    0.98
  );

  const villainContinuedWidth = resolveVillainWidth(
    deepestInPotOpponent.user_id,
    input.raises,
    oppTotal
  );
  const rawEq = omahaPreflopDefenceEquity(hole, player.knownDeadCards ?? [], villainContinuedWidth);
  if (rawEq === null || !fin(rawEq)) return null;

  const multiwayExponent = isMultiwayCommittedClash
    ? 1.35 + 0.08 * Math.max(0, hole.length - 4) + 0.15 * Math.max(0, committedOpponents.length - 2)
    : 1;
  const equity = isMultiwayCommittedClash ? Math.pow(clamp(rawEq, 0, 1), multiwayExponent) : rawEq;

  return {
    overrideToFold: equity + 1e-9 < requiredEquity,
    bubbleFactor: bf,
    equity,
    requiredEquity,
  };
}
