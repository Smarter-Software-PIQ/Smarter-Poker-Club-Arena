/**
 * CROSS-GAME 80%-95% DETERMINISTIC NUT-VALUE SIZING PARITY (Wave-4 W4E, 2026-12-30).
 *
 * Owner ruling (Dan, 2026-11-18 23:00 Chicago):
 *   "HORSES NEED TO VARY THERE BETS WITH THE NUTS, NOT FULL PUT EVERY TIME, BUT LIKE 80-95% POT,
 *    HE'S FOLDING TO FULL POT SIZE BETS CAUSE HE SAID WHEN THEY DO THAT, THEY 100% ALWAYS HAVE THE NUTS!"
 *
 * `HorseOmahaValueSizeBand.ts` (`omahaValueSizeIsUnreadable`) applied the 80%-95% pot nut-value band only
 * to PLO4 and PLO5 cash games. PLO6, No-Limit Hold'em (when sizing a 96%-100% pot nut value bet rather than
 * an overbet or geometric all-in), and deep Omaha/NLH Tournaments (`bet < 0.70 * effectiveStack`) continued
 * outputting flat 100% full-pot (`1.0x pot`) value bets on every nut wager.
 *
 * This module extends the deterministic `[0.80, 0.95]` pot-increment nut-value band across:
 *   1. PLO6 cash (pot-limit postflop nut-class bets and raises at 95%-100% of the pot increment),
 *   2. NLH cash (no-limit postflop nut-class and near-nut `cat >= 6` Full House / Nut Flush bets and raises at
 *      96%-100% of the pot increment; deliberate overbets > 100% pot and sub-96% value sizes are left untouched),
 *   3. PLO4 / PLO5 / PLO6 / NLH tournaments when non-all-in (`heroAdditional < 0.92 * effectiveStack`, including
 *      the `[0.70, 0.92)` effective-stack band previously flattened to `100.0%` pot).
 *
 * Pure and 100% deterministic: keyed strictly on Hero's own hole cards and the dealt community cards
 * (zero `Math.random()`, zero `fastRandom()`, zero `user_id`, zero clock). Preserves exact all-in jams,
 * pot-limit preflop raises, and every PLO4/PLO5 cash `HorseOmahaValueSizeBand` decision. Stamps
 * `valueSize: { kind: 'unreadable_band', action, amount }` so the commit door (`omahaValueSizeBandHolds`)
 * and `HorseRiverValueAudit` recognize the accepted band wager instead of snapping it back to 100% pot.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';
import { RANKS, SUITS } from './PokerEngine.js';
import { nlhNutStatus, scoreHoldem, variantInfo, type VariantInfo } from './HorseEval.js';
import { omahaCurrentNuts } from './HorseOmahaCurrentNuts.js';
import { omahaNutClassNow } from './HorseOmahaMadeHandDefense.js';
import {
  OMAHA_VALUE_SIZE_BAND_HIGH,
  OMAHA_VALUE_SIZE_BAND_LOW,
  OMAHA_VALUE_SIZE_FULL_POT_FROM,
  omahaValueSizeStamped,
} from './HorseOmahaValueSizeBand.js';
import { hasRiverNuts } from './HorseRiverNuts.js';

/** Minimum pot-increment fraction in No-Limit Hold'em treated as a flat full-pot nut value wager. */
export const NLH_NUT_VALUE_FULL_POT_FROM = 0.96;
/** Maximum pot-increment fraction treated as a flat full-pot wager (deliberate > 1.0x overbets stay untouched). */
export const NUT_VALUE_FULL_POT_CEILING = 1.0;
/** Tournament non-committing depth ceiling: vary nut bets strictly below 92% of effective stack (including [0.70, 0.92)). */
export const TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC = 0.92;

const BOARD_LEN: Readonly<Record<string, number>> = Object.freeze({ flop: 3, turn: 4, river: 5 });

const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const round2 = (n: number): number => Math.round(n * 100) / 100;
const cardKey = (c: Card): string => `${c.rank}:${c.suit}`;
const validCard = (c: Card): boolean =>
  Boolean(c) && RANKS.includes(c.rank) && SUITS.includes(c.suit);

const RANK_CODE: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const SUIT_CODE: Readonly<Record<string, number>> = Object.freeze({
  c: 0,
  clubs: 0,
  d: 1,
  diamonds: 1,
  h: 2,
  hearts: 2,
  s: 3,
  spades: 3,
});

function mix32(state: number, word: number): number {
  let k = Math.imul(word >>> 0, 0xcc9e2d51) >>> 0;
  k = ((k << 15) | (k >>> 17)) >>> 0;
  k = Math.imul(k, 0x1b873593) >>> 0;
  let h = (state ^ k) >>> 0;
  h = ((h << 13) | (h >>> 19)) >>> 0;
  return (Math.imul(h, 5) + 0xe6546b64) >>> 0;
}

function finalize32(state: number): number {
  let h = state >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Pure deterministic unit in [0, 1) keyed strictly on Hero's own hole cards and the dealt community cards.
 * Card-order invariant on `holeCards`; zero RNG, zero `user_id`, zero clock.
 */
export function nutSizeBandUnit(holeCards: readonly Card[], boardCards: readonly Card[]): number {
  const hole = (Array.isArray(holeCards) ? holeCards : [])
    .filter((c): c is Card => Boolean(c))
    .map((c) => {
      const r = RANK_CODE[c.rank] ?? 2;
      const s = SUIT_CODE[String(c.suit).toLowerCase()] ?? 0;
      return (r << 4) | s;
    })
    .sort((a, b) => b - a);
  const board = (Array.isArray(boardCards) ? boardCards : [])
    .filter((c): c is Card => Boolean(c))
    .map((c) => {
      const r = RANK_CODE[c.rank] ?? 2;
      const s = SUIT_CODE[String(c.suit).toLowerCase()] ?? 0;
      return (r << 4) | s;
    });
  let h = 0x7a1e5b2d;
  h = mix32(h, hole.length);
  for (const code of hole) h = mix32(h, code);
  h = mix32(h, board.length + 97);
  for (const code of board) h = mix32(h, code);
  return finalize32(h) / 4294967296;
}

function isTournamentGameState(gs: HorseGameStateV2): boolean {
  if (gs.gameMode === 'tournament') return true;
  if (gs.gameMode === 'cash') return false;
  return Boolean(gs.tournament);
}

function usesWholeChipGrid(gs: HorseGameStateV2): boolean {
  const raw = gs as unknown as { chipUnit?: number; asset?: string };
  if (raw.chipUnit === 1 || raw.asset === 'diamonds') return true;
  if (isTournamentGameState(gs)) return true;
  return fin(gs.bigBlind) && gs.bigBlind >= 1 && Number.isInteger(gs.bigBlind);
}

/**
 * Exact public-board Hold'em current nuts on flop or turn (enumerating all unseen 2-card opponent holdings,
 * requiring private hole-card improvement over the board alone). River uses `hasRiverNuts(hero, gs, true)`.
 */
export function hasHoldemCurrentNuts(hero: SeatPlayer, gs: HorseGameStateV2): boolean {
  if (gs.stage === 'river') return hasRiverNuts(hero, gs, true);
  const want = BOARD_LEN[gs.stage as string];
  const board = gs.communityCards ?? [];
  if (want === undefined || board.length !== want) return false;
  if (!Array.isArray(hero.cards) || hero.cards.length !== 2) return false;
  const dead = hero.knownDeadCards ?? [];
  const known = [...hero.cards, ...board, ...dead];
  if (known.some((c) => !validCard(c))) return false;
  const seen = new Set(known.map(cardKey));
  if (seen.size !== known.length) return false;

  const totalLen = 2 + board.length;
  const heroScore = scoreHoldem([...hero.cards, ...board], totalLen, false);
  if (board.length === 5 && heroScore <= scoreHoldem(board, 5, false)) return false;
  // On 3- or 4-card boards, ensure at least one hole card plays above the worst unseen rank combination.
  const unseen: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const c = { rank, suit } as Card;
      if (!seen.has(cardKey(c))) unseen.push(c);
    }
  }
  let beatsAtLeastOne = false;
  for (let i = 0; i < unseen.length; i++) {
    for (let j = i + 1; j < unseen.length; j++) {
      const oppScore = scoreHoldem([unseen[i]!, unseen[j]!, ...board], totalLen, false);
      if (oppScore > heroScore) return false;
      if (oppScore < heroScore) beatsAtLeastOne = true;
    }
  }
  return beatsAtLeastOne;
}

/**
 * Hold'em exact current nuts OR near-nut monster (`cat >= 6` Nut Flush, non-underfull Full House, or Quads+)
 * improving strictly over the public board alone, so `fullPotNearPotWager` never flattens near-nut Full Houses
 * (`AA` on `A-7-7-2-3`) or paired-board Nut Flushes (`As Ks` on `Qs Js 4s 4d 2c`) to `100.0%` pot every time.
 */
export function hasHoldemCurrentNutsOrNearNutMonster(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): boolean {
  if (hasHoldemCurrentNuts(hero, gs)) return true;
  const want = BOARD_LEN[gs.stage as string];
  const board = gs.communityCards ?? [];
  if (want === undefined || board.length !== want) return false;
  if (!Array.isArray(hero.cards) || hero.cards.length !== 2) return false;
  const dead = hero.knownDeadCards ?? [];
  const known = [...hero.cards, ...board, ...dead];
  if (known.some((c) => !validCard(c))) return false;
  const seen = new Set(known.map(cardKey));
  if (seen.size !== known.length) return false;

  const totalLen = 2 + board.length;
  const heroScore = scoreHoldem([...hero.cards, ...board], totalLen, false);
  if (board.length === 5 && heroScore <= scoreHoldem(board, 5, false)) return false;
  const cat = Math.floor(heroScore / 0x100000);
  if (cat < 6) return false;
  if (cat >= 8) return true;

  const boardRankCounts = new Map<number, number>();
  for (const c of board) {
    const rv = RANK_CODE[c.rank] ?? 0;
    if (rv > 0) boardRankCounts.set(rv, (boardRankCounts.get(rv) ?? 0) + 1);
  }
  let maxBoardRankCount = 0;
  let pairCount = 0;
  let maxUnpairedBoardRank = 0;
  for (const [rv, cnt] of boardRankCounts) {
    if (cnt > maxBoardRankCount) maxBoardRankCount = cnt;
    if (cnt >= 2) pairCount++;
    if (cnt === 1 && rv > maxUnpairedBoardRank) maxUnpairedBoardRank = rv;
  }

  const h0 = RANK_CODE[hero.cards[0]!.rank] ?? 0;
  const h1 = RANK_CODE[hero.cards[1]!.rank] ?? 0;
  if (board.length < 5 && (boardRankCounts.get(h0) ?? 0) >= 3 && h0 === h1) return false;

  const ns = nlhNutStatus([hero.cards[0]!, hero.cards[1]!], [...board], false);
  if (cat === 7) {
    if (ns.underfull) return false;
    // If trips sit completely on the board, require pocket pair >= highest unpaired board card.
    if (maxBoardRankCount >= 3 && !(h0 === h1 && h0 >= maxUnpairedBoardRank)) {
      return false;
    }
    return true;
  }
  // cat === 6: Nut Flush (`higherFlushRanks === 0`) on non-double-paired / non-trips board
  return ns.higherFlushRanks === 0 && pairCount < 2 && maxBoardRankCount < 3;
}

/** Exact cross-game postflop nut-class predicate for PLO4/PLO5/PLO6 and NLH (public board + Hero's own cards). */
export function hasCrossGamePostflopNutClass(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  isOmaha: boolean
): boolean {
  if (isOmaha) {
    return (
      omahaNutClassNow(hero, gs) ||
      hasRiverNuts(hero, gs, true) ||
      omahaCurrentNuts(hero.cards, gs.communityCards ?? [], hero.knownDeadCards ?? [])?.nuts ===
        true
    );
  }
  return hasHoldemCurrentNutsOrNearNutMonster(hero, gs);
}

/**
 * Effective remaining stack available to contest Hero's wager on the current street:
 * `min(hero.stack, maxLiveOpponentContestingCapacity)`.
 */
export function effectiveContestingStack(hero: SeatPlayer, gs: HorseGameStateV2): number {
  const heroStack = fin(hero.stack) ? Math.max(0, hero.stack) : 0;
  const heroBet = fin(hero.bet) ? Math.max(0, hero.bet) : 0;
  const players = Array.isArray(gs.players) ? gs.players : [];
  let maxOppCapacity = 0;
  let sawOpponent = false;
  for (const p of players) {
    if (!p || p.seat === hero.seat || p.is_folded || p.is_sitting_out) continue;
    sawOpponent = true;
    const oppStack = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const oppBet = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const capacityVsHero = Math.max(0, oppBet - heroBet + oppStack);
    if (capacityVsHero > maxOppCapacity) maxOppCapacity = capacityVsHero;
  }
  return sawOpponent ? Math.min(heroStack, maxOppCapacity) : heroStack;
}

export interface CrossGameNutSizeResult {
  readonly decision: HorseDecision;
  readonly changed: 'band' | null;
}

/**
 * Pure cell applying deterministic `[0.80, 0.95]` pot-increment nut-value sizing across:
 *   - PLO6 cash (`pot_limit`, `95%-100%` pot nut wagers),
 *   - NLH cash (`no_limit`, `96%-100%` pot nut wagers; overbets `> 100%` pot untouched),
 *   - PLO4 / PLO5 / PLO6 / NLH tournaments (`heroAdditional < 0.70 * effectiveStack`; jams untouched).
 * PLO4 and PLO5 cash are intentionally excluded so `HorseOmahaValueSizeBand` remains their sole owner.
 */
export function crossGameNutSizeBand(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2
): CrossGameNutSizeResult {
  const same: CrossGameNutSizeResult = { decision, changed: null };
  try {
    if (decision.action !== 'bet' && decision.action !== 'raise') return same;
    if (omahaValueSizeStamped(decision)) return same;
    const wantBoard = BOARD_LEN[gs.stage as string];
    if (wantBoard === undefined || (gs.communityCards ?? []).length !== wantBoard) return same;
    if (
      gs.stateSchemaVersion !== 1 ||
      gs.wagersCapped === true ||
      gs.bombPot === true ||
      (gs as { allInOrFold?: boolean }).allInOrFold === true ||
      !Array.isArray(gs.legalActions) ||
      !gs.legalActions.includes(decision.action) ||
      !fin(decision.amount) ||
      !fin(gs.pot) ||
      gs.pot <= 0 ||
      !fin(gs.currentBet) ||
      !fin(gs.toCall) ||
      gs.toCall < 0 ||
      !fin(gs.minRaiseTo) ||
      !fin(gs.maxRaiseTo) ||
      gs.maxRaiseTo < gs.minRaiseTo ||
      !fin(hero.stack) ||
      hero.stack <= 0 ||
      !fin(hero.bet)
    ) {
      return same;
    }
    if (decision.action === 'raise' ? gs.toCall <= 0.005 : gs.toCall > 0.005) return same;

    const variant = String(gs.gameVariant ?? '').toLowerCase();
    const vi = variantInfo(variant || 'nlh');
    if (vi.isFixedLimit || vi.isShortDeck) return same;
    if (gs.variantRules ? gs.variantRules.splitLow8OrBetter : vi.isHiLo) return same;
    if (
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0
    ) {
      return same;
    }

    const structure = gs.bettingStructure ?? (vi.isPotLimit ? 'pot_limit' : 'no_limit');
    if (structure !== 'pot_limit' && structure !== 'no_limit') return same;

    const isTournament = isTournamentGameState(gs);
    const isPlo45 = variant === 'plo4' || variant === 'plo5';
    const isPlo6 = variant === 'plo6';
    const isNlh = variant === 'nlh' && !vi.isOmaha;

    // PLO4/PLO5 cash is owned exclusively by HorseOmahaValueSizeBand (omahaValueSizeIsUnreadable).
    if (!isTournament && isPlo45) return same;
    if (!isPlo6 && !isNlh && !(isTournament && isPlo45)) return same;

    const expectedHole = vi.isOmaha ? vi.holeCount : 2;
    if (!Array.isArray(hero.cards) || hero.cards.length !== expectedHole) return same;

    const action = decision.action;
    const base = action === 'bet' ? 0 : gs.currentBet;
    const potIncrement = gs.pot + (action === 'raise' ? gs.toCall : 0);
    if (!(potIncrement > 0)) return same;

    const amount = decision.amount;
    const increment = amount - base;
    const lowShareGate =
      structure === 'no_limit' ? NLH_NUT_VALUE_FULL_POT_FROM : OMAHA_VALUE_SIZE_FULL_POT_FROM;
    // Must sit inside the flat full-pot band ([0.96, 1.00] NLH; [0.95, 1.00] PLO): never clip >1.0x overbets!
    if (
      increment < potIncrement * lowShareGate - 1e-6 ||
      increment > potIncrement * NUT_VALUE_FULL_POT_CEILING + 1e-6
    ) {
      return same;
    }

    const heroTotal = round2(hero.bet + hero.stack);
    // Never clip an all-in or whole-stack pot-limit ceiling wager.
    if (amount >= heroTotal - 0.005) return same;
    if (structure === 'pot_limit' && gs.maxRaiseTo >= heroTotal - 0.005) return same;

    const heroAdditional = amount - hero.bet;
    const effStack = effectiveContestingStack(hero, gs);
    if (!(effStack > 0)) return same;
    // Tournament commitment guard: preserve geometric / commit jams when 1.0x pot >= 70% of effective stack.
    if (
      isTournament &&
      heroAdditional >= TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC * effStack - 1e-6
    ) {
      return same;
    }

    if (!hasCrossGamePostflopNutClass(hero, gs, vi.isOmaha)) return same;

    const unit = nutSizeBandUnit(hero.cards, gs.communityCards ?? []);
    const share =
      OMAHA_VALUE_SIZE_BAND_LOW + unit * (OMAHA_VALUE_SIZE_BAND_HIGH - OMAHA_VALUE_SIZE_BAND_LOW);
    const wholeChip = usesWholeChipGrid(gs);
    const snap = (v: number): number => (wholeChip ? Math.round(v) : round2(v));
    const lowEdge = wholeChip
      ? Math.ceil(base + potIncrement * OMAHA_VALUE_SIZE_BAND_LOW - 1e-6)
      : round2(base + potIncrement * OMAHA_VALUE_SIZE_BAND_LOW);
    const highEdge = wholeChip
      ? Math.floor(base + potIncrement * OMAHA_VALUE_SIZE_BAND_HIGH + 1e-6)
      : round2(base + potIncrement * OMAHA_VALUE_SIZE_BAND_HIGH);
    if (lowEdge > highEdge) return same;

    let target = snap(base + share * potIncrement);
    const min = gs.minRaiseTo;
    const max = gs.maxRaiseTo;
    if (target < min) {
      if (min > highEdge + 1e-6) return same;
      target = wholeChip ? Math.ceil(min - 1e-6) : round2(min);
    }
    if (target < lowEdge) target = lowEdge;
    if (target > highEdge) target = highEdge;
    if (target < min - 1e-6 || target > max + 1e-6) return same;
    if (target >= heroTotal - 0.005) return same;
    if (!(target < amount - 0.005)) return same;

    return {
      decision: {
        ...decision,
        amount: target,
        valueSize: { kind: 'unreadable_band', action, amount: target },
      },
      changed: 'band',
    };
  } catch {
    return same;
  }
}

/**
 * Post-wager-rules step wrapper for `HorseLogic.ts` (`namedStep('cross_game_nut_size_parity', ...)`).
 * Active on every live production worker (`opts.omahaOpponentLifetimeHud === true`), while remaining
 * 100% byte-identical on historical `opts = {}` replay harnesses. Never folds, checks, calls, or turns
 * a non-wager into a wager.
 */
export function crossGameNutSizeParityRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  _vi: VariantInfo,
  opts: HorseDecideOpts
): HorseDecision {
  if (decision.action !== 'bet' && decision.action !== 'raise') return decision;
  if (opts.omahaOpponentLifetimeHud !== true) return decision;
  if (opts.v86PloOverhaul === false && opts.v87HoldemOverhaul === false) return decision;
  return crossGameNutSizeBand(decision, player, gs).decision;
}
