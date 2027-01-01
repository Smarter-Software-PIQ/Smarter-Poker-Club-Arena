/**
 * PLO4/PLO5/PLO6 SMALL-BET RAISE-EXPLOIT COUNTER (2026-12-30, extended 2026-12-31 for tournaments).
 *
 * Pure module reading ONLY the shared opponent knowledge read
 * (`decisionOpponentKnowledge` for `'omaha.cash.raiseVsSmallBet'` / `'omaha.tournament.raiseVsSmallBet'`
 * and `'omaha.cash.foldToBet'` / `'omaha.tournament.foldToBet'`) with zero direct local memory calls,
 * zero sample-count cliffs, zero identity branching, and zero RNG/clock calls.
 *
 * When `tier === 'prior'` (no HUD/record packet installed, as in all synthetic unit
 * tests without an installed packet), `omahaSmallBetRaiserRead` returns inactive
 * so decisions without an installed packet are 100% unchanged.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaDrawQuality,
  omahaMadeClass,
  variantInfo,
  type OmahaDrawInfo,
  type OmahaMadeInfo,
} from './HorseEval.js';
import { omahaIsTournamentMode, omahaTournamentScopeNow } from './HorseOmahaTournamentScope.js';
import { isW4cLifetimeHudActive } from './HorseSmallProbeValueRaise.js';
import { RANK_VALUES } from './PokerEngine.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  decisionRecordContext,
  decisionRecordInstalled,
} from './opponentRecord/OpponentRecordDecision.js';

export const OMAHA_SMALL_BET_RAISE_PRIOR = 0.12;
export const OMAHA_FOLD_TO_BET_PRIOR = 0.38;
export const OMAHA_TOURNAMENT_SMALL_BET_RAISE_PRIOR = 0.11;
export const OMAHA_TOURNAMENT_FOLD_TO_BET_PRIOR = 0.45;
export const OMAHA_SMALL_BET_RAISE_Z_MIN = 1.75;
export const OMAHA_SMALL_BET_RAISE_P_MIN = 0.2;
export const OMAHA_SMALL_BET_RAISE_FILTER_P_MIN = 0.22;
export const OMAHA_SMALL_BET_FRAC_MAX = 0.45;
export const OMAHA_SMALL_BET_UPSIZE_FRAC = 0.68;
export const OMAHA_RAISED_SMALL_BET_FRAC_MAX = 0.48;

export interface OmahaSmallBetReadOptions {
  readonly mode?: 'cash' | 'tournament';
  readonly icmDamp?: number;
}

export interface OmahaSmallBetRaiserRead {
  readonly active: boolean;
  readonly smallRaiseRate: number;
  readonly excessRaise: number;
  readonly z: number;
  readonly foldToBet: number;
  readonly foldActive: boolean;
}

const INACTIVE_READ: OmahaSmallBetRaiserRead = Object.freeze({
  active: false,
  smallRaiseRate: OMAHA_SMALL_BET_RAISE_PRIOR,
  excessRaise: 0,
  z: 0,
  foldToBet: OMAHA_FOLD_TO_BET_PRIOR,
  foldActive: false,
});

const INACTIVE_TOURNAMENT_READ: OmahaSmallBetRaiserRead = Object.freeze({
  active: false,
  smallRaiseRate: OMAHA_TOURNAMENT_SMALL_BET_RAISE_PRIOR,
  excessRaise: 0,
  z: 0,
  foldToBet: OMAHA_TOURNAMENT_FOLD_TO_BET_PRIOR,
  foldActive: false,
});

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const round2 = (x: number): number => Math.round(x * 100) / 100;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Shared opponent read for raising small bets (`omaha.cash.raiseVsSmallBet` in cash,
 * `omaha.tournament.raiseVsSmallBet` in tournaments) paired with `foldToBet`.
 */
export function omahaSmallBetRaiserRead(
  opponentId: string,
  atMs: number,
  opts?: OmahaSmallBetReadOptions
): OmahaSmallBetRaiserRead {
  const resolvedMode: 'cash' | 'tournament' =
    opts?.mode ??
    (decisionRecordContext()?.mode === 'tournament' || omahaTournamentScopeNow().extension
      ? 'tournament'
      : 'cash');
  const inactive = resolvedMode === 'tournament' ? INACTIVE_TOURNAMENT_READ : INACTIVE_READ;
  if (typeof opponentId !== 'string' || opponentId.length === 0) return inactive;
  if (resolvedMode === 'tournament' && !decisionRecordInstalled()) {
    return inactive;
  }
  const raiseStat =
    resolvedMode === 'tournament'
      ? 'omaha.tournament.raiseVsSmallBet'
      : 'omaha.cash.raiseVsSmallBet';
  const foldStat =
    resolvedMode === 'tournament' ? 'omaha.tournament.foldToBet' : 'omaha.cash.foldToBet';
  const raisePrior =
    resolvedMode === 'tournament'
      ? OMAHA_TOURNAMENT_SMALL_BET_RAISE_PRIOR
      : OMAHA_SMALL_BET_RAISE_PRIOR;
  const foldPrior =
    resolvedMode === 'tournament' ? OMAHA_TOURNAMENT_FOLD_TO_BET_PRIOR : OMAHA_FOLD_TO_BET_PRIOR;

  const r = decisionOpponentKnowledge(opponentId, raiseStat, {
    prior: raisePrior,
    atMs,
  });
  if (!r || r.tier === 'prior') return inactive;
  const z = (r.p - raisePrior) / Math.max(0.01, r.se);
  const damp = fin(opts?.icmDamp) ? clamp(opts.icmDamp, 0, 1) : 1;
  const effectiveZ = resolvedMode === 'tournament' ? z * damp : z;
  const rawExcess = Math.max(0, r.p - raisePrior);
  const excessRaise = resolvedMode === 'tournament' ? rawExcess * damp : rawExcess;
  const effectiveRate = raisePrior + excessRaise;
  const active =
    effectiveZ >= OMAHA_SMALL_BET_RAISE_Z_MIN && effectiveRate >= OMAHA_SMALL_BET_RAISE_P_MIN;
  const f = decisionOpponentKnowledge(opponentId, foldStat, {
    prior: foldPrior,
    atMs,
  });
  const foldActive = !!f && f.tier !== 'prior';
  const foldToBet = foldActive ? f.p : foldPrior;
  return Object.freeze({
    active,
    smallRaiseRate: r.p,
    excessRaise: active ? excessRaise : 0,
    z,
    foldToBet,
    foldActive,
  });
}

function inOmahaHighSingleBoardPublicScope(gs: HorseGameStateV2): boolean {
  const vi = variantInfo(gs.gameVariant);
  if (!vi.isOmaha || vi.isFixedLimit || gs.bettingStructure === 'fixed_limit') return false;
  if (gs.variantRules ? gs.variantRules.splitLow8OrBetter : vi.isHiLo) return false;
  if (gs.bombPot === true || gs.allInOrFold === true || gs.wagersCapped === true) return false;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  )
    return false;
  if (omahaIsTournamentMode(gs)) return true;
  if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return false;
  return true;
}

function inOmahaHighSingleBoardScope(gs: HorseGameStateV2): boolean {
  if (!inOmahaHighSingleBoardPublicScope(gs)) return false;
  if (omahaIsTournamentMode(gs)) {
    return isW4cLifetimeHudActive() && decisionRecordInstalled();
  }
  return true;
}

function maxUnpairedOrBoardRank(board: readonly Card[]): number {
  let max = 0;
  for (const c of board) {
    const v = RANK_VALUES[c.rank] ?? 0;
    if (v > max) max = v;
  }
  return max;
}

function hasPocketOverpair(hole: readonly Card[], board: readonly Card[]): boolean {
  const topBoard = maxUnpairedOrBoardRank(board);
  if (!(topBoard > 0)) return false;
  const counts = new Map<number, number>();
  for (const c of hole) {
    const v = RANK_VALUES[c.rank] ?? 0;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  for (const [v, n] of counts) {
    if (n >= 2 && v > topBoard) return true;
  }
  return false;
}

function hasTopBoardPair(hole: readonly Card[], board: readonly Card[]): boolean {
  const topBoard = maxUnpairedOrBoardRank(board);
  if (!(topBoard > 0)) return false;
  return hole.some((c) => RANK_VALUES[c.rank] === topBoard);
}

/**
 * SIDE 1 postflop small-bet check/upsize filter in Omaha cash single-board
 * high-only when `toCall === 0`.
 *
 * When a live opponent has `active === true` (`z >= 1.75, p >= 0.22`) and the
 * chosen bet is small (`amount / pot <= 0.45`, not all-in):
 *  - Vulnerable thin/probe hands check instead of feeding small-bet raise bait.
 *  - Strong value / strong combo draws up-size to `0.68 * pot` (legally clamped).
 */
export function omahaSmallBetPostflopFilter(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  atMs: number,
  equity: number | null,
  legalize: (d: HorseDecision) => HorseDecision
): HorseDecision {
  if (decision.action !== 'bet' || !fin(decision.amount) || !(decision.amount > 0)) return decision;
  if (!inOmahaHighSingleBoardScope(gs)) return decision;
  const stage = String(gs.stage ?? '');
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return decision;
  const board = gs.communityCards ?? [];
  const hole = player.cards ?? [];
  const vi = variantInfo(gs.gameVariant);
  if (hole.length !== vi.holeCount || board.length < 3) return decision;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return decision;
  const pot = fin(gs.pot) ? gs.pot : 0;
  const stack = fin(player.stack) ? player.stack : 0;
  if (!(pot > 0.005) || !(stack > 0.005)) return decision;
  if (decision.amount >= stack - 0.005) return decision;
  if (decision.amount / pot > OMAHA_SMALL_BET_FRAC_MAX) return decision;

  const liveOpps = (gs.players ?? []).filter(
    (p) =>
      p.seat !== player.seat &&
      !p.is_folded &&
      !p.is_sitting_out &&
      !p.is_all_in &&
      fin(p.stack) &&
      p.stack > 0
  );
  if (liveOpps.length === 0) return decision;
  const mode: 'cash' | 'tournament' = omahaIsTournamentMode(gs) ? 'tournament' : 'cash';
  const exploiter = liveOpps.some((opp) => {
    const read = omahaSmallBetRaiserRead(opp.user_id, atMs, { mode });
    return read.active && read.smallRaiseRate >= OMAHA_SMALL_BET_RAISE_FILTER_P_MIN;
  });
  if (!exploiter) return decision;

  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  const drawsLive = stage === 'flop' || stage === 'turn';
  const draw = drawsLive ? omahaDrawQuality(hole, board, false) : null;
  const overpair = hasPocketOverpair(hole, board);
  const hasNutDraw = !!draw && (draw.nutFlushDraw || draw.nutStraightOuts >= 6);
  const hasFlushOrStraightRedraw =
    !!draw && (draw.nutFlushDraw || draw.dominatedFlushDraw || draw.straightOuts >= 4);

  if ((cat <= 2 || (cat === 3 && made.cls === 'board2p' && !overpair)) && !hasNutDraw) {
    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return checked;
  }

  const strongValueOrCombo =
    cat >= 4 ||
    made.cls === 'top2p' ||
    ((overpair || cat === 3) && hasFlushOrStraightRedraw && (equity === null || equity >= 0.54));
  if (!strongValueOrCombo) return decision;

  const bb = fin(gs.bigBlind) && gs.bigBlind > 0 ? gs.bigBlind : 1;
  const step = bb >= 1 ? 1 : 0.01;
  const minR = fin(gs.minRaiseTo) && gs.minRaiseTo > 0 ? gs.minRaiseTo : bb;
  const oppMax = Math.max(minR, ...liveOpps.map((o) => o.stack));
  const rawMax =
    fin(gs.maxRaiseTo) && gs.maxRaiseTo > 0 ? gs.maxRaiseTo : vi.isPotLimit ? pot : stack;
  const maxR = Math.min(rawMax, stack, Math.max(minR, oppMax));
  const rawTarget = round2(pot * OMAHA_SMALL_BET_UPSIZE_FRAC);
  const snapped = Math.round(rawTarget / step) * step;
  const clamped = round2(clamp(snapped, Math.min(minR, maxR), maxR));
  if (!(clamped > decision.amount + 0.005)) return decision;
  const candidate: HorseDecision =
    clamped >= stack - 0.005
      ? { ...decision, action: 'all_in', amount: undefined }
      : { ...decision, action: 'bet', amount: clamped };
  const legal = legalize(candidate);
  if (
    legal.action === 'all_in' ||
    (legal.action === 'bet' && fin(legal.amount) && legal.amount > decision.amount + 0.005)
  ) {
    const out: HorseDecision = { ...decision, action: legal.action };
    if (fin(legal.amount)) out.amount = legal.amount;
    else delete out.amount;
    return out;
  }
  return decision;
}

/**
 * Request-pure main-thread receipt admission for `omahaSmallBetPostflopFilter`'s
 * `bet -> check` conversion inside `wager_rules` (`wager_rules.omaha_own_bet_rules`).
 * Re-checks the exact public single-board high-only Omaha cash/tournament spot,
 * small-bet size ceiling (`<= 0.45 * pot`, non-all-in), live opponent presence,
 * and vulnerable hand/draw class without reading worker-only HUD frames.
 */
export function omahaSmallBetFilterAdmitsCheck(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  beforeBetAmount: number | null | undefined
): boolean {
  if (!fin(beforeBetAmount) || !(beforeBetAmount > 0)) return false;
  if (!inOmahaHighSingleBoardPublicScope(gs)) return false;
  const stage = String(gs.stage ?? '');
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return false;
  const board = gs.communityCards ?? [];
  const hole = player.cards ?? [];
  const vi = variantInfo(gs.gameVariant);
  if (hole.length !== vi.holeCount || board.length < 3) return false;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return false;
  const pot = fin(gs.pot) ? gs.pot : 0;
  const stack = fin(player.stack) ? player.stack : 0;
  if (!(pot > 0.005) || !(stack > 0.005)) return false;
  if (beforeBetAmount >= stack - 0.005) return false;
  if (beforeBetAmount / pot > OMAHA_SMALL_BET_FRAC_MAX) return false;
  const liveOpps = (gs.players ?? []).filter(
    (p) =>
      p.seat !== player.seat &&
      !p.is_folded &&
      !p.is_sitting_out &&
      !p.is_all_in &&
      fin(p.stack) &&
      p.stack > 0
  );
  if (liveOpps.length === 0) return false;
  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  const drawsLive = stage === 'flop' || stage === 'turn';
  const draw = drawsLive ? omahaDrawQuality(hole, board, false) : null;
  const overpair = hasPocketOverpair(hole, board);
  const hasNutDraw = !!draw && (draw.nutFlushDraw || draw.nutStraightOuts >= 6);
  return (cat <= 2 || (cat === 3 && made.cls === 'board2p' && !overpair)) && !hasNutDraw;
}

export interface OmahaRaisedSmallBetContext {
  readonly heroFirstBetOnStreet: number;
  readonly potBeforeHeroBet: number;
  readonly heroBetFrac: number;
  readonly raiserId: string;
}

/**
 * Reconstruct whether Hero made the first wager on this street at
 * `<= 0.48 * potBeforeHeroBet` and now faces a raise from `raiserId`.
 */
export function omahaRaisedSmallBetContextOf(
  player: SeatPlayer,
  gs: HorseGameStateV2
): OmahaRaisedSmallBetContext | null {
  if (!inOmahaHighSingleBoardScope(gs)) return null;
  const stage = String(gs.stage ?? '');
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return null;
  const vi = variantInfo(gs.gameVariant);
  if ((player.cards ?? []).length !== vi.holeCount) return null;
  const potNow = fin(gs.pot) ? gs.pot : 0;
  if (!(potNow > 0.005)) return null;
  const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
  if (history.length === 0) return null;

  const seatOf = (a: (typeof history)[number]): number | null => {
    if (fin(a.seat)) return a.seat;
    if (typeof a.userId === 'string') {
      const found = (gs.players ?? []).find((p) => p.user_id === a.userId);
      if (found) return found.seat;
    }
    return null;
  };
  const userIdOf = (a: (typeof history)[number], seat: number): string | null => {
    if (typeof a.userId === 'string' && a.userId.length > 0) return a.userId;
    const found = (gs.players ?? []).find((p) => p.seat === seat);
    return typeof found?.user_id === 'string' && found.user_id.length > 0 ? found.user_id : null;
  };

  const committed = new Map<number, number>();
  let streetChips = 0;
  let maxTotal = 0;
  let firstBet: { seat: number; amount: number; chipsBefore: number } | null = null;
  let lastRaiserId: string | null = null;

  for (const a of history) {
    if (String(a.stage) !== stage) continue;
    const seat = seatOf(a);
    if (seat === null) continue;
    const prev = committed.get(seat) ?? 0;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    let add = 0;
    if (a.action === 'call') add = amt;
    else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in')
      add = Math.max(0, amt - prev);
    else continue;
    const now = prev + add;
    if (
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
      now > maxTotal + 0.005
    ) {
      if (firstBet === null) {
        firstBet = { seat, amount: add, chipsBefore: streetChips };
      } else if (firstBet.seat === player.seat && seat !== player.seat) {
        lastRaiserId = userIdOf(a, seat);
      }
      maxTotal = now;
    }
    committed.set(seat, now);
    streetChips += add;
  }

  if (!firstBet || firstBet.seat !== player.seat || !lastRaiserId) return null;
  const potStart = potNow - streetChips;
  const potBeforeHeroBet = potStart + firstBet.chipsBefore;
  if (!(potStart >= -0.005) || !(potBeforeHeroBet > 0.005)) return null;
  const heroBetFrac = firstBet.amount / potBeforeHeroBet;
  if (!(heroBetFrac > 0) || heroBetFrac > OMAHA_RAISED_SMALL_BET_FRAC_MAX) return null;
  return {
    heroFirstBetOnStreet: firstBet.amount,
    potBeforeHeroBet,
    heroBetFrac,
    raiserId: lastRaiserId,
  };
}

/**
 * Qualification for Side 2 defence credit when facing a raise of Hero's small bet:
 *  - `cat >= 4` (trips/set+),
 *  - `cat === 3` two-pair with top-pair component / overpair / flush or straight draw,
 *  - `cat >= 2` overpair/top-pair with flush draw or straight draw.
 */
export function omahaSmallBetCounterQualifiesDefence(
  hole: readonly Card[],
  board: readonly Card[],
  cat: number,
  made40: OmahaMadeInfo | null,
  drawInfo: OmahaDrawInfo | null
): boolean {
  if (cat >= 4) return true;
  const overpair = hasPocketOverpair(hole, board);
  const topPair = hasTopBoardPair(hole, board);
  const hasDraw =
    !!drawInfo &&
    (drawInfo.nutFlushDraw || drawInfo.dominatedFlushDraw || drawInfo.straightOuts >= 4);
  if (cat === 3) {
    return made40?.cls === 'top2p' || overpair || topPair || hasDraw;
  }
  if (cat >= 2) {
    return (overpair || topPair) && hasDraw;
  }
  return false;
}

/**
 * Non-value share for `omahaFacingBetEv` when facing a raise of Hero's small
 * bet from an active small-bet raiser. Returns null when inactive.
 */
export function omahaSmallBetRaiseReplyPricedShare(
  priorBluff: number,
  counter: OmahaSmallBetRaiserRead
): number | null {
  if (!counter.active || !(counter.excessRaise > 0)) return null;
  const base = clamp(priorBluff, 0.01, 0.95);
  const effectiveRate = OMAHA_SMALL_BET_RAISE_PRIOR + counter.excessRaise;
  const q = 1 - ((1 - base) * OMAHA_SMALL_BET_RAISE_PRIOR) / effectiveRate;
  return clamp(q, base, 0.85);
}
