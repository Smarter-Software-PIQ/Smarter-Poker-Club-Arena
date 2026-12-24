/**
 * Spots for the weak-pair turn call laws (cashtwo25, 2026-12-22): a heads-up No Limit Hold'em cash turn where the Horse
 * faces the street's first bet or a raise of its own bet. All cards and chips are made up.
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1] as string] as CardSuit });
  return out;
};
export const HERO_ID = '00000000-0000-4000-8c00-000000000001';
export const VILLAIN_ID = '00000000-0000-4000-8c00-000000000002';
export const T0 = Date.UTC(2026, 11, 22, 18, 0, 0);
export const BB = 2;

export interface TurnSpot {
  hole: string;
  /** Four board cards. */
  board: string;
  /** The wager the Horse faces, in pots before it (a bet), or the raise's call over the pot before the call (a raise). */
  frac: number;
  /** The bettor's flop line: he made the flop's last wager (b), the Horse did (c), nobody wagered (x). */
  line?: 'b' | 'c' | 'x';
  /** bet: the street's first bet; raise: the Horse bet and was raised. */
  kind?: 'bet' | 'raise';
  /** The Horse acts last on the river (it has the button). */
  heroLast?: boolean;
  /** Preflop: limped, single raised (default) or re-raised. */
  pot?: 'limped' | 'single' | 'reraised';
  /** Starting stacks in big blinds. */
  depth?: number;
  /** A third player still in the hand. */
  third?: boolean;
  /** The bettor is all in. */
  allIn?: boolean;
}
export type Spot = { hero: SeatPlayer; gs: HorseGameStateV2 };

export function weakPairTurnSpot(o: TurnSpot): Spot {
  const depth = (o.depth ?? 100) * BB;
  const line = o.line ?? 'x';
  const kind = o.kind ?? 'bet';
  const h: Array<Record<string, unknown>> = [];
  let k = 0;
  const add = (stage: string, seat: number, action: string, amount: number) =>
    h.push({
      stage,
      seat,
      userId: seat === 1 ? HERO_ID : seat === 2 ? VILLAIN_ID : `third-${seat}`,
      action,
      amount,
      timestamp: T0 - 60_000 + k++ * 1_000,
      isFullRaise: action === 'raise' || action === 'bet',
    });
  const put: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
  const pay = (seat: number, to: number, street: Record<number, number>) => {
    put[seat] += to - (street[seat] ?? 0);
    street[seat] = to;
  };
  const third = o.third === true;
  // preflop
  let st: Record<number, number> = {};
  const preflopTo = o.pot === 'limped' ? BB : o.pot === 'reraised' ? 18 : 6;
  if (o.pot === 'limped') {
    add('preflop', 2, 'call', BB);
    add('preflop', 1, 'check', 0);
  } else {
    add('preflop', 2, 'raise', 6);
    if (o.pot === 'reraised') {
      add('preflop', 1, 'raise', 18);
      add('preflop', 2, 'call', 18);
    } else add('preflop', 1, 'call', 6);
  }
  pay(1, preflopTo, st);
  pay(2, preflopTo, st);
  if (third) {
    add('preflop', 3, 'call', preflopTo);
    pay(3, preflopTo, st);
  }
  const potNow = () => put[1] + put[2] + put[3];
  // flop
  st = {};
  if (line === 'x') {
    add('flop', 1, 'check', 0);
    add('flop', 2, 'check', 0);
  } else {
    const bet = Math.round(potNow() * 0.5);
    const bettor = line === 'b' ? 2 : 1;
    if (bettor === 2) add('flop', 1, 'check', 0);
    add('flop', bettor, 'bet', bet);
    add('flop', bettor === 1 ? 2 : 1, 'call', bet);
    pay(1, bet, st);
    pay(2, bet, st);
  }
  if (third) add('flop', 3, 'fold', 0);
  // turn
  st = {};
  let heroBet = 0;
  let villainBet: number;
  if (kind === 'bet') {
    villainBet = Math.max(1, Math.round(potNow() * o.frac));
    add('turn', 1, 'check', 0);
    add('turn', 2, o.allIn ? 'all_in' : 'bet', villainBet);
  } else {
    heroBet = Math.max(1, Math.round(potNow() * 0.5));
    // the engine's size of a raise: the call over the pot before the call = c / (pot + 2 x the Horse's bet)
    const call = Math.max(1, Math.round(o.frac * (potNow() + 2 * heroBet)));
    villainBet = heroBet + call;
    add('turn', 1, 'bet', heroBet);
    add('turn', 2, o.allIn ? 'all_in' : 'raise', villainBet);
    pay(1, heroBet, st);
  }
  pay(2, villainBet, st);
  const seat = (s: number, id: string, hole: Card[], folded: boolean): SeatPlayer =>
    ({
      seat: s,
      user_id: id,
      username: `p${s}`,
      stack: o.allIn && s === 2 ? 0 : depth - put[s],
      bet: s === 1 ? heroBet : s === 2 ? villainBet : 0,
      totalInvested: put[s],
      cards: hole,
      is_folded: folded,
      is_all_in: o.allIn === true && s === 2,
      is_sitting_out: false,
      is_horse: s === 1,
    }) as never as SeatPlayer;
  const hero = seat(1, HERO_ID, cards(o.hole), false);
  const villain = seat(2, VILLAIN_ID, [], false);
  // a third player who is still live on the turn (the flop fold above is replaced by a live seat)
  const others: SeatPlayer[] = [];
  if (third) {
    h.splice(
      h.findIndex((x) => x.stage === 'flop' && x.seat === 3),
      1
    );
    others.push(seat(3, 'third-3', [], false));
  }
  return {
    hero,
    gs: {
      players: [hero, villain, ...others],
      communityCards: cards(o.board).slice(0, 4),
      pot: potNow(),
      currentBet: villainBet,
      minRaise: villainBet - heroBet,
      stage: 'turn',
      gameVariant: 'nlh',
      bigBlind: BB,
      smallBlind: 1,
      dealerSeat: o.heroLast ? 1 : 2,
      actionHistory: h,
      gameMode: 'cash',
      format: 'cash',
    } as never as HorseGameStateV2,
  };
}
