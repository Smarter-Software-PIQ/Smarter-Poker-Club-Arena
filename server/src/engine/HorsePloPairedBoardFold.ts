/**
 * PLO4 / PLO5 / PLO6 PAIRED-BOARD FOLD (Dan 2026-10-25, BINDING).
 *
 * Dan, verbatim, on a PLO5 1/2 Madness hand where a horse held Q-Q-T-7-6 on
 * 6h 7c Jd, the Jack paired the board on the turn, a human shoved and the
 * horse called off 190 chips with two pair:
 *   "HE CALLED THE ALL IN ON THE TURN WHEN THE JACK PAIRED THE BOARD..."
 *   "ITS A FOLD 100% OF THE TIME"
 * earlier the same day, for PLO6:
 *   "IN PLO6 IF ITS NOT THE NUTS, ITS PROBABLY NOT GOOD"
 * and that evening, widening it:
 *   "ADD PLO4 AND PLO5 AND THE FLOP TO THE PAIRED BOARD FOLD RULE"
 *
 * Why the brain called: every equity cap for this class (V40 'board2p', a
 * pocket pair over the board's pair) prices it at about 30-34% on the turn,
 * and the shove only asked for 25%. A cap is a number the next tweak moves.
 * This is a rule: on a paired flop, turn or river in PLO4/PLO5/PLO6, a horse
 * that does not hold a full house or better never puts a committing amount of
 * chips into a bet. It folds.
 *
 * "Committing" is any of: the bettor is all in, the call is at least a
 * quarter of the horse's stack, or the call would leave the horse all in.
 * A token call getting better than 5.7:1 (required equity under 15%) is left
 * to the brain, so a horse with three chips behind never folds a flush to a
 * shove for two of them. That price is the price of the call the horse can
 * make (pairedBoardCallablePrice), never of the whole bet faced. Hi-lo and
 * multi-board pots are out of scope: half a pot or one board of three is a
 * different question.
 */
import type { ActionRecord, Card, HorseDecision, SeatPlayer } from '../types.js';
import { tokenCallIsATokenOfPotAndStack } from './HorseTokenCallPrice.js';
import {
  omahaDrawQuality,
  omahaNutStatus,
  omahaRiverBeatProbability,
  scoreOmahaHiPartial,
} from './HorseEval.js';
import {
  omahaStrategyGameInScope,
  omahaStrategyConstant,
  omahaStrategyHoleCount,
} from './HorseOmahaStrategyGame.js';
import { plo6SharedLifetimeHudFrameNow as plo6WidthHudFrameNow } from './HorsePlo6SharedAggressorWidth.js';
import { isW4cOptionActive } from './HorseSmallProbeValueRaise.js';

export const PLO_PAIRED_BOARD_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5', 'plo6']);
const FULL_HOUSE = 7;
const COMMIT_STACK_SHARE = 0.25;
const TOKEN_CALL_REQUIRED_EQUITY = 0.15;
const TOURNEY_PAIRED_COMMIT_MIN_RATIO = 0.55;
const TOURNEY_PAIRED_COMMIT_EQ_MARGIN = 0.06;

export interface PairedBoardFoldInput {
  gameVariant: string | undefined;
  hiLo: boolean;
  multiBoard: boolean;
  board: Card[];
  hero: Pick<SeatPlayer, 'cards' | 'stack' | 'bet' | 'user_id'>;
  players: Array<Pick<SeatPlayer, 'user_id' | 'is_folded' | 'is_all_in' | 'stack' | 'bet'>>;
  currentBet: number;
  toCall?: number;
  pot: number;
  equity?: number;
  hudActive?: boolean;
  v86MultiStreetUnblocked?: boolean;
}

/**
 * THE PRICE OF THE CALL THE HORSE CAN MAKE (hupair31, 2026-12-25, as a default-off option; the rule's own reading since
 * 2026-12-28, hetiny3; docs/horse-root-causes.d/the-paired-board-fold-priced-a-call-the-horse-could-not-make.md).
 *
 * A Horse with 1.7 big blinds facing a bet of 15 can put in 1.7, and can win only the part of the pot those 1.7 match.
 * The fold below used to read its price on the whole bet faced (15 over pot + 15), so a call offered at 7% read as 23%
 * and the rule's own under-15% line never saw a short stack. This is that price on the chips that can go in: call = the bet
 * faced capped at the Horse's stack; pot = the pot less the part of every other live bet the Horse's call cannot match.
 * When the bet faced is within the stack it is exactly toCall / (pot + toCall). Pure arithmetic on public chip counts:
 * no card, no identity, no random draw.
 */
export function pairedBoardCallablePrice(i: {
  hero: Pick<SeatPlayer, 'stack' | 'bet' | 'user_id'>;
  players: Array<Pick<SeatPlayer, 'user_id' | 'is_folded' | 'bet'>>;
  toCall: number;
  pot: number;
}): { call: number; pot: number; price: number } {
  const stack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
  const toCall = Number.isFinite(i.toCall) ? Math.max(0, i.toCall) : 0;
  const call = Math.min(toCall, stack);
  const matched = (Number.isFinite(i.hero.bet) ? Math.max(0, i.hero.bet || 0) : 0) + call;
  let unmatched = 0;
  for (const p of i.players) {
    if (p.user_id === i.hero.user_id) continue;
    const bet = Number.isFinite(p.bet) ? Math.max(0, p.bet || 0) : 0;
    if (bet > matched) unmatched += bet - matched;
  }
  const pot = Math.max(0, (Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0) - unmatched);
  return { call, pot, price: call / (pot + call || 1) };
}

export function boardIsPaired(board: Card[]): boolean {
  return new Set(board.map((c) => c.rank)).size < board.length;
}

/**
 * Reconstructs Hero's whole-hand chips invested (`priorStreets + hero.bet`) when `hero.totalInvested`
 * is `0` or missing/current-street-only, reading public `actionHistory` and `hero.bet` only.
 */
export function reconstructWholeHandHeroInvested(
  hero: Pick<SeatPlayer, 'user_id' | 'bet' | 'totalInvested'>,
  heroSeat?: number,
  actionHistory?: readonly ActionRecord[],
  stage?: string,
  boardLength = 0
): number {
  const heroBet = Number.isFinite(hero.bet) ? Math.max(0, hero.bet || 0) : 0;
  const rawTotal = Number.isFinite(hero.totalInvested)
    ? Math.max(0, hero.totalInvested as number)
    : 0;
  if (rawTotal > heroBet + 0.005) return rawTotal;
  if (!Array.isArray(actionHistory) || actionHistory.length === 0) {
    return Math.max(rawTotal, heroBet);
  }

  const normStage = String(stage ?? '').toLowerCase();
  const curStreet =
    normStage === 'preflop' || normStage === 'flop' || normStage === 'turn' || normStage === 'river'
      ? normStage
      : boardLength >= 5
        ? 'river'
        : boardLength === 4
          ? 'turn'
          : boardLength === 3
            ? 'flop'
            : 'preflop';

  const streetOrder = ['preflop', 'flop', 'turn', 'river'] as const;
  const curIdx = streetOrder.indexOf(curStreet);
  let priorInvested = 0;

  for (let sIdx = 0; sIdx < curIdx; sIdx++) {
    const st = streetOrder[sIdx]!;
    let streetWagerTotal = 0;
    let streetDead = 0;
    for (const a of actionHistory) {
      if (String(a.stage).toLowerCase() !== st) continue;
      const matchesHero =
        (typeof a.userId === 'string' && a.userId.length > 0 && a.userId === hero.user_id) ||
        (typeof heroSeat === 'number' && a.seat === heroSeat);
      if (!matchesHero) continue;
      const amt = Number.isFinite(a.amount) ? Math.max(0, a.amount) : 0;
      if (!(amt > 0)) continue;
      const act = String(a.action);
      if (act === 'ante') {
        streetDead += amt;
      } else if (act === 'call') {
        streetWagerTotal += amt;
      } else if (
        act === 'bet' ||
        act === 'raise' ||
        act === 'all_in' ||
        act === 'post' ||
        act === 'sb' ||
        act === 'bb' ||
        act === 'blind' ||
        act === 'straddle'
      ) {
        streetWagerTotal = Math.max(streetWagerTotal, amt);
      }
    }
    priorInvested += streetWagerTotal + streetDead;
  }

  return Math.max(rawTotal, priorInvested + heroBet);
}

/** True when the horse must fold rather than call or raise this bet. */
export function ploPairedBoardMustFold(i: PairedBoardFoldInput): boolean {
  const variant = String(i.gameVariant ?? '').toLowerCase();
  if (!PLO_PAIRED_BOARD_VARIANTS.has(variant)) return false;
  if (i.hiLo || i.multiBoard) return false;
  if (!Array.isArray(i.board) || i.board.length < 3) return false; // flop, turn and river
  if (!boardIsPaired(i.board)) return false;
  const hole = i.hero.cards;
  if (!Array.isArray(hole) || hole.length < 4) return false;

  const stack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
  const toCall = Number.isFinite(i.toCall)
    ? Math.max(0, i.toCall as number)
    : Math.max(0, (i.currentBet || 0) - (i.hero.bet || 0));
  if (toCall <= 0.005 || stack <= 0) return false;

  let category: number;
  try {
    category = Math.floor(scoreOmahaHiPartial(hole, i.board) / 0x100000);
  } catch {
    return false;
  }
  if (!(category > 0) || category >= FULL_HOUSE) return false;

  const pot = Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0;
  const requiredEquity = toCall / (pot + toCall || 1);
  if (requiredEquity < TOKEN_CALL_REQUIRED_EQUITY) return false;
  // The same line on the call the Horse can make (2026-12-28): a bet larger than its stack is not the price it pays.
  // Within the stack the two prices are one number, so this only ever reads an all-in call (the one token line,
  // HorseTokenCallPrice). Every test below keeps reading the whole bet faced, as before.
  const callable = pairedBoardCallablePrice({ hero: i.hero, players: i.players, toCall, pot });
  if (tokenCallIsATokenOfPotAndStack(callable.price, toCall, stack)) return false;
  const plo6HudActive =
    i.hudActive === true ||
    (i.hudActive !== false &&
      (plo6SharedLifetimeHudFrameNow() || plo6WidthHudFrameNow() || isW4cOptionActive()));
  if (
    plo6HudActive &&
    variant === 'plo6' &&
    hole.length === 6 &&
    category >= 4 &&
    callable.price <= TOKEN_CALL_REQUIRED_EQUITY + 1e-9
  ) {
    const eq6 =
      typeof i.equity === 'number' && Number.isFinite(i.equity)
        ? i.equity
        : deterministicPairedBoardHeroEquity(hole, i.board);
    if (eq6 >= 3 * callable.price) return false;
  }

  const bettorAllIn = i.players.some(
    (p) =>
      p.user_id !== i.hero.user_id &&
      !p.is_folded &&
      p.is_all_in &&
      (p.bet || 0) > (i.hero.bet || 0)
  );
  const unblocked86 = i.v86MultiStreetUnblocked !== false;
  // Short-stack all-in exception: a tiny fractional jam (`< 12%` of hero's stack
  // needing `< 20%` equity) is a pure pot-odds call, not a stack commitment.
  if (unblocked86 && bettorAllIn && toCall < stack * 0.12 && requiredEquity < 0.2) return false;
  // Non-all-in flop/turn trips + live Nut Flush Draw redraw (`category === 4`):
  // hero has both full-house/quads redraws AND nut-flush redraws when not facing a shove.
  if (unblocked86 && !bettorAllIn && i.board.length < 5 && category === 4 && toCall < stack * 0.4) {
    try {
      if (omahaDrawQuality(hole, i.board, false).nutFlushDraw) return false;
    } catch {
      // fall through to standard commitment check
    }
  }
  return bettorAllIn || toCall >= stack * COMMIT_STACK_SHARE || toCall >= stack - 0.005;
}

/**
 * THE PAIRED-BOARD FOLD RESPECTS THE PRICE (lane owner 2026-11-15, hand
 * 59521326; option omahaPairedBoardFoldRespectsPrice, default OFF).
 *
 * In that hand a Horse that had put 700 of 1,224 in with the nut straight
 * faced an all-in on a paired river for its last 524 into 1,939, a price of
 * 0.213. Its own range model read 0.50 to 0.58 and the reference decision
 * was a call; the fold above overrode it.
 *
 * With the option on, in PLO4/PLO5 cash only, the fold above stands aside,
 * and the reference decision stands (it may still be a fold), when BOTH hold:
 *  (a) the call price, the call over the pot after the call (the part of an
 *      all-in the Horse cannot match is not counted), is at most 0.25; and
 *  (b) the Horse holds a straight or a flush (two pair, trips and one pair do
 *      not qualify), OR the call is for the rest of the effective stack
 *      (it leaves the Horse all in, or the bettor is all in) of which the
 *      Horse has already put in at least 60% this hand.
 * Everything else folds exactly as before.
 */
export const PAIRED_FOLD_RESPECTED_MAX_PRICE = 0.25;
export const PAIRED_FOLD_RESPECTED_INVESTED_SHARE = 0.6;
export const PAIRED_FOLD_RESPECTED_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5']);
const STRAIGHT = 5;

export interface PairedBoardFoldPriceInput {
  gameVariant: string | undefined;
  board: Card[];
  hero: Pick<SeatPlayer, 'cards' | 'stack' | 'bet' | 'user_id' | 'totalInvested'>;
  players: Array<Pick<SeatPlayer, 'user_id' | 'is_folded' | 'is_all_in' | 'bet'>>;
  currentBet: number;
  toCall?: number;
  pot: number;
  /**
   * omahaStrategyInTournaments: the engine's tournament survival premium
   * (icmRisk); the price exception then asks price + icmRisk x sqrt(stack
   * share of the call) to be within its bar. 0 or absent: cash, unchanged.
   */
  icmRisk?: number;
  icmRequiredEquity?: number;
  equity?: number;
  tournament?: boolean;
  hudActive?: boolean;
  stage?: string;
  heroSeat?: number;
  actionHistory?: readonly ActionRecord[];
}

/**
 * Hand #59730132: true when a defender who only called earlier postflop
 * street(s) donk-leads >= 40% of the pot on a paired river directly into the
 * turn aggressor before the aggressor has checked. Such a lead is polarized to
 * full houses / quads rather than thin flush/straight value, so the 0.25 price
 * exception does not bypass ploPairedBoardMustFold.
 */
function isPairedRiverDonkIntoTurnAggressor(i: PairedBoardFoldPriceInput): boolean {
  if (i.stage !== 'river' || !Array.isArray(i.actionHistory) || typeof i.heroSeat !== 'number')
    return false;
  if (i.board.length !== 5 || new Set(i.board.map((c) => c.rank)).size >= 5) return false;
  const heroBet = i.hero.bet || 0;
  const owed = Number.isFinite(i.toCall)
    ? Math.max(0, i.toCall as number)
    : Math.max(0, (i.currentBet || 0) - heroBet);
  const potBefore = Math.max(0, (i.pot || 0) - (i.currentBet || 0));
  if (!(potBefore > 0) || owed / potBefore < 0.4 - 1e-9) return false;

  let riverBettorSeat: number | null = null;
  let riverWagers = 0;
  let heroCheckedRiver = false;
  for (const a of i.actionHistory) {
    if (String(a.stage) !== 'river') continue;
    if (a.seat === i.heroSeat && a.action === 'check') heroCheckedRiver = true;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      riverWagers++;
      if (riverBettorSeat === null) riverBettorSeat = a.seat;
    }
  }
  if (
    heroCheckedRiver ||
    riverWagers !== 1 ||
    riverBettorSeat === null ||
    riverBettorSeat === i.heroSeat
  )
    return false;

  const streetLine = (st: string, seat: number): { aggr: boolean; called: boolean } => {
    let level = 0;
    let aggr = false;
    let called = false;
    const totals = new Map<number, number>();
    for (const a of i.actionHistory!) {
      if (String(a.stage) !== st) continue;
      const prev = totals.get(a.seat) ?? 0;
      const amt = Number.isFinite(a.amount) ? Math.max(0, a.amount) : 0;
      if (a.action === 'call') {
        totals.set(a.seat, prev + amt);
        if (a.seat === seat && amt > 0) called = true;
      } else if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
        const now = Math.max(prev, amt);
        totals.set(a.seat, now);
        if (now > level + 0.005) {
          level = now;
          if (a.seat === seat) aggr = true;
        } else if (a.seat === seat && now > prev) called = true;
      }
    }
    return { aggr, called };
  };

  if (!streetLine('turn', i.heroSeat).aggr) return false;
  const flopB = streetLine('flop', riverBettorSeat);
  const turnB = streetLine('turn', riverBettorSeat);
  if (flopB.aggr || turnB.aggr) return false;
  return flopB.called || turnB.called;
}

/** The call price the exception reads: the call over the pot after it, uncalled excess removed. */
export function ploPairedBoardCallPrice(i: PairedBoardFoldPriceInput): number | null {
  const stack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
  const toCall = Number.isFinite(i.toCall)
    ? Math.max(0, i.toCall as number)
    : Math.max(0, (i.currentBet || 0) - (i.hero.bet || 0));
  const call = Math.min(toCall, stack);
  if (!(call > 0.005)) return null;
  const pot = Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0;
  const livePot = Math.max(0, pot - (toCall - call));
  return call / (livePot + call);
}

/** True when the paired-board fold stands aside for the price (the caller checks the fold itself, cash and the option). */
export function ploPairedBoardFoldRespectsPrice(i: PairedBoardFoldPriceInput): boolean {
  try {
    const variant = String(i.gameVariant ?? '').toLowerCase();
    const hudActive =
      i.hudActive === true ||
      (i.hudActive !== false &&
        (isW4cOptionActive() || plo6SharedLifetimeHudFrameNow() || plo6WidthHudFrameNow()));
    const risk =
      Number.isFinite(i.icmRisk) && (i.icmRisk as number) > 0 ? (i.icmRisk as number) : 0;
    const isTourney =
      i.tournament === true ||
      risk > 0 ||
      (Number.isFinite(i.icmRequiredEquity) && (i.icmRequiredEquity as number) > 0);
    const tourneyParityScope = hudActive && isTourney && PLO_PAIRED_BOARD_VARIANTS.has(variant);

    if (!omahaStrategyGameInScope(PAIRED_FOLD_RESPECTED_VARIANTS, i) && !tourneyParityScope) {
      return false;
    }

    const heroStack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
    const owed = Number.isFinite(i.toCall)
      ? Math.max(0, i.toCall as number)
      : Math.max(0, (i.currentBet || 0) - (i.hero.bet || 0));
    const callChips = Math.min(owed, heroStack);
    if (!(callChips > 0.005)) return false;

    const callable = pairedBoardCallablePrice({
      hero: i.hero,
      players: i.players,
      toCall: owed,
      pot: i.pot,
    });
    const price0 = tourneyParityScope ? callable.price : ploPairedBoardCallPrice(i);
    if (price0 === null) return false;

    const hole = i.hero.cards;
    if (!Array.isArray(hole) || hole.length < 4) return false;
    if (isPairedRiverDonkIntoTurnAggressor(i)) return false;

    const invested = hudActive
      ? reconstructWholeHandHeroInvested(
          i.hero,
          i.heroSeat,
          i.actionHistory,
          i.stage,
          i.board.length
        )
      : Number.isFinite(i.hero.totalInvested)
        ? Math.max(0, i.hero.totalInvested as number)
        : 0;
    const wholeHandDenom = hudActive ? Math.max(heroStack, invested + heroStack) : heroStack;
    const price =
      price0 +
      (risk > 0 && wholeHandDenom > 0
        ? risk * Math.sqrt(Math.min(1, callChips / wholeHandDenom))
        : 0);

    const category = Math.floor(scoreOmahaHiPartial(hole, i.board) / 0x100000);
    const bettorAllIn = i.players.some(
      (p) =>
        p.user_id !== i.hero.user_id &&
        !p.is_folded &&
        p.is_all_in &&
        (p.bet || 0) > (i.hero.bet || 0)
    );

    if (tourneyParityScope) {
      if (callable.price <= PAIRED_FOLD_RESPECTED_MAX_PRICE + 1e-9 && category >= STRAIGHT) {
        return true;
      }
      const closingOrCheap =
        callChips >= heroStack - 0.005 ||
        bettorAllIn ||
        callable.price <= PAIRED_FOLD_RESPECTED_MAX_PRICE + 1e-9;
      const investedRatio = invested / Math.max(1e-9, invested + callChips);
      if (closingOrCheap && investedRatio >= TOURNEY_PAIRED_COMMIT_MIN_RATIO - 1e-9) {
        const reqEq =
          typeof i.icmRequiredEquity === 'number' && Number.isFinite(i.icmRequiredEquity)
            ? Math.max(callable.price, i.icmRequiredEquity)
            : price;
        const heroEq =
          typeof i.equity === 'number' && Number.isFinite(i.equity)
            ? i.equity
            : deterministicPairedBoardHeroEquity(hole, i.board);
        if (heroEq >= reqEq + TOURNEY_PAIRED_COMMIT_EQ_MARGIN - 1e-9) {
          return true;
        }
      }
    }

    if (price > omahaStrategyConstant('pairedFoldRespectedMaxPrice', i) + 1e-9) return false;
    if (category >= STRAIGHT) return true;
    // PLO6 (reached only with omahaStrategyInPlo6 on; PLO6 lane SPEC-A 3.15,
    // adapt): arm (a) only in cash.
    if (omahaStrategyHoleCount(i) === 6) return false;
    if (!(callChips >= heroStack - 0.005 || bettorAllIn)) return false;
    return (
      invested / (invested + callChips) >=
      omahaStrategyConstant('pairedFoldRespectedInvestedShare', i) - 1e-9
    );
  } catch {
    return false;
  }
}

/**
 * PLO4 / PLO5 / PLO6 PAIRED-BOARD RIVER CHECK (Dan 2026-11-06, BINDING).
 *
 * Dan, on a PLO5 1/2 Madness hand (55704472) where a horse held
 * Ad Ac Kd 9d 3h on 4d 5c Jc 5d, bet the paired turn, was called by the only
 * human, then bet 125 into 244 on the 2s river with a five-high straight and
 * was called by fives full:
 *   "HE BET BIG ON THE PAIRED BOARD, HUMAN CALLED, THEN FIRED THE RIVER
 *    UNIMPROVED."
 * The river bet was the reference brain's ordinary value bet (a straight is
 * category 5, and nothing demoted it on a paired board), so a hand that is
 * still not a full house kept betting into the one player who had already
 * called a bet on that paired board. That caller folds the hands a straight
 * or flush beats and calls with the boats that beat it.
 *
 * The rule: in PLO4/PLO5/PLO6 (high only, one board), on the river of a board
 * that was already paired on the turn, a horse without a full house or better
 * whose own turn bet or raise was called does not bet or raise the river. It
 * checks. A full house or better is never touched, nor is any call or fold
 * facing a bet (the paired-board fold above owns those), nor a river the
 * horse did not barrel into a caller.
 */
export interface PairedBoardRiverCheckInput {
  gameVariant: string | undefined;
  hiLo: boolean;
  multiBoard: boolean;
  board: Card[];
  hero: Pick<SeatPlayer, 'cards' | 'user_id'>;
  toCall?: number;
  actionHistory?: Array<{ userId: string; action: string; stage: string }>;
}

/** True when the horse must check this river instead of betting or raising. */
export function ploPairedBoardRiverMustCheck(i: PairedBoardRiverCheckInput): boolean {
  const variant = String(i.gameVariant ?? '').toLowerCase();
  if (!PLO_PAIRED_BOARD_VARIANTS.has(variant)) return false;
  if (i.hiLo || i.multiBoard) return false;
  if (!Array.isArray(i.board) || i.board.length !== 5) return false;
  if (!boardIsPaired(i.board.slice(0, 4))) return false;
  if (Number.isFinite(i.toCall) && (i.toCall as number) > 0.005) return false;
  const hole = i.hero.cards;
  if (!Array.isArray(hole) || hole.length < 4) return false;
  let category: number;
  try {
    category = Math.floor(scoreOmahaHiPartial(hole, i.board) / 0x100000);
  } catch {
    return false;
  }
  if (!(category > 0) || category >= FULL_HOUSE) return false;
  // The turn: the last bet or raise was the horse's own, and someone called it.
  let lastAggressor: string | null = null;
  let calledAfter = false;
  for (const a of i.actionHistory ?? []) {
    if (a.stage !== 'turn') continue;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      lastAggressor = a.userId;
      calledAfter = false;
    } else if (a.action === 'call' && a.userId !== lastAggressor) {
      calledAfter = true;
    }
  }
  return lastAggressor === i.hero.user_id && calledAfter;
}

export const PAIRED_RIVER_IP_THIN_VALUE_MIN_EQ = 0.74;
export const PAIRED_RIVER_IP_THIN_VALUE_MIN_FRAC = 0.46;
export const PAIRED_RIVER_IP_THIN_VALUE_MAX_FRAC = 0.54;
export const PAIRED_RIVER_IP_KEEP_MAX_FRAC = 0.58;

const PAIRED_RANK_NUM: Readonly<Record<string, number>> = Object.freeze({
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

/**
 * Fix 3 (#64168189 `e=0.825` Trips w/ Ace kicker IP, #64170296 `e=0.782` Nut Flush on low-paired
 * `pairRank <= 8` board IP): when Hero acts LAST (`inPosition === true`) on a single-paired river
 * after every live opponent with chips has ALREADY checked the river (closing action if checked),
 * rescues strong value hands (`equity >= 0.74`) that hold either:
 *  (a) Trips matching the single board pair with an Ace or King kicker from Hero's hole cards, OR
 *  (b) Nut Flush (`higherFlushRanks === 0`) on a low-paired (`pairRank <= 8`) river,
 * capping their river value sizing to a disciplined `0.46 - 0.54` pot thin-value bet instead of
 * `all_in` / `100%` pot or wiping to `0` (`check`). Pure, deterministic, zero PRNG draws.
 */
export function ploPairedBoardIpMonsterThinValueBet(i: {
  readonly decision: HorseDecision;
  readonly gameVariant: string | undefined;
  readonly hiLo: boolean;
  readonly multiBoard: boolean;
  readonly board: Card[];
  readonly hero: SeatPlayer;
  readonly players: readonly SeatPlayer[];
  readonly dealerSeat?: number;
  readonly pot: number;
  readonly bigBlind: number;
  readonly toCall?: number | null;
  readonly minRaiseTo?: number | null;
  readonly maxRaiseTo?: number | null;
  readonly legalActions?: readonly string[];
  readonly actionHistory?: readonly ActionRecord[];
  readonly memoEquity?: number | null;
}): HorseDecision | null {
  const variant = String(i.gameVariant ?? '').toLowerCase();
  if (!PLO_PAIRED_BOARD_VARIANTS.has(variant)) return null;
  if (i.hiLo || i.multiBoard) return null;
  if (!Array.isArray(i.board) || i.board.length !== 5) return null;
  if (typeof i.toCall === 'number' && Number.isFinite(i.toCall) && i.toCall > 0.005) return null;
  const hole = i.hero.cards;
  if (!Array.isArray(hole) || hole.length < 4) return null;
  if (Array.isArray(i.legalActions) && !i.legalActions.includes('bet')) return null;

  // Single-paired board only (unique ranks === 4; double-paired / trips-on-board always check sub-boats)
  const boardRankCounts = new Map<string, number>();
  for (const c of i.board) boardRankCounts.set(c.rank, (boardRankCounts.get(c.rank) ?? 0) + 1);
  if (boardRankCounts.size !== 4) return null;
  let pairedRank: string | null = null;
  for (const [r, cnt] of boardRankCounts) {
    if (cnt === 2) pairedRank = r;
    else if (cnt > 2) return null;
  }
  if (pairedRank === null) return null;

  // Hero must act LAST (`inPosition === true`) and every live non-all-in opponent must have checked this river
  if (typeof i.dealerSeat !== 'number' || !Number.isFinite(i.dealerSeat)) return null;
  const dealer = i.dealerSeat;
  const liveOpps = (i.players ?? []).filter(
    (p) => p && p.seat !== i.hero.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  if (liveOpps.length === 0) return null;
  const span = Math.max(i.hero.seat, dealer, ...liveOpps.map((p) => p.seat)) + 1;
  const order = (s: number) => (s - dealer - 1 + 2 * span) % span;
  const heroOrd = order(i.hero.seat);
  const riverCheckedSeats = new Set<number>();
  const riverCheckedUserIds = new Set<string>();
  for (const a of i.actionHistory ?? []) {
    if (String(a.stage) !== 'river') continue;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') return null;
    if (a.action === 'check') {
      if (typeof a.seat === 'number') riverCheckedSeats.add(a.seat);
      if (typeof a.userId === 'string') riverCheckedUserIds.add(a.userId);
    }
  }
  let anyActiveChecker = false;
  for (const opp of liveOpps) {
    const active = !opp.is_all_in && (opp.stack ?? 0) > 0.005;
    if (!active) continue;
    if (order(opp.seat) > heroOrd) return null;
    if (!riverCheckedSeats.has(opp.seat) && !riverCheckedUserIds.has(opp.user_id)) return null;
    anyActiveChecker = true;
  }
  if (!anyActiveChecker) return null;

  const ns = omahaNutStatus(hole, i.board);
  const cat = ns.category;
  if (cat !== 4 && cat !== 6) return null;

  const pairRankVal = PAIRED_RANK_NUM[pairedRank] ?? 99;
  if (cat === 4) {
    // Trips matching the board pair with an Ace or King kicker from Hero's hole cards (#64168189)
    if (!hole.some((c) => c.rank === pairedRank)) return null;
    let bestHoleKicker = 0;
    for (const c of hole) {
      if (c.rank === pairedRank) continue;
      const rv = PAIRED_RANK_NUM[c.rank] ?? 0;
      if (rv > bestHoleKicker) bestHoleKicker = rv;
    }
    if (bestHoleKicker < 13) return null;
  } else {
    // Nut Flush (`cat === 6`, `higherFlushRanks === 0`) on a low-paired (`pairRank <= 8`) river (#64170296)
    if (ns.higherFlushRanks !== 0 || pairRankVal > 8) return null;
  }

  const eq =
    typeof i.memoEquity === 'number' && Number.isFinite(i.memoEquity)
      ? i.memoEquity
      : deterministicPairedBoardHeroEquity(hole, i.board);
  if (!(eq >= PAIRED_RIVER_IP_THIN_VALUE_MIN_EQ - 1e-9)) return null;

  const pot = Number.isFinite(i.pot) ? Math.max(0, i.pot) : 0;
  const stack = Number.isFinite(i.hero.stack) ? Math.max(0, i.hero.stack) : 0;
  if (!(pot > 0.005) || !(stack > 0.005)) return null;
  const bb = Number.isFinite(i.bigBlind) && i.bigBlind > 0 ? i.bigBlind : 1;
  const minR =
    typeof i.minRaiseTo === 'number' && Number.isFinite(i.minRaiseTo) && i.minRaiseTo > 0
      ? i.minRaiseTo
      : bb;
  const maxR =
    typeof i.maxRaiseTo === 'number' && Number.isFinite(i.maxRaiseTo) && i.maxRaiseTo > 0
      ? Math.min(i.maxRaiseTo, stack)
      : Math.min(pot, stack);
  if (!(maxR >= minR - 1e-6)) return null;

  // Keep incoming bet directly if already disciplined thin-value sized (<= 0.58 * pot)
  if (
    i.decision.action === 'bet' &&
    typeof i.decision.amount === 'number' &&
    Number.isFinite(i.decision.amount) &&
    i.decision.amount >= Math.max(minR, pot * PAIRED_RIVER_IP_THIN_VALUE_MIN_FRAC) - 1e-6 &&
    i.decision.amount <= Math.min(maxR, pot * PAIRED_RIVER_IP_KEEP_MAX_FRAC) + 1e-6
  ) {
    return i.decision;
  }

  // Deterministic card-hashed thin-value size in [0.46, 0.54] * pot (zero PRNG draws)
  let h = 2166136261 >>> 0;
  for (const c of [...hole, ...i.board]) {
    const k = `${c.rank}${c.suit}`;
    for (let idx = 0; idx < k.length; idx++) {
      h ^= k.charCodeAt(idx);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  const unit = (h % 1000) / 1000;
  const frac =
    PAIRED_RIVER_IP_THIN_VALUE_MIN_FRAC +
    unit * (PAIRED_RIVER_IP_THIN_VALUE_MAX_FRAC - PAIRED_RIVER_IP_THIN_VALUE_MIN_FRAC);
  const step = bb >= 1 ? 1 : 0.01;
  const raw = pot * frac;
  const snapped = Math.round(raw / step) * step;
  const amt = Math.round(Math.max(minR, Math.min(maxR, snapped)) * 100) / 100;
  if (!(amt > 0) || amt >= stack - 0.005) return null;
  const out: HorseDecision = { ...i.decision, action: 'bet', amount: amt };
  return out;
}

const PLO6_DECK_RANKS: ReadonlyArray<Card['rank']> = [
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
const PLO6_DECK_SUITS: ReadonlyArray<Card['suit']> = ['clubs', 'diamonds', 'hearts', 'spades'];

/**
 * Deterministic card-seeded PLO4 / PLO5 / PLO6 heads-up equity estimate used for
 * paired-board commitment and tiny-price guards when precomputed `equity` was not
 * supplied by the caller. Pure function of `(hole, board)`; never touches `fastRandom()`.
 */
export function deterministicPairedBoardHeroEquity(hole: Card[], board: Card[]): number {
  const holeCount = hole.length;
  if (holeCount < 4 || holeCount > 6 || board.length < 3 || board.length > 5) return 0;
  if (board.length === 5) {
    const beaten = omahaRiverBeatProbability(hole, board, holeCount);
    return beaten === null ? 0 : Math.max(0, Math.min(1, 1 - beaten));
  }
  const used = new Set<string>();
  let seed = 2166136261 >>> 0;
  for (const c of [...hole, ...board]) {
    const key = `${c.rank}:${c.suit}`;
    used.add(key);
    for (let k = 0; k < key.length; k++) {
      seed ^= key.charCodeAt(k);
      seed = Math.imul(seed, 16777619) >>> 0;
    }
  }
  const unseen: Card[] = [];
  for (const r of PLO6_DECK_RANKS) {
    for (const s of PLO6_DECK_SUITS) {
      if (!used.has(`${r}:${s}`)) unseen.push({ rank: r, suit: s });
    }
  }
  const boardNeed = 5 - board.length;
  const totalNeed = boardNeed + holeCount;
  if (unseen.length < totalNeed) return 0;

  const nextUint = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };

  const pool = unseen.slice();
  const samples = 160;
  let scoreSum = 0;
  for (let s = 0; s < samples; s++) {
    for (let j = 0; j < totalNeed; j++) {
      const pick = j + (nextUint() % (pool.length - j));
      const tmp = pool[j]!;
      pool[j] = pool[pick]!;
      pool[pick] = tmp;
    }
    const fullBoard =
      boardNeed === 2
        ? [board[0]!, board[1]!, board[2]!, pool[0]!, pool[1]!]
        : [board[0]!, board[1]!, board[2]!, board[3]!, pool[0]!];
    const oppHole = pool.slice(boardNeed, totalNeed);
    const heroScore = scoreOmahaHiPartial(hole, fullBoard);
    const oppScore = scoreOmahaHiPartial(oppHole, fullBoard);
    if (heroScore > oppScore) scoreSum += 1;
    else if (heroScore === oppScore) scoreSum += 0.5;
  }
  return scoreSum / samples;
}

let plo6SharedLifetimeHudFrame = false;
let plo6SharedLifetimeHudFrameMode: 'cash' | 'tournament' = 'cash';

/** True while a decision frame with `opts.omahaOpponentLifetimeHud === true` is executing. */
export function plo6SharedLifetimeHudFrameNow(): boolean {
  return plo6SharedLifetimeHudFrame;
}

/** Active game mode (`'cash'` or `'tournament'`) of the current PLO6 shared-HUD frame. */
export function plo6SharedLifetimeHudFrameModeNow(): 'cash' | 'tournament' {
  return plo6SharedLifetimeHudFrameMode;
}

/** Runs `fn` with the six-card PLO6 `omahaOpponentLifetimeHud` frame active, restoring the prior frame in `finally`. */
export function withPlo6SharedLifetimeHudFrame<T>(
  active: boolean,
  fn: () => T,
  mode: 'cash' | 'tournament' = 'cash'
): T {
  const prev = plo6SharedLifetimeHudFrame;
  const prevMode = plo6SharedLifetimeHudFrameMode;
  plo6SharedLifetimeHudFrame = active;
  plo6SharedLifetimeHudFrameMode = active ? mode : 'cash';
  try {
    return fn();
  } finally {
    plo6SharedLifetimeHudFrame = prev;
    plo6SharedLifetimeHudFrameMode = prevMode;
  }
}
