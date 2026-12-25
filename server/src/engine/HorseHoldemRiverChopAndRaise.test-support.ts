/**
 * Test support for holdemRiverChopBetAndRaiseCallArePriced (PLO lead-20 riverraise2, 2026-12-13): heads-up (or three-way)
 * NLH river spots where the Horse faces a raise of its own bet, faces a first bet, or is first to act. Read by its laws
 * only (never by a decision). No real player, no real hand row: public shapes typed by hand.
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

const T0 = Date.UTC(2026, 11, 13, 18, 0, 0);
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1] as string] as CardSuit });
  return out;
};
export const RAISER = '10000000-0000-4000-8000-0000000raise1';
const THIRD = '10000000-0000-4000-8000-0000000third1';

export type RiverSpot = { hero: SeatPlayer; gs: HorseGameStateV2 };
function seat(n: number, userId: string, hole: Card[], stack: number, bet: number): SeatPlayer {
  return {
    seat: n,
    user_id: userId,
    username: `p${n}`,
    stack,
    bet,
    totalInvested: 8 + bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: n === 1,
  } as never as SeatPlayer;
}

/**
 * The river of a single-raised pot checked to the river (pot 16 at big blind 2, or `pot`), the Horse in seat 1 in
 * position (the button), `villainId` in seat 2 first to act.
 *  - kind 'open':  he checked; the Horse is to act with nothing to call.
 *  - kind 'bet':   he bet `bet`; the Horse faces the river's first bet.
 *  - kind 'raise': he checked, the Horse bet `bet`, he raised to `raiseTo` (all in when it takes his stack).
 * `players` 3 adds a third live player (seat 3) who checked. `tournament` makes it a tournament table.
 */
export function riverSpot(o: {
  hole: string;
  board: string;
  kind: 'open' | 'bet' | 'raise';
  villainId?: string;
  pot?: number;
  bet?: number;
  raiseTo?: number;
  depth?: number;
  players?: 2 | 3;
  tournament?: boolean;
}): RiverSpot {
  const v = o.villainId ?? RAISER;
  const bb = 2;
  const three = o.players === 3;
  const base = o.pot ?? (three ? 24 : 16);
  const depth = (o.depth ?? 100) * bb - 8;
  const h: Array<Record<string, unknown>> = [];
  let k = 0;
  const add = (stage: string, s: number, action: string, amount: number) =>
    h.push({
      stage,
      seat: s,
      userId: s === 1 ? 'hero-cr' : s === 2 ? v : THIRD,
      action,
      amount,
      timestamp: T0 - 60_000 + 1_000 * k++,
    });
  add('preflop', 1, 'raise', 8);
  add('preflop', 2, 'call', 8);
  if (three) add('preflop', 3, 'call', 8);
  for (const st of ['flop', 'turn']) {
    add(st, 2, 'check', 0);
    if (three) add(st, 3, 'check', 0);
    add(st, 1, 'check', 0);
  }
  const bet = o.bet ?? base;
  let heroBet = 0;
  let villainBet = 0;
  if (o.kind === 'open') {
    add('river', 2, 'check', 0);
    if (three) add('river', 3, 'check', 0);
  } else if (o.kind === 'bet') {
    add('river', 2, 'bet', bet);
    villainBet = bet;
    if (three) add('river', 3, 'call', bet);
  } else {
    add('river', 2, 'check', 0);
    if (three) add('river', 3, 'check', 0);
    add('river', 1, 'bet', bet);
    heroBet = bet;
    villainBet = Math.min(o.raiseTo ?? 3 * bet, depth);
    add('river', 2, villainBet >= depth ? 'all_in' : 'raise', villainBet);
    if (three) add('river', 3, 'call', villainBet);
  }
  const thirdBet = three && o.kind !== 'open' ? villainBet : 0;
  const hero = seat(1, 'hero-cr', cards(o.hole), depth - heroBet, heroBet);
  const villain = seat(2, v, [], depth - villainBet, villainBet);
  if (villain.stack <= 0) (villain as { is_all_in: boolean }).is_all_in = true;
  const players = [hero, villain];
  if (three) players.push(seat(3, THIRD, [], depth - thirdBet, thirdBet));
  return {
    hero,
    gs: {
      players,
      communityCards: cards(o.board).slice(0, 5),
      pot: base + heroBet + villainBet + thirdBet,
      currentBet: Math.max(heroBet, villainBet),
      minRaise: Math.max(bb, villainBet - heroBet),
      stage: 'river',
      gameVariant: 'nlh',
      bigBlind: bb,
      smallBlind: 1,
      dealerSeat: 1,
      actionHistory: h,
      gameMode: o.tournament ? 'tournament' : 'cash',
      format: o.tournament ? 'mtt' : 'cash',
    } as never as HorseGameStateV2,
  };
}

/** River spots for the cost law: facing a raise and first to act, boards that play and boards that do not. */
export function riverChopAndRaiseCostSpots(): RiverSpot[] {
  const boards = [
    'Ac5d3s4d2s',
    'Kh9h4c2h7s',
    'Qd8d3s2c5h',
    'Ts7s6d2s9c',
    'AcJh5h3d8c',
    '9d8c7s6h5h',
  ];
  const holes = ['2hAh', 'Jc9c', '8s8d', 'QhTh', '6c6s', 'Kd3d', 'AdQs'];
  const out: RiverSpot[] = [];
  let i = 0;
  for (const board of boards)
    for (const hole of holes) {
      const used = new Set([...(board.match(/../g) ?? []), ...(hole.match(/../g) ?? [])]);
      if (used.size !== 7) continue;
      out.push(
        riverSpot({
          hole,
          board,
          kind: i % 3 === 2 ? 'open' : 'raise',
          bet: i % 2 === 0 ? 16 : 10,
          raiseTo: i % 4 === 0 ? 400 : undefined,
          depth: 100 + (i % 3) * 50,
        })
      );
      i++;
    }
  return out;
}
