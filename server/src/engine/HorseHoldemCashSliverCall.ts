/**
 * A HOLD'EM CASH HORSE DOES NOT FOLD A CLOSING CALL THAT COSTS A FIFTIETH OF THE POT OR LESS
 * (2026-12-28, PLO lane worker hetiny3, lead-28's ruling on #14827; no new option, `tokenCallPrice` off turns it off).
 *
 * WHAT IT STANDS ON: the owner's order of Dec 27 ("THIS SHOULD NEVER EVER ... HAPPEN HORSE JUST FOLDED TO A 1/10 POT
 * SIZED RIVER BET") and arithmetic with a capped loss. NOT a measured gain. The wider draft (every price under 0.15)
 * was read on exact cards and not built: 11 closing river calls against one opponent, 0 won, 4.2 big blinds lost in all.
 * Those calls cost 0.15 to 0.74 big blinds into pots of 159 to 535 and break even at about 1 win in 1,000, a rate no
 * number of recorded hands can tell from 5%. Nobody may quote this rule as proof that the calls win.
 *
 * WHERE: two-card No-Limit Hold'em cash, after the flop, one ordinary board (no bomb pot, no second board), exactly ONE
 * opponent still in, and the call closes the betting (the river, or either of the two is all in after the call).
 * THE PRICE is the true one: the chips the Horse can really be made to pay over the pot it can really win, a bet it
 * cannot cover taken out (pairedBoardCallablePrice), less the rake and the jackpot drop of that pot.
 *
 * WHAT: the decision's last fold becomes the call. The fold stands only where the Horse CANNOT win: no two cards the
 * opponent can hold, on any board still to come, lose to its hand or tie with it. It changes nothing but a fold: never
 * a bet, a raise, a check or a standing call. It reads the public state and the Horse's own cards, no player's record,
 * and it does not ask who the opponent is.
 */
import type { Card, SeatPlayer } from '../types.js';
import { scoreHoldem } from './HorseEval.js';
import { pairedBoardCallablePrice } from './HorsePloPairedBoardFold.js';

/** One part in fifty of the pot the call can win, itself included: the lead's cap, not a fitted number. */
export const HOLDEM_CASH_SLIVER_PRICE = 0.02;

const EPS = 0.005;
const RANKS: readonly Card['rank'][] = [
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
const SUITS: readonly Card['suit'][] = ['spades', 'hearts', 'diamonds', 'clubs'];

export interface SliverCallInput {
  hero: Pick<SeatPlayer, 'seat' | 'user_id' | 'stack' | 'bet' | 'cards'>;
  players: ReadonlyArray<
    Pick<SeatPlayer, 'seat' | 'user_id' | 'stack' | 'bet' | 'is_folded' | 'is_all_in'>
  >;
  board: readonly Card[];
  toCall: number;
  pot: number;
  /** the whole deduction of a pot of this many chips, as a share of it */
  rakeOfPot: (pot: number) => number;
}

/** The spot (one opponent, a closing call, a true price at or under the line), or null. */
export function holdemCashSliverSpot(i: SliverCallInput): { call: number; price: number } | null {
  if (i.board.length < 3 || i.board.length > 5 || i.hero.cards.length !== 2) return null;
  if (!Number.isFinite(i.toCall) || !Number.isFinite(i.pot) || !Number.isFinite(i.hero.stack))
    return null;
  if (!(i.toCall > EPS) || !(i.hero.stack > 0)) return null;
  const opponents = i.players.filter((p) => p.seat !== i.hero.seat && !p.is_folded);
  if (opponents.length !== 1) return null;
  const heroIsAllIn = i.toCall >= i.hero.stack - EPS;
  const opponentIsAllIn = opponents[0].is_all_in === true || !(opponents[0].stack > EPS);
  if (i.board.length < 5 && !heroIsAllIn && !opponentIsAllIn) return null;
  const callable = pairedBoardCallablePrice({
    hero: i.hero,
    players: [...i.players],
    toCall: i.toCall,
    pot: i.pot,
  });
  const final = callable.pot + callable.call;
  const share = i.rakeOfPot(final);
  if (!(final > 0) || !Number.isFinite(share) || !(share >= 0) || !(share < 1)) return null;
  const price = callable.call / (final * (1 - share));
  if (!(price > 0) || price > HOLDEM_CASH_SLIVER_PRICE + 1e-12) return null;
  return { call: callable.call, price };
}

/** True when some two cards, on some board still to come, lose to the Horse's hand or tie with it. Exact. */
export function holdemHandCanWinOrTie(hole: readonly Card[], board: readonly Card[]): boolean {
  const seen = new Set([...hole, ...board].map((c) => `${c.rank}${c.suit}`));
  if (hole.length !== 2 || board.length < 3 || board.length > 5) return true;
  if (seen.size !== hole.length + board.length) return true; // not a real deal: never the reason to fold
  const deck: Card[] = [];
  for (const rank of RANKS)
    for (const suit of SUITS) if (!seen.has(`${rank}${suit}`)) deck.push({ rank, suit } as Card);
  const beatsOrTies = (run: readonly Card[], used: ReadonlySet<number>): boolean => {
    const mine = scoreHoldem([...hole, ...run], 7, false);
    for (let a = 0; a < deck.length; a++) {
      if (used.has(a)) continue;
      for (let b = a + 1; b < deck.length; b++) {
        if (used.has(b)) continue;
        if (scoreHoldem([deck[a], deck[b], ...run], 7, false) <= mine) return true;
      }
    }
    return false;
  };
  if (board.length === 5) return beatsOrTies(board, new Set());
  for (let c = 0; c < deck.length; c++) {
    if (board.length === 4) {
      if (beatsOrTies([...board, deck[c]], new Set([c]))) return true;
      continue;
    }
    for (let d = c + 1; d < deck.length; d++)
      if (beatsOrTies([...board, deck[c], deck[d]], new Set([c, d]))) return true;
  }
  return false;
}
