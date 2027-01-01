/**
 * Wave-9 W9C Post-Phase-7 `wager_rules` Blanket-Fold Veto Fence for `PLO4`, `PLO5`, and `PLO6`
 * Tournaments (`HorseOmahaTournamentWagerFence.ts`).
 *
 * Strictly scoped to single-board, high-only `plo4` (4 cards), `plo5` (5 cards), and `plo6`
 * (6 cards) tournament hands (`isW4cOptionActive(opts) === true`, `!splitLow8OrBetter`,
 * `(boardCount ?? 1) === 1`, `!bombPot`, `!allInOrFold`) across all tournament formats
 * (`mtt`, `sng`, `spin`, `hu_sng` - regular, PKO, Mystery Bounty, and Satellite).
 *
 * Prevents post-Phase-7 categorical/synthetic `wager_rules` stages (`plo6RiverNutDiscipline`,
 * `paired_board_fold`, `omaha_big_bet_call_fold`, `omaha_reraised_pot_fold`,
 * `omaha_outermost_call_discipline`, `omaha_reraised_pot_rules_then_call_vs_raise`, and
 * `omaha_facing_bet_ev`) from overturning a standing `call` (or `all_in` call) into `fold` when:
 *   1. Phase 7 `tournament_utility` actively evaluated and selected the call over folding; OR
 *   2. Hero's decision equity clears exact nonlinear ICM + bounty/satellite required equity plus
 *      street realization margin (`+0.04` river / closing all-in, `+0.06` turn, `+0.07` flop); OR
 *   3. Hero is pot-committed (`wholeHandInvested >= 58%` of `wholeHandInvested + call` with
 *      `callablePotOdds <= 0.24`) and clears `icmRequiredEquity + 0.04`.
 *
 * Pure, deterministic, identity-blind: zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`,
 * zero unshown opponent hole cards. Cash games and `opts = {}` are 100% untouched (`false`).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import { omahaRiverBeatProbability, scoreOmahaHiPartial } from './HorseEval.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import {
  boardIsPaired,
  pairedBoardCallablePrice,
  reconstructWholeHandHeroInvested,
} from './HorsePloPairedBoardFold.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import {
  deductPkoBustCostFromBountyOverlay,
  hasFundedTournamentBounty,
} from './HorseTournamentIcmAndPkoContinuity.js';
import {
  computeNonlinearIcmRequiredEquity,
  computeTournamentPostflopEffectiveBubbleFactor,
} from './HorseTournamentPostflopDiscipline.js';

export type OmahaTournamentFencedStage =
  | 'plo6_river_nut_discipline'
  | 'paired_board_fold'
  | 'omaha_big_bet_call_fold'
  | 'omaha_reraised_pot_fold'
  | 'omaha_outermost_call_discipline'
  | 'omaha_reraised_pot_rules_then_call_vs_raise'
  | 'omaha_facing_bet_ev';

export interface OmahaTournamentWagerFenceContext {
  readonly stage?: OmahaTournamentFencedStage;
  readonly decisionEquity?: number | null;
}

const OMAHA_TOURNEY_FENCE_HOLE_COUNTS: Readonly<Record<string, number>> = Object.freeze({
  plo4: 4,
  plo5: 5,
  plo6: 6,
});
const OMAHA_TOURNEY_FORMATS: ReadonlySet<string> = new Set(['mtt', 'sng', 'spin', 'hu_sng']);

const FENCE_RIVER_OR_CLOSING_MARGIN = 0.04;
const FENCE_TURN_MARGIN = 0.06;
const FENCE_FLOP_MARGIN = 0.07;
const FENCE_COMMIT_MIN_RATIO = 0.58;
const FENCE_COMMIT_MAX_POT_ODDS = 0.24;
const FENCE_PAIRED_COMMIT_MIN_RATIO = 0.55;

const DECK_RANKS: ReadonlyArray<Card['rank']> = [
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'T',
  'J',
  'Q',
  'K',
  'A',
];
const DECK_SUITS: ReadonlyArray<Card['suit']> = ['clubs', 'diamonds', 'hearts', 'spades'];

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function isOmahaTournamentFenceInScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts
): number {
  if (!isW4cOptionActive(opts)) return 0;
  if (gs.gameMode === 'cash') return 0;
  const isTourney =
    gs.gameMode === 'tournament' ||
    gs.tournament != null ||
    OMAHA_TOURNEY_FORMATS.has(String(gs.format ?? '').toLowerCase());
  if (!isTourney) return 0;
  const variant = String(gs.gameVariant ?? '').toLowerCase();
  const expectedHole = OMAHA_TOURNEY_FENCE_HOLE_COUNTS[variant];
  if (!expectedHole) return 0;
  if (gs.variantRules?.splitLow8OrBetter === true) return 0;
  if ((gs.boardCount ?? 1) !== 1 || gs.communityCards2?.length || gs.communityCards3?.length) {
    return 0;
  }
  if (gs.bombPot === true || gs.allInOrFold === true) return 0;
  if (!Array.isArray(player.cards) || player.cards.length !== expectedHole) return 0;
  return expectedHole;
}

/**
 * Compact exact Malmuth-Harville seat/prize equity (`<= 10` representative stacks) used for
 * equal-seat Satellites and preflop multi-paid bubble stages.
 */
function compactMalmuthHarvilleEquity(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIdx: number
): number {
  const n = stacks.length;
  if (heroIdx < 0 || heroIdx >= n || !(stacks[heroIdx]! > 0)) return 0;
  const kMax = Math.min(n, payouts.length);
  if (kMax <= 0) return 0;
  let prizeSum = 0;
  for (let i = 0; i < kMax; i++) prizeSum += Math.max(0, payouts[i]!);
  if (!(prizeSum > 0)) return 0;
  const norm = new Array<number>(kMax);
  for (let i = 0; i < kMax; i++) norm[i] = (Math.max(0, payouts[i]!) / prizeSum) * 100;

  let totalChips = 0;
  for (let i = 0; i < n; i++) totalChips += Math.max(0, stacks[i]!);
  if (!(totalChips > 0)) return 0;

  const memo = new Float64Array(1 << n);
  memo.fill(-1);
  const solve = (mask: number, place: number, remTotal: number): number => {
    if (place >= kMax || !(remTotal > 0)) return 0;
    const cached = memo[mask]!;
    if (cached >= 0) return cached;
    let eq = 0;
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0) continue;
      const si = stacks[i]!;
      if (!(si > 0)) continue;
      const pFirst = si / remTotal;
      if (i === heroIdx) eq += pFirst * norm[place]!;
      else if (place + 1 < kMax) eq += pFirst * solve(mask | (1 << i), place + 1, remTotal - si);
    }
    memo[mask] = eq;
    return eq;
  };
  return solve(0, 0, totalChips);
}

function computeSatelliteOrBubblePairwiseFactor(
  gs: HorseGameStateV2,
  heroUserId: string,
  heroStreetStartChips: number,
  oppCurrentChips: number,
  riskChips: number,
  winChips: number
): number {
  const baseIcm = computeTournamentPostflopEffectiveBubbleFactor({
    gs,
    heroUserId,
    heroCurrentTotalChips: heroStreetStartChips,
    opponentCurrentTotalChips: oppCurrentChips,
    riskChips,
    winChips,
  });
  if (baseIcm.effBF > 1.001) return baseIcm.effBF;

  const t = gs.tournament;
  if (!t || t.satellite !== true) return 1;

  const seats = Math.max(
    1,
    Math.floor(
      fin(t.satelliteSeats) && t.satelliteSeats > 0
        ? t.satelliteSeats
        : fin(t.spotsPaid) && t.spotsPaid > 0
          ? t.spotsPaid
          : 0
    )
  );
  const rawField = Array.isArray(t.stacks)
    ? t.stacks.filter((s): s is number => fin(s) && s > 0)
    : [];
  const tableStacks = (gs.players ?? [])
    .filter((p) => p && (!p.is_sitting_out || p.is_all_in))
    .map((p) => Math.max(0, (fin(p.stack) ? p.stack : 0) + (fin(p.bet) ? p.bet : 0)))
    .filter((s) => s > 0);
  const playersLeft = fin(t.playersLeft)
    ? Math.floor(t.playersLeft)
    : Math.max(rawField.length, tableStacks.length);
  if (!(seats >= 1) || playersLeft <= seats || !(heroStreetStartChips > 0) || !(riskChips > 0)) {
    return 1;
  }
  if (!t.nearBubble && !t.handForHand && playersLeft > Math.ceil(seats * 1.45)) {
    return 1;
  }

  const candidateStacks =
    rawField.length >= 3 && rawField.length <= 10 ? rawField.slice() : tableStacks.slice();
  if (candidateStacks.length < 3 || candidateStacks.length > 10) return 1;

  let heroIdx = 0;
  let bestDiff = Math.abs(candidateStacks[0]! - heroStreetStartChips);
  for (let i = 1; i < candidateStacks.length; i++) {
    const d = Math.abs(candidateStacks[i]! - heroStreetStartChips);
    if (d < bestDiff) {
      bestDiff = d;
      heroIdx = i;
    }
  }
  candidateStacks[heroIdx] = heroStreetStartChips;

  let oppIdx = -1;
  let bestOppDiff = Infinity;
  const targetOpp = oppCurrentChips > 0 ? oppCurrentChips : heroStreetStartChips;
  for (let i = 0; i < candidateStacks.length; i++) {
    if (i === heroIdx) continue;
    const d = Math.abs(candidateStacks[i]! - targetOpp);
    if (d < bestOppDiff) {
      bestOppDiff = d;
      oppIdx = i;
    }
  }
  if (oppIdx < 0) return 1;
  if (oppCurrentChips > 0) candidateStacks[oppIdx] = Math.max(candidateStacks[oppIdx]!, winChips);

  const modelSeats = Math.min(candidateStacks.length - 1, seats);
  if (modelSeats < 1) return 1;
  const equalPayouts = new Array<number>(modelSeats).fill(100 / modelSeats);
  const effRisk = Math.min(heroStreetStartChips, riskChips);
  const effWin = Math.max(effRisk, winChips);

  const eqFold = compactMalmuthHarvilleEquity(candidateStacks, equalPayouts, heroIdx);
  const up = candidateStacks.slice();
  up[heroIdx] = heroStreetStartChips + effWin;
  up[oppIdx] = Math.max(0, up[oppIdx]! - effWin);
  const eqUp = compactMalmuthHarvilleEquity(up, equalPayouts, heroIdx);

  const down = candidateStacks.slice();
  down[heroIdx] = Math.max(0, heroStreetStartChips - effRisk);
  down[oppIdx] = down[oppIdx]! + effRisk;
  const eqDown = down[heroIdx]! > 0 ? compactMalmuthHarvilleEquity(down, equalPayouts, heroIdx) : 0;

  const gainPerChip = Math.max(0, eqUp - eqFold) / Math.max(1, effWin);
  const lossPerChip = Math.max(0, eqFold - eqDown) / Math.max(1, effRisk);
  if (!(gainPerChip > 1e-9) || !(lossPerChip > gainPerChip)) return 1;
  return clamp(lossPerChip / gainPerChip, 1, 5.5);
}

/**
 * Computes covered PKO / regular Bounty / active Mystery Bounty chip-equivalent overlay
 * (`coveredBountyChips >= 0`), deducting ICM near-bubble bust cost when Hero is covered/crippled.
 */
function computeCoveredOmahaTournamentBountyChips(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  heroWholeHandTotal: number
): number {
  const t = gs.tournament;
  if (!t || t.satellite === true) return 0;

  const liveOpps = (gs.players ?? []).filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (liveOpps.length === 0) return 0;

  let maxLiveOppTotal = 0;
  for (const opp of liveOpps) {
    const oppInv = reconstructWholeHandHeroInvested(
      opp,
      opp.seat,
      gs.actionHistory,
      gs.stage,
      (gs.communityCards ?? []).length
    );
    const oppTot = oppInv + (fin(opp.stack) ? Math.max(0, opp.stack) : 0);
    if (oppTot > maxLiveOppTotal) maxLiveOppTotal = oppTot;
  }

  // Total chips in play and regular prize pool for cent -> chip conversion
  const entrants = Math.max(
    1,
    fin(t.entrants) && t.entrants > 0
      ? t.entrants
      : fin(t.playersLeft) && t.playersLeft > 0
        ? t.playersLeft
        : liveOpps.length + 1
  );
  const startChips =
    fin(t.startingStackChips) && t.startingStackChips > 0
      ? t.startingStackChips
      : fin(t.avgStackChips) && t.avgStackChips > 0
        ? t.avgStackChips
        : Math.max(heroWholeHandTotal, maxLiveOppTotal);
  const fieldSum = Array.isArray(t.stacks)
    ? t.stacks.reduce((acc, s) => acc + (fin(s) && s > 0 ? s : 0), 0)
    : 0;
  const totalFieldChips = fieldSum > 0 ? fieldSum : entrants * startChips;
  const regPoolCents =
    fin(t.prizePoolCents) && t.prizePoolCents > 0
      ? t.prizePoolCents
      : fin(t.buyInCents) && t.buyInCents > 0
        ? t.buyInCents * entrants
        : 0;

  let totalOverlay = 0;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  for (const opp of liveOpps) {
    const oppStack = fin(opp.stack) ? Math.max(0, opp.stack) : 0;
    const oppBet = fin(opp.bet) ? Math.max(0, opp.bet) : 0;
    if (!(oppBet > heroBet + 0.005)) continue;
    const oppInv = reconstructWholeHandHeroInvested(
      opp,
      opp.seat,
      gs.actionHistory,
      gs.stage,
      (gs.communityCards ?? []).length
    );
    const oppWholeTotal = oppInv + oppStack;
    // Opponent must be all-in (or >= 88% stack committed) and covered by Hero
    if (!opp.is_all_in && oppStack > 0.12 * Math.max(1, oppWholeTotal)) continue;
    if (heroWholeHandTotal < oppWholeTotal - 1e-9) continue;
    if (!hasFundedTournamentBounty({ tournament: t, targetUserId: opp.user_id })) continue;

    let payableCents = 0;
    if (t.isMysteryBounty === true && t.mysteryBountyStage === 'active') {
      payableCents = fin(t.mysteryMeanCents)
        ? Math.max(0, t.mysteryMeanCents)
        : fin(t.meanBountyCents)
          ? Math.max(0, t.meanBountyCents)
          : 0;
    } else {
      const headCents =
        t.bountyByUser && fin(t.bountyByUser[opp.user_id])
          ? Math.max(0, t.bountyByUser[opp.user_id]!)
          : fin(t.meanBountyCents)
            ? Math.max(0, t.meanBountyCents)
            : 0;
      payableCents = t.isPko === true ? headCents * 0.5 : headCents;
    }

    let rawChips = 0;
    if (payableCents > 0 && regPoolCents > 0 && totalFieldChips > 0) {
      rawChips = (payableCents / regPoolCents) * totalFieldChips;
    } else if (fin(t.bountyFactor) && t.bountyFactor > 0 && startChips > 0) {
      rawChips = t.bountyFactor * startChips * 0.35;
    }
    if (rawChips > 0) {
      totalOverlay += deductPkoBustCostFromBountyOverlay({
        rawOverlayChips: rawChips,
        tournament: t,
        targetUserId: opp.user_id,
        heroTotalChips: heroWholeHandTotal,
        targetTotalChips: oppWholeTotal,
        bigBlind: fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1,
        maxLiveOpponentChips: maxLiveOppTotal,
      });
    }
  }
  return totalOverlay;
}

/**
 * Deterministic card-seeded Omaha (`4`, `5`, or `6` cards) rollout equity against `oppCount`
 * live opponents when no precomputed decision equity memo was passed. Zero `fastRandom()`.
 */
function deterministicOmahaFallbackEquity(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[],
  oppCount: number
): number {
  const holeCount = hole.length;
  const liveOpps = Math.max(1, Math.min(5, oppCount));
  if (holeCount < 4 || holeCount > 6 || board.length > 5) return 0;
  if (board.length === 5 && liveOpps === 1) {
    const beaten = omahaRiverBeatProbability([...hole], [...board], holeCount);
    if (beaten !== null) return clamp(1 - beaten, 0, 1);
  }

  const used = new Set<string>();
  let seed = 2166136261 >>> 0;
  for (const c of [...hole, ...board, ...dead]) {
    if (!c) continue;
    const key = `${c.rank}:${c.suit}`;
    used.add(key);
    for (let k = 0; k < key.length; k++) {
      seed ^= key.charCodeAt(k);
      seed = Math.imul(seed, 16777619) >>> 0;
    }
  }
  seed = (seed ^ (liveOpps * 2654435761)) >>> 0;

  const unseen: Card[] = [];
  for (const r of DECK_RANKS) {
    for (const s of DECK_SUITS) {
      if (!used.has(`${r}:${s}`)) unseen.push({ rank: r, suit: s });
    }
  }
  const boardNeed = 5 - board.length;
  const totalNeed = boardNeed + liveOpps * holeCount;
  if (unseen.length < totalNeed) return 0;

  const nextUint = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };

  const pool = unseen.slice();
  const samples = board.length === 0 ? 128 : 144;
  let eqSum = 0;
  for (let s = 0; s < samples; s++) {
    for (let j = 0; j < totalNeed; j++) {
      const pick = j + (nextUint() % (pool.length - j));
      const tmp = pool[j]!;
      pool[j] = pool[pick]!;
      pool[pick] = tmp;
    }
    const fullBoard = board.concat(pool.slice(0, boardNeed));
    const heroScore = scoreOmahaHiPartial([...hole], fullBoard);
    let maxOpp = -1;
    let tiesWithHero = 0;
    for (let o = 0; o < liveOpps; o++) {
      const start = boardNeed + o * holeCount;
      const oppScore = scoreOmahaHiPartial(pool.slice(start, start + holeCount), fullBoard);
      if (oppScore > maxOpp) maxOpp = oppScore;
      if (oppScore === heroScore) tiesWithHero++;
    }
    if (heroScore > maxOpp) eqSum += 1;
    else if (heroScore === maxOpp) eqSum += 1 / (tiesWithHero + 1);
  }
  return eqSum / samples;
}

function didPhase7ActivelySelectCall(decision: HorseDecision): boolean {
  const tu = decision.tournamentUtility;
  if (!tu) return false;
  if ((tu as { applied?: unknown }).applied === true) return true;
  if (tu.selectedAction !== decision.action) return false;
  if (tu.baselineRetainedForUncertainty === true || tu.baselineRetainedForContinuation === true) {
    return false;
  }
  if (tu.overrodeBaseline === true) return true;
  if (Array.isArray(tu.candidates)) {
    const sel = tu.candidates.find((c) => c.action === decision.action);
    const fld = tu.candidates.find((c) => c.action === 'fold');
    if (sel && fld && fin(sel.combinedUtility) && fin(fld.combinedUtility)) {
      return sel.combinedUtility > fld.combinedUtility + 1e-6;
    }
  }
  return false;
}

/**
 * Returns `true` when `decision` is a standing `call` (or `all_in` call) in a `PLO4`, `PLO5`, or
 * `PLO6` tournament that MUST NOT be overturned to `fold` by post-Phase-7 categorical `wager_rules`.
 */
export function shouldPreserveOmahaTournamentPricedCall(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts,
  ctx?: OmahaTournamentWagerFenceContext
): boolean {
  try {
    const holeCount = isOmahaTournamentFenceInScope(player, gs, opts);
    if (holeCount === 0) return false;

    const stack = fin(player.stack) ? Math.max(0, player.stack) : 0;
    const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
    const rawToCall = fin(gs.toCall)
      ? Math.max(0, gs.toCall)
      : Math.max(0, (fin(gs.currentBet) ? gs.currentBet : 0) - heroBet);
    if (!(rawToCall > 0.005) || !(stack > 0)) return false;

    const isStandingCall =
      decision.action === 'call' || (decision.action === 'all_in' && stack <= rawToCall + 0.005);
    if (!isStandingCall) return false;

    // Criterion 1: Phase 7 `tournament_utility` actively evaluated & selected the call
    if (didPhase7ActivelySelectCall(decision)) return true;

    const board = gs.communityCards ?? [];
    const callable = pairedBoardCallablePrice({
      hero: player,
      players: gs.players ?? [],
      toCall: rawToCall,
      pot: fin(gs.pot) ? Math.max(0, gs.pot) : 0,
    });
    const callChips = callable.call;
    if (!(callChips > 0.005)) return false;

    const wholeHandInvested = reconstructWholeHandHeroInvested(
      player,
      player.seat,
      gs.actionHistory,
      gs.stage,
      board.length
    );
    const wholeHandTotal = wholeHandInvested + stack;
    const wholeHandInvestedRatio =
      wholeHandInvested / Math.max(1e-9, wholeHandInvested + callChips);

    // Paired-board non-committed guard: keep Dan's paired-board <= Two-Pair fold when Hero is
    // NOT pot-committed (< 55% invested) unless Phase 7 actively selected the call above.
    if (ctx?.stage === 'paired_board_fold' && board.length >= 3 && boardIsPaired(board)) {
      const cat = Math.floor(scoreOmahaHiPartial(player.cards, board) / 0x100000);
      if (cat <= 3 && wholeHandInvestedRatio < FENCE_PAIRED_COMMIT_MIN_RATIO - 1e-9) {
        return false;
      }
    }

    const liveOpps = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
    );
    if (liveOpps.length === 0) return false;

    let maxOppCurrent = 0;
    let anyOppHasChipsAfterMatch = false;
    const matchedTotal = heroBet + callChips;
    for (const opp of liveOpps) {
      const st = fin(opp.stack) ? Math.max(0, opp.stack) : 0;
      const bt = fin(opp.bet) ? Math.max(0, opp.bet) : 0;
      if (st + bt > maxOppCurrent) maxOppCurrent = st + bt;
      if (!opp.is_all_in && st + Math.max(0, bt - matchedTotal) > 0.005) {
        anyOppHasChipsAfterMatch = true;
      }
    }

    const coveredBountyChips = computeCoveredOmahaTournamentBountyChips(player, gs, wholeHandTotal);
    const callablePotOdds =
      callChips / Math.max(1e-9, callable.pot + callChips + coveredBountyChips);

    const effBF = computeSatelliteOrBubblePairwiseFactor(
      gs,
      player.user_id,
      stack + heroBet,
      maxOppCurrent,
      callChips,
      callable.pot
    );
    const icmReq = computeNonlinearIcmRequiredEquity(callablePotOdds, effBF);

    // Resolve Hero's recorded decision equity or deterministic card-seeded fallback
    let heroEquity: number | null =
      fin(ctx?.decisionEquity) && ctx!.decisionEquity >= 0 && ctx!.decisionEquity <= 1
        ? ctx!.decisionEquity
        : null;
    if (heroEquity === null && decision.tournamentUtility?.candidates) {
      const sel = decision.tournamentUtility.candidates.find((c) => c.action === decision.action);
      if (sel && fin(sel.winProbability)) heroEquity = sel.winProbability;
    }
    if (heroEquity === null) {
      heroEquity = deterministicOmahaFallbackEquity(
        player.cards,
        board,
        player.knownDeadCards ?? [],
        liveOpps.length
      );
    }

    // Criterion 3: Pot-committed (`wholeHandInvestedRatio >= 0.58` and `callablePotOdds <= 0.24`)
    if (
      wholeHandInvestedRatio >= FENCE_COMMIT_MIN_RATIO - 1e-9 &&
      callablePotOdds <= FENCE_COMMIT_MAX_POT_ODDS + 1e-9 &&
      heroEquity >= icmReq + FENCE_RIVER_OR_CLOSING_MARGIN - 1e-9
    ) {
      return true;
    }

    // Criterion 2: Recorded decision equity clears `icmReq + streetRealizationMargin`
    const street = String(gs.stage ?? '').toLowerCase();
    const closesAllFutureBetting =
      street === 'river' || callChips >= stack - 0.005 || !anyOppHasChipsAfterMatch;
    const baseMargin = closesAllFutureBetting
      ? FENCE_RIVER_OR_CLOSING_MARGIN
      : street === 'turn'
        ? FENCE_TURN_MARGIN
        : FENCE_FLOP_MARGIN;
    const multiCardBehindMargin = !closesAllFutureBetting && holeCount >= 5 ? 0.01 : 0;

    return heroEquity >= icmReq + baseMargin + multiCardBehindMargin - 1e-9;
  } catch {
    return false;
  }
}
