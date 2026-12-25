/**
 * Test support for holdemFlopTurnCallReadsTheBettorChangeAware (lead-20 holdemreads20, 2026-12-13): heads-up NLH cash
 * flop/turn spots facing a bettor's first bet, and lifetime HUD packets built from a bettor's simulated public record
 * (the packet's raw lifetime `lc` and blended `eff` counts, exactly as OpponentHud.buildHudPacketOpponent ships them).
 * Read by its law and the lane's simulation only (never by a decision).
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

export const T0 = Date.UTC(2026, 11, 13, 18, 0, 0);
const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1] as string] as CardSuit });
  return out;
};

/** One public event of a bettor's record: a statistic, its hit, and its age in days at the decision. */
export interface RecordEvent {
  stat: string;
  hit: boolean;
  ageDays: number;
}
/** The packet entry of a bettor with this record: lc = lifetime counts, eff = 0.25 lifetime + 0.75 x 7-day recency. */
export function hudEntryOf(events: readonly RecordEvent[]): {
  hands: number;
  lc: Record<string, [number, number]>;
  eff: Record<string, [number, number]>;
  rc: Record<string, never>;
} {
  const life: Record<string, [number, number]> = {};
  const rec: Record<string, [number, number]> = {};
  for (const e of events) {
    const w = Math.pow(0.5, e.ageDays / 7);
    const l = (life[e.stat] ??= [0, 0]);
    l[0] += 1;
    if (e.hit) l[1] += 1;
    const r = (rec[e.stat] ??= [0, 0]);
    r[0] += w;
    if (e.hit) r[1] += w;
  }
  const round = (x: number) => Math.round(x * 100) / 100;
  const eff: Record<string, [number, number]> = {};
  for (const k of Object.keys(life)) {
    const l = life[k]!;
    const r = rec[k]!;
    eff[k] = [
      round(0.25 * l[0] + 0.75 * r[0]),
      round(Math.min(0.25 * l[0] + 0.75 * r[0], 0.25 * l[1] + 0.75 * r[1])),
    ];
  }
  return { hands: events.length, lc: life, eff, rc: {} };
}
export function hudPacketOf<V extends number, P extends number>(
  v: V,
  pv: P,
  entries: Record<string, ReturnType<typeof hudEntryOf>>
) {
  return { v, pv, family: 'nlh' as const, pri: {}, opp: entries };
}

export type Spot = { hero: SeatPlayer; gs: HorseGameStateV2 };
function seat(
  s: number,
  userId: string,
  hole: Card[],
  stack: number,
  bet: number,
  horse: boolean
): SeatPlayer {
  return {
    seat: s,
    user_id: userId,
    username: `p${s}`,
    stack,
    bet,
    totalInvested: 6 + bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: horse,
  } as never as SeatPlayer;
}
/**
 * A heads-up cash spot: the villain raised preflop and the Horse called (line c on the flop when `heroAggressor`),
 * then on `street` the Horse checks and the villain bets `betFrac` of the pot. A turn spot has a checked flop.
 */
export function changeAwareSpot(o: {
  villainId: string;
  hole: string;
  board: string;
  street: 'flop' | 'turn';
  betFrac: number;
  dealt?: number;
  villainIsHorse?: boolean;
  depth?: number;
}): Spot {
  const v = o.villainId;
  const bb = 2;
  const depth = (o.depth ?? 100) * bb;
  let pot = 13;
  const h: Array<{
    stage: string;
    seat: number;
    userId: string;
    action: string;
    amount: number;
    timestamp: number;
  }> = [];
  let k = 0;
  const add = (stage: string, s: number, action: string, amount: number) =>
    h.push({
      stage,
      seat: s,
      userId: s === 1 ? 'hero-ca' : v,
      action,
      amount,
      timestamp: T0 - 60_000 + k++ * 1_000,
    });
  add('preflop', 2, 'raise', 6);
  add('preflop', 1, 'call', 6);
  if (o.street === 'turn') {
    add('flop', 1, 'check', 0);
    add('flop', 2, 'check', 0);
  }
  const bet = Math.max(1, Math.round(pot * o.betFrac));
  add(o.street, 1, 'check', 0);
  add(o.street, 2, 'bet', bet);
  pot += bet;
  const hero = seat(1, 'hero-ca', cards(o.hole), depth - 6, 0, true);
  const villain = seat(2, v, [], depth - 6 - bet, bet, o.villainIsHorse === true);
  const others: SeatPlayer[] = [];
  for (let s = 3; s <= (o.dealt ?? 2); s++) {
    const p = seat(s, `folded-${s}`, [], depth, 0, true);
    (p as unknown as { is_folded: boolean }).is_folded = true;
    others.push(p);
  }
  const board = cards(o.board);
  return {
    hero,
    gs: {
      players: [hero, villain, ...others],
      communityCards: o.street === 'flop' ? board.slice(0, 3) : board.slice(0, 4),
      pot,
      currentBet: bet,
      minRaise: bet,
      stage: o.street,
      gameVariant: 'nlh',
      bigBlind: bb,
      smallBlind: 1,
      dealerSeat: 2,
      actionHistory: h,
      gameMode: 'cash',
      format: 'cash',
    } as never as HorseGameStateV2,
  };
}
