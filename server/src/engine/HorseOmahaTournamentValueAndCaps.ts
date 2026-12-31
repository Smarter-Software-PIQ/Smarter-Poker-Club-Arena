/**
 * W9D: PLO4 / PLO5 / PLO6 Tournament Underboat Discipline, Own-Bet Guards,
 * SPR-Conditioned V40 Caps, Low-SPR Value Commit, River Bluff Veto & River Value Restoration.
 *
 * Pure, 100% deterministic, zero-coin-flip (zero global PRNG draws, zero wall-clock reads),
 * player-label-blind tournament postflop module covering PLO4 (4-card), PLO5 (5-card), and PLO6
 * (6-card) across all tournament formats (MTT, SNG, Spin, HU SNG, PKO, Mystery Bounty, Satellite).
 *
 * Gated on `isW4cOptionActive(opts)` (`omahaOpponentLifetimeHud === true`) and tournament mode
 * so `opts = {}` flag-off and cash games have zero differences.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaBoatDominated,
  omahaBoatPosition,
  omahaBoatsAbove,
  omahaNutStatus,
  variantInfo,
  type OmahaDrawInfo,
  type OmahaMadeInfo,
  omahaMadeClass,
  omahaDrawQuality,
} from './HorseEval.js';
import { omahaNutClassNow } from './HorseOmahaMadeHandDefense.js';
import { ploPairedBoardRiverMustCheck } from './HorsePloPairedBoardFold.js';
import { RIVER_BLUFF_AIR_EQUITY, riverNutBlocker } from './HorseRiverBluffRange.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';
import { computeTournamentPostflopEffectiveBubbleFactor } from './HorseTournamentPostflopDiscipline.js';
import { pairwiseBubbleFactor } from './IcmModel.js';
import { omahaFlushBlocker } from './OmahaFlushBlocker.js';
import { RANK_VALUES } from './PokerEngine.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

export const W9D_PLO_TOURNAMENT_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5', 'plo6']);

export const W9D_MAX_RIVER_VALUE_EFF_BF = 1.95;
export const W9D_RIVER_VALUE_MIN_EQ_OOP = 0.76;
export const W9D_RIVER_VALUE_MIN_EQ_IP = 0.72;
export const W9D_OWN_BET_STRONG_PRESERVE_MIN_EQ = 0.78;
export const W9D_V40_SHALLOW_SPR_MAX = 2.4;
export const W9D_V40_SHALLOW_SPR_FLOOR = 0.65;
export const W9D_V40_SHALLOW_SPR_SPAN = 1.75;
export const W9D_RIVER_BLUFF_MIN_FOLD_TO_BET = 0.38;
export const W9D_RIVER_BLUFF_STATION_VPIP = 0.52;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

export function isTournamentGameState(gs: HorseGameStateV2): boolean {
  return gs.gameMode === 'tournament' || Boolean(gs.tournament);
}

/**
 * True when the decision is in single-board high-only PLO4, PLO5, or PLO6 tournament play
 * (MTT, SNG, Spin, HU SNG, PKO, Mystery Bounty, or Satellite) with live W4C switch active.
 */
export function isPlo456TournamentScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  if (!isW4cOptionActive(opts)) return false;
  if (!isTournamentGameState(gs)) return false;
  const v = String(gs.gameVariant ?? '').toLowerCase();
  if (!W9D_PLO_TOURNAMENT_VARIANTS.has(v)) return false;
  const vi = variantInfo(v);
  if (!vi.isOmaha || vi.isHiLo || vi.isFixedLimit) return false;
  if (vi.holeCount !== 4 && vi.holeCount !== 5 && vi.holeCount !== 6) return false;
  if (gs.bettingStructure === 'fixed_limit') return false;
  if (gs.variantRules?.splitLow8OrBetter === true) return false;
  if (gs.allInOrFold === true || gs.bombPot === true) return false;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  ) {
    return false;
  }
  return Array.isArray(player.cards) && player.cards.length === vi.holeCount;
}

export interface OmahaBoardTextureFacts {
  readonly pairedBoard: boolean;
  readonly tripsBoard: boolean;
  readonly maxBoardSuit: number;
  readonly fourStraightBoard: boolean;
  readonly threeStraightWindow: boolean;
}

export function analyzeOmahaBoardTexture(board: readonly Card[]): OmahaBoardTextureFacts {
  const rankCounts = new Map<string, number>();
  const suitCounts = new Map<string, number>();
  const rankSet = new Set<number>();
  for (const c of board) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > 0) {
      rankSet.add(rv);
      if (rv === 14) rankSet.add(1);
    }
  }
  let pairedBoard = false;
  let tripsBoard = false;
  for (const n of rankCounts.values()) {
    if (n >= 2) pairedBoard = true;
    if (n >= 3) tripsBoard = true;
  }
  let maxBoardSuit = 0;
  for (const n of suitCounts.values()) {
    if (n > maxBoardSuit) maxBoardSuit = n;
  }
  let maxInWindow = 0;
  for (let lo = 1; lo <= 10; lo++) {
    let cnt = 0;
    for (let r = lo; r < lo + 5; r++) {
      if (rankSet.has(r)) cnt++;
    }
    if (cnt > maxInWindow) maxInWindow = cnt;
  }
  return {
    pairedBoard,
    tripsBoard,
    maxBoardSuit,
    fourStraightBoard: maxInWindow >= 4,
    threeStraightWindow: maxInWindow >= 3,
  };
}

/**
 * Pure deterministic [0, 1) hash over Hero's canonical sorted hole cards and street board cards.
 * Never reads player IDs, display labels, seat numbers, timestamps, or PRNG streams.
 */
export function deterministicCardHash01(
  hole: readonly Card[],
  board: readonly Card[],
  salt: number
): number {
  const holeTokens = hole.map((c) => `${c.rank}${c.suit[0] ?? ''}`).sort();
  const boardTokens = board.map((c) => `${c.rank}${c.suit[0] ?? ''}`);
  const key = `${holeTokens.join(',')}|${boardTokens.join(',')}`;
  let h = (0x811c9dc5 ^ (salt >>> 0)) >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 8) / 16777216;
}

function hasPocketOverpairToBoard(hole: readonly Card[], board: readonly Card[]): boolean {
  if (board.length === 0) return false;
  let topBoard = 0;
  for (const c of board) {
    const rv = RANK_VALUES[c.rank as keyof typeof RANK_VALUES] ?? 0;
    if (rv > topBoard) topBoard = rv;
  }
  const counts = new Map<string, number>();
  for (const c of hole) {
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
  }
  for (const [r, cnt] of counts) {
    const rv = RANK_VALUES[r as keyof typeof RANK_VALUES] ?? 0;
    if (cnt >= 2 && rv > topBoard) return true;
  }
  return false;
}

function hasBackdoorNutSuitOnFlop(hole: readonly Card[], board: readonly Card[]): boolean {
  if (board.length !== 3) return false;
  const boardSuits = new Set(board.map((c) => c.suit));
  for (const suit of boardSuits) {
    const suitedHole = hole.filter((c) => c.suit === suit);
    if (suitedHole.length < 2) continue;
    const aceOnBoard = board.some((c) => c.suit === suit && c.rank === 'A');
    const kingOnBoard = board.some((c) => c.suit === suit && c.rank === 'K');
    const heroHasAce = suitedHole.some((c) => c.rank === 'A');
    const heroHasKing = suitedHole.some((c) => c.rank === 'K');
    const heroHasQueen = suitedHole.some((c) => c.rank === 'Q');
    if (heroHasAce) return true;
    if (aceOnBoard && heroHasKing) return true;
    if (aceOnBoard && kingOnBoard && heroHasQueen) return true;
  }
  return false;
}

/**
 * Computes Hero's effective tournament postflop bubble factor (`effBF >= 1`), including
 * Satellite equal-seat Malmuth-Harville bubble pressure when `gs.tournament?.satellite === true`.
 */
export function computeOmahaTournamentPostflopEffBf(
  gs: HorseGameStateV2,
  player: SeatPlayer,
  riskChips: number
): number {
  const t = gs.tournament;
  const heroTotal =
    Math.max(0, fin(player.stack) ? player.stack : 0) +
    Math.max(0, fin(player.bet) ? player.bet : 0);
  let maxOppTotal = 0;
  for (const p of gs.players ?? []) {
    if (!p || p.seat === player.seat || p.is_folded || (p.is_sitting_out && !p.is_all_in)) continue;
    const tot = Math.max(0, (fin(p.stack) ? p.stack : 0) + (fin(p.bet) ? p.bet : 0));
    if (tot > maxOppTotal) maxOppTotal = tot;
  }
  if (!(heroTotal > 0) || !(maxOppTotal > 0) || !(riskChips > 0)) return 1;

  if (t?.satellite === true) {
    const seatsRaw = fin(t.satelliteSeats)
      ? Math.floor(t.satelliteSeats)
      : fin(t.spotsPaid)
        ? Math.floor(t.spotsPaid)
        : 0;
    const playersLeft = fin(t.playersLeft) ? Math.floor(t.playersLeft) : 0;
    if (seatsRaw >= 1 && playersLeft > seatsRaw) {
      const tableStacks = (gs.players ?? [])
        .filter((p) => p && (!p.is_sitting_out || p.is_all_in))
        .map((p) => ({
          userId: p.user_id,
          chips: Math.max(0, (fin(p.stack) ? p.stack : 0) + (fin(p.bet) ? p.bet : 0)),
        }))
        .filter((x) => x.chips > 0);
      const rawField = Array.isArray(t.stacks)
        ? t.stacks.filter((s): s is number => fin(s) && s > 0)
        : [];
      const stacks =
        rawField.length >= 3 && rawField.length <= 10
          ? rawField.slice()
          : tableStacks.map((x) => x.chips);
      if (stacks.length >= 2 && stacks.length > seatsRaw) {
        let heroIdx =
          rawField.length >= 3 && rawField.length <= 10
            ? stacks.findIndex((s) => Math.abs(s - heroTotal) <= 1)
            : tableStacks.findIndex((x) => x.userId === player.user_id);
        if (heroIdx < 0) heroIdx = 0;
        stacks[heroIdx] = heroTotal;
        let oppIdx = -1;
        let bestDiff = Infinity;
        for (let i = 0; i < stacks.length; i++) {
          if (i === heroIdx) continue;
          const d = Math.abs(stacks[i]! - maxOppTotal);
          if (d < bestDiff) {
            bestDiff = d;
            oppIdx = i;
          }
        }
        if (oppIdx >= 0) {
          const hasShorter = stacks.some((s, idx) => idx !== heroIdx && s < heroTotal * 0.85);
          if (hasShorter) {
            const equalPayouts = Array.from({ length: seatsRaw }, () => 100 / seatsRaw);
            const bf = pairwiseBubbleFactor(
              stacks,
              equalPayouts,
              heroIdx,
              oppIdx,
              Math.min(heroTotal, maxOppTotal, Math.max(1, riskChips))
            );
            return fin(bf) && bf >= 1 ? bf : 1;
          }
        }
      }
    }
    return 1;
  }

  return computeTournamentPostflopEffectiveBubbleFactor({
    gs,
    heroUserId: player.user_id,
    heroCurrentTotalChips: heroTotal,
    opponentCurrentTotalChips: maxOppTotal,
    riskChips,
  }).effBF;
}

/**
 * Upgrade 2A: Prevents `omahaOwnBetRulesCore` (`omahaCardImpactRule` / `omahaStreetPlan*`)
 * from converting an incoming `check` (`o.thin_danger_check`, `o.default_check`, `o.thin_check`)
 * into a pot-bloating `bet` on turn or river when Hero holds only `One Pair` / bare overpair
 * (`board2p`, closing PLO5 Spot #8) or `Two Pair` / bare `Trips` on a 3-flush or 4-straight board
 * (closing PLO4 Spot #5 and Spot #2).
 */
export function shouldBlockOmahaTournamentOwnBetCheckToBet(
  incomingDecision: HorseDecision,
  candidateDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  if (incomingDecision.action !== 'check') return false;
  if (candidateDecision.action !== 'bet' && candidateDecision.action !== 'all_in') return false;
  if (!isPlo456TournamentScope(player, gs, opts)) return false;
  const stage = String(gs.stage ?? '');
  if (stage !== 'turn' && stage !== 'river') return false;
  const board = gs.communityCards ?? [];
  if (board.length !== (stage === 'turn' ? 4 : 5)) return false;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return false;

  const hole = player.cards ?? [];
  const made = omahaMadeClass(hole, board);
  const cat = made.category;
  const tex = analyzeOmahaBoardTexture(board);
  const draw = stage === 'turn' ? omahaDrawQuality(hole, board, false) : null;
  const hasTurnNutComboDraw =
    stage === 'turn' && !!draw && draw.nutFlushDraw && draw.straightOuts >= 4;

  // Bare One Pair or Pocket Pair on Paired Board (`board2p`, e.g. AAxxx on 7h 3d 7d 6c [8c] in PLO5 Spot #8):
  // Never value-own a checked 1-pair / board-2-pair on river, or on turn when paired/3-flush/4-straight or lacking a nut combo draw.
  if (cat === 2 || (cat === 3 && made.cls === 'board2p')) {
    if (stage === 'river') return true;
    if (tex.pairedBoard || tex.maxBoardSuit >= 3 || tex.fourStraightBoard || !hasTurnNutComboDraw) {
      return true;
    }
  }

  // Two Pair or bare Trips/Set on a 3-flush or 4-straight board (closing PLO4 Spot #5 & Spot #2):
  if (cat === 3 || cat === 4) {
    if (tex.maxBoardSuit >= 3 || tex.fourStraightBoard) {
      if (stage === 'river') return true;
      const setWithNutFlushDraw = made.cls === 'set' && draw?.nutFlushDraw === true;
      if (!setWithNutFlushDraw) return true;
    }
    if (made.cls === 'weaktrips' && (stage === 'river' || draw?.nutFlushDraw !== true)) {
      return true;
    }
  }

  return false;
}

/**
 * Upgrade 2B: Prevents `omahaOwnBetRulesCore` (`omahaCardImpactRule` / `omahaSmallBetPostflopFilter`)
 * from cancelling an incoming turn/river value bet (`bet -> check`) on `nutClassNow`, undominated
 * `Straight+` (`cat >= 5`, closing PLO5 Spot #12A `85%`-equity Straight `o.monster_bet` on
 * `6d 9c 4h Tc Kd`), or memoized equity `>= 0.78`.
 */
export function shouldPreserveOmahaTournamentStrongOwnWager(
  ruledDecision: HorseDecision,
  candidateDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null,
  memoEquity?: number | null,
  ownerWagerChecked = false
): boolean {
  const ruledIsWager = ruledDecision.action === 'bet' || ruledDecision.action === 'all_in';
  const candIsWager = candidateDecision.action === 'bet' || candidateDecision.action === 'all_in';
  if (!ruledIsWager || candIsWager) return false;
  if (ownerWagerChecked) return false;
  if (!isPlo456TournamentScope(player, gs, opts)) return false;
  const stage = String(gs.stage ?? '');
  if (stage !== 'turn' && stage !== 'river') return false;
  const board = gs.communityCards ?? [];
  if (board.length !== (stage === 'turn' ? 4 : 5)) return false;
  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return false;

  if (
    stage === 'river' &&
    ploPairedBoardRiverMustCheck({
      gameVariant: gs.gameVariant,
      hiLo: false,
      multiBoard: false,
      board,
      hero: player,
      toCall,
      actionHistory: gs.actionHistory,
    })
  ) {
    return false;
  }

  if (omahaNutClassNow(player, gs)) return true;

  const hole = player.cards ?? [];
  const nuts = omahaNutStatus(hole, board);
  const cat = nuts.category;
  const tex = analyzeOmahaBoardTexture(board);

  if (cat >= 8) return true;
  if (cat === 7) {
    const boatsAbove = omahaBoatsAbove(hole, board);
    if (!omahaBoatDominated(boatsAbove) || (!tex.tripsBoard && boatsAbove.boats <= 1)) {
      return true;
    }
  }
  if (cat === 6 && !tex.pairedBoard && nuts.higherFlushRanks <= 1) {
    return true;
  }
  if (cat === 5 && !tex.pairedBoard && tex.maxBoardSuit < 3) {
    return true;
  }
  if (fin(memoEquity) && memoEquity >= W9D_OWN_BET_STRONG_PRESERVE_MIN_EQ) {
    return true;
  }
  return false;
}

/**
 * Prevents `omahaCardImpactRule` inside `omahaOwnBetRulesCore` from bloating an already-sized
 * strong non-nut (`!omahaNutClassNow`) river value bet (`50%-68%` pot on a 2nd-nut flush or
 * 2nd boat) up to `100%` pot in PLO4, PLO5, and PLO6 tournaments.
 */
export function shouldHoldOmahaTournamentNonNutRiverValueSize(
  ruledDecision: HorseDecision,
  candidateDecision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null
): boolean {
  if (ruledDecision.action !== 'bet' || !fin(ruledDecision.amount)) return false;
  const candAmt =
    candidateDecision.action === 'all_in'
      ? fin(player.stack)
        ? player.stack
        : Infinity
      : candidateDecision.action === 'bet' && fin(candidateDecision.amount)
        ? candidateDecision.amount
        : 0;
  if (!(candAmt > ruledDecision.amount + 0.005)) return false;
  if (!isPlo456TournamentScope(player, gs, opts)) return false;
  if (String(gs.stage ?? '') !== 'river') return false;
  const pot = fin(gs.pot) ? gs.pot : 0;
  if (!(pot > 0)) return false;
  if (omahaNutClassNow(player, gs)) return false;
  return ruledDecision.amount >= pot * 0.45 && candAmt > pot * 0.7;
}

/**
 * Reconstructs the street-start effective SPR (`effStackAtStreetStart / potAtStreetStart`)
 * and live opponent count so shallow 3-bet tournament pots (`SPR 0.7-2.4`) are distinguished
 * accurately from deep single-raised pots that merely grew large via current-street raise wars.
 */
export function computeOmahaTournamentStreetStartSpr(
  player: SeatPlayer,
  gs: HorseGameStateV2
): { readonly streetStartSpr: number; readonly liveOppCount: number } {
  const stage = String(gs.stage ?? '');
  const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
  const committedBySeat = new Map<number, number>();

  for (const a of history) {
    if (String(a.stage) !== stage) continue;
    let seat: number | null = fin(a.seat) ? a.seat : null;
    if (seat === null && typeof a.userId === 'string') {
      const found = (gs.players ?? []).find((p) => p.user_id === a.userId);
      if (found) seat = found.seat;
    }
    if (seat === null) continue;
    const prev = committedBySeat.get(seat) ?? 0;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    let next = prev;
    if (a.action === 'call') next = prev + amt;
    else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      next = Math.max(prev, amt);
    }
    committedBySeat.set(seat, next);
  }

  let streetCommittedTotal = 0;
  let heroStartStack = 0;
  let maxOppStartStack = 0;
  let liveOppCount = 0;

  for (const p of gs.players ?? []) {
    if (!p) continue;
    const pBet = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const pStack = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const pStreet = Math.max(pBet, committedBySeat.get(p.seat) ?? 0);
    streetCommittedTotal += pStreet;
    if (p.seat === player.seat) {
      heroStartStack = pStack + pStreet;
    } else if (!p.is_folded && (!p.is_sitting_out || p.is_all_in || pStreet > 0)) {
      liveOppCount++;
      const oppStart = pStack + pStreet;
      if (oppStart > maxOppStartStack) maxOppStartStack = oppStart;
    }
  }

  const potNow = fin(gs.pot) ? Math.max(0, gs.pot) : 0;
  const potAtStreetStart =
    potNow > streetCommittedTotal + 0.005 ? potNow - streetCommittedTotal : potNow;
  const effStartStack = Math.min(heroStartStack, maxOppStartStack);
  const streetStartSpr =
    potAtStreetStart > 0.005 && effStartStack >= 0 ? effStartStack / potAtStreetStart : Infinity;

  return { streetStartSpr, liveOppCount };
}

/**
 * Upgrade 3: Smoothly relaxes deep-cash `V40` weak-made-hand equity caps in heads-up
 * shallow-SPR (`streetStartSpr <= 2.4`) PLO4, PLO5, and PLO6 tournament pots via
 * `sprWeight = clamp((spr - 0.65) / 1.75, 0, 1)`, while bounding 5/6-card bare
 * non-nut-backup pairs on wet boards so multi-card nut density is respected.
 */
export function computeOmahaTournamentSprScaledV40Cap(input: {
  readonly baseCap40: number;
  readonly rawEquity: number;
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null;
  readonly made40: OmahaMadeInfo;
  readonly drawInfo: OmahaDrawInfo | null;
}): number {
  const { baseCap40, rawEquity, player, gs, opts, made40, drawInfo } = input;
  if (!Number.isFinite(baseCap40)) return baseCap40;
  if (!isPlo456TournamentScope(player, gs, opts)) return baseCap40;

  const { streetStartSpr, liveOppCount } = computeOmahaTournamentStreetStartSpr(player, gs);
  if (liveOppCount !== 1 || !(streetStartSpr <= W9D_V40_SHALLOW_SPR_MAX)) {
    return baseCap40;
  }

  const sprWeight = clamp(
    (streetStartSpr - W9D_V40_SHALLOW_SPR_FLOOR) / W9D_V40_SHALLOW_SPR_SPAN,
    0,
    1
  );
  const targetEq = Math.max(baseCap40, clamp(rawEquity, 0, 1));
  let effectiveCap40 = targetEq * (1 - sprWeight) + baseCap40 * sprWeight;

  const hole = player.cards ?? [];
  const board = gs.communityCards ?? [];
  const holeCount = hole.length;
  const isRiver = String(gs.stage ?? '') === 'river' || board.length >= 5;

  // Bound 5/6-card bare non-nut-backup pairs so bare dangler AAxxx on wet boards
  // respects multi-card nut density while AAxx + nut-suit/gutshot or top2p + redraw prices on true equity.
  if (
    holeCount >= 5 &&
    (made40.cls === 'air' || made40.cls === 'pair' || made40.cls === 'board2p')
  ) {
    const tex = analyzeOmahaBoardTexture(board);
    const hasOverpair = hasPocketOverpairToBoard(hole, board);
    const hasBackup =
      !isRiver &&
      (drawInfo?.nutFlushDraw === true ||
        (drawInfo?.straightOuts ?? 0) >= 3 ||
        (drawInfo?.dominatedFlushDraw === true && hasOverpair && tex.maxBoardSuit <= 2) ||
        (board.length === 3 &&
          hasOverpair &&
          hasBackdoorNutSuitOnFlop(hole, board) &&
          !tex.pairedBoard &&
          tex.maxBoardSuit <= 2 &&
          !tex.fourStraightBoard));
    if (!hasBackup) {
      const wetOrRiver =
        isRiver ||
        tex.pairedBoard ||
        tex.maxBoardSuit >= 3 ||
        tex.fourStraightBoard ||
        (tex.maxBoardSuit >= 2 && tex.threeStraightWindow);
      if (wetOrRiver) {
        const multiCardBareCeiling = Math.max(baseCap40, holeCount >= 6 ? 0.37 : 0.4);
        effectiveCap40 = Math.min(effectiveCap40, multiCardBareCeiling);
      }
    }
  }

  return effectiveCap40;
}

/**
 * Upgrade 4A (Adjacent to `v58_low_spr_stack_off`): Heads-up low-SPR (`effBehind <= pot * 1.1`)
 * proactive flop/turn value commitment in PLO4, PLO5, and PLO6 tournaments so OOP callers
 * holding `set+`, `top2p` (unpaired), or `overpair + nut draw` with clear ICM-adjusted equity
 * edge commit chips instead of check-passing via `o.no_lead_check`.
 */
export function evaluateOmahaTournamentLowSprCommit(input: {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null;
  readonly street: string;
  readonly pot: number;
  readonly heroStack: number;
  readonly opponents: readonly SeatPlayer[];
  readonly equity: number;
  readonly cat: number;
  readonly nutClass15: boolean;
  readonly made40: OmahaMadeInfo | null;
  readonly drawInfo: OmahaDrawInfo | null;
  readonly satelliteLocked: boolean;
}): { readonly betFraction: number } | null {
  const {
    player,
    gs,
    opts,
    street,
    pot,
    heroStack,
    opponents,
    equity,
    cat,
    nutClass15,
    made40,
    drawInfo,
    satelliteLocked,
  } = input;
  if (satelliteLocked) return null;
  if (street !== 'flop' && street !== 'turn') return null;
  if (!isPlo456TournamentScope(player, gs, opts)) return null;
  if (!(pot > 0) || !(heroStack > 0) || opponents.length !== 1) return null;

  const opp = opponents[0]!;
  if (opp.is_all_in || opp.is_sitting_out) return null;
  const oppBehind =
    (fin(opp.stack) ? Math.max(0, opp.stack) : 0) + (fin(opp.bet) ? Math.max(0, opp.bet) : 0);
  if (!(oppBehind > 0)) return null;
  const effBehind = Math.min(heroStack, oppBehind);
  if (effBehind > pot * 1.1) return null;

  const board = gs.communityCards ?? [];
  const hole = player.cards ?? [];
  const tex = analyzeOmahaBoardTexture(board);
  const hasOverpair = hasPocketOverpairToBoard(hole, board);
  const hasNutDraw = drawInfo?.nutFlushDraw === true || (drawInfo?.nutStraightOuts ?? 0) >= 6;

  const handQualifies =
    nutClass15 ||
    (cat >= 5 && !tex.pairedBoard && tex.maxBoardSuit < 3) ||
    (cat === 4 && (made40?.cls === 'set' || !tex.pairedBoard)) ||
    (cat === 3 && made40?.cls === 'top2p' && !tex.pairedBoard && tex.maxBoardSuit < 3) ||
    (hasOverpair && !tex.pairedBoard && hasNutDraw);
  if (!handQualifies) return null;

  const effBF = computeOmahaTournamentPostflopEffBf(gs, player, effBehind);
  if (effBF >= W9D_MAX_RIVER_VALUE_EFF_BF) return null;
  const stackOffPotOdds = effBehind / (pot + 2 * effBehind);
  const icmRequiredEq = (stackOffPotOdds * effBF) / (1 + stackOffPotOdds * (effBF - 1));
  if (equity < Math.max(0.58, icmRequiredEq + 0.06)) return null;

  return { betFraction: 1 };
}

export interface OmahaTournamentRiverValueVerdict {
  readonly tier: 'nut' | 'strong';
  readonly potFraction: number;
}

/**
 * Upgrade 4B: Restores missed river value bets (`o.no_lead_check`, `o.default_check`, `o.thin_check`)
 * across PLO4, PLO5, and PLO6 tournaments when checked-to (`toCall === 0`) with an undominated
 * `Full House+` (`cat >= 7`, `!underboat`), `Nut/2nd-Nut Flush` (`cat === 6`, `!pairedBoard`),
 * or `Nut Straight` (`cat === 5`, `!pairedBoard`, `maxBoardSuit < 3`), `equity >= 0.76` (OOP) /
 * `>= 0.72` (IP), and `effBF < 1.95`.
 *
 * Uses Dan's `80%-95%` pot deterministic card-hashed nut value sizing for nut hands and
 * `50%-68%` pot for strong non-nut boats and 2nd-nut flushes. Strictly honors
 * `ploPairedBoardRiverMustCheck` so `responseValidation.ts` stays 100% aligned.
 */
export function evaluateOmahaTournamentRiverValueRestoration(input: {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null;
  readonly opponents: readonly SeatPlayer[];
  readonly pot: number;
  readonly heroStack: number;
  readonly equity: number;
  readonly inPosition: boolean;
  readonly satelliteLocked: boolean;
}): OmahaTournamentRiverValueVerdict | null {
  const { player, gs, opts, opponents, pot, heroStack, equity, inPosition, satelliteLocked } =
    input;
  if (satelliteLocked) return null;
  if (!isPlo456TournamentScope(player, gs, opts)) return null;
  if (String(gs.stage ?? '') !== 'river') return null;
  const board = gs.communityCards ?? [];
  if (board.length !== 5 || !(pot > 0) || !(heroStack > 0)) return null;

  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return null;

  const respondingOpps = opponents.filter(
    (o) => !o.is_all_in && !o.is_sitting_out && fin(o.stack) && o.stack > 0
  );
  if (respondingOpps.length === 0) return null;

  const minEq = inPosition ? W9D_RIVER_VALUE_MIN_EQ_IP : W9D_RIVER_VALUE_MIN_EQ_OOP;
  if (equity < minEq) return null;

  if (
    ploPairedBoardRiverMustCheck({
      gameVariant: gs.gameVariant,
      hiLo: false,
      multiBoard: false,
      board,
      hero: player,
      toCall: 0,
      actionHistory: gs.actionHistory,
    })
  ) {
    return null;
  }

  const hole = player.cards ?? [];
  const nuts = omahaNutStatus(hole, board);
  const cat = nuts.category;
  if (cat < 5) return null;

  const tex = analyzeOmahaBoardTexture(board);
  let tier: 'nut' | 'strong' | null = null;

  if (cat >= 8) {
    tier = 'nut';
  } else if (cat === 7) {
    const pos = omahaBoatPosition(hole, board);
    const boatsAbove = pos ? { boats: pos.boats, quads: pos.quads } : omahaBoatsAbove(hole, board);
    const isBottomUnderboat = pos !== null && pos.boats > 0 && pos.lowerBoats === 0;
    if (!omahaBoatDominated(boatsAbove)) {
      tier = 'nut';
    } else if (
      !tex.tripsBoard &&
      !isBottomUnderboat &&
      boatsAbove.boats === 1 &&
      boatsAbove.quads <= 1
    ) {
      tier = 'strong';
    }
  } else if (cat === 6) {
    if (!tex.pairedBoard) {
      if (nuts.higherFlushRanks === 0) tier = 'nut';
      else if (nuts.higherFlushRanks === 1) tier = 'strong';
    }
  } else if (cat === 5) {
    if (!tex.pairedBoard && tex.maxBoardSuit < 3 && nuts.straightIsNut) {
      tier = 'nut';
    }
  }

  if (tier === null) return null;

  const u = deterministicCardHash01(hole, board, 0x9d71e5);
  const potFraction =
    tier === 'nut'
      ? Math.round((0.8 + 0.15 * u) * 1000) / 1000
      : Math.round((0.5 + 0.18 * u) * 1000) / 1000;

  const maxOppBehind = Math.max(
    0,
    ...respondingOpps.map(
      (o) => (fin(o.stack) ? Math.max(0, o.stack) : 0) + (fin(o.bet) ? Math.max(0, o.bet) : 0)
    )
  );
  const riskChips = Math.min(heroStack, maxOppBehind, Math.max(1, pot * potFraction));
  const effBF = computeOmahaTournamentPostflopEffBf(gs, player, riskChips);
  if (effBF >= W9D_MAX_RIVER_VALUE_EFF_BF) return null;

  return { tier, potFraction };
}

export type OmahaTournamentRiverBluffVetoReason =
  | 'multiway'
  | 'no_nut_blocker'
  | 'station_low_fold'
  | 'station_high_vpip';

/**
 * Upgrade 4C (Closing PLO6 Spot #12B): Vetoes zero-equity `o.river_bluff_table_bet`
 * (and multiway river table bluffs) into `check` across PLO4, PLO5, and PLO6 tournaments
 * whenever `liveOpponents >= 2` (multiway), Hero holds no river nut blocker (`!blocksRiverNuts`),
 * or `decisionOpponentKnowledge` identifies the opponent as a calling station
 * (`omaha.tournament.foldToBet < 0.38` or `omaha.tournament.vpip >= 0.52` with `tier !== 'prior'`).
 */
export function evaluateOmahaTournamentRiverBluffVeto(input: {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly opts?: { readonly omahaOpponentLifetimeHud?: unknown } | null;
  readonly opponents: readonly SeatPlayer[];
  readonly equity: number;
  readonly atMs: number;
  readonly satelliteLocked: boolean;
}): OmahaTournamentRiverBluffVetoReason | null {
  const { player, gs, opts, opponents, equity, atMs, satelliteLocked } = input;
  if (satelliteLocked) return null;
  if (!isPlo456TournamentScope(player, gs, opts)) return null;
  if (String(gs.stage ?? '') !== 'river') return null;
  const board = gs.communityCards ?? [];
  if (board.length !== 5) return null;
  if (!(equity < RIVER_BLUFF_AIR_EQUITY)) return null;

  const heroBet = fin(player.bet) ? Math.max(0, player.bet) : 0;
  const toCall = fin(gs.toCall)
    ? Math.max(0, gs.toCall)
    : Math.max(0, (gs.currentBet || 0) - heroBet);
  if (toCall > 0.005) return null;

  const respondingOpps = opponents.filter(
    (o) => !o.is_all_in && !o.is_sitting_out && fin(o.stack) && o.stack > 0
  );
  if (respondingOpps.length === 0) return null;

  if (opponents.length >= 2) {
    return 'multiway';
  }

  const hole = player.cards ?? [];
  const vi = variantInfo(gs.gameVariant);
  const hasNutFlushBlocker = omahaFlushBlocker(hole, board, vi.holeCount).blocksNutFlush === true;
  const blocksRiverNuts = riverNutBlocker(hole, board, true, hasNutFlushBlocker, false);
  if (!blocksRiverNuts) {
    return 'no_nut_blocker';
  }

  const villainId = opponents[0]?.user_id ?? '';
  if (villainId.length > 0) {
    const foldRead = decisionOpponentKnowledge(villainId, 'omaha.tournament.foldToBet', {
      atMs,
    });
    if (foldRead && foldRead.tier !== 'prior' && foldRead.p < W9D_RIVER_BLUFF_MIN_FOLD_TO_BET) {
      return 'station_low_fold';
    }
    const vpipRead = decisionOpponentKnowledge(villainId, 'omaha.tournament.vpip', {
      atMs,
    });
    if (vpipRead && vpipRead.tier !== 'prior' && vpipRead.p >= W9D_RIVER_BLUFF_STATION_VPIP) {
      return 'station_high_vpip';
    }
  }

  return null;
}
