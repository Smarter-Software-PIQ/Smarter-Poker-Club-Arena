/**
 * Test support of omahaBettorRecordCoversRaisesAndEveryHand's laws: completed hands whose first bet or first raise of a
 * street is shown, and heads-up river spots in which a Horse faces a bet or a raise. Public shapes only.
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import type { OmahaBetReadAction, OmahaBetReadHand } from './HorseOmahaBetRead.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export function cardsOf(text: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]!]! });
  return out;
}
export const BOARD5 = 'KhQs8d7c3h';
/** nothing on Kh Qs 8d 7c 3h */
export const AIR5 = 'Js9c6h5d2s';
/** top set */
export const SET5 = 'KdKcAs4d2h';
export const AIR4 = 'Js9c6h5d';
export const SET4 = 'KdKcAs4d';

/**
 * A completed cash hand: on `street` the caller bets `frac` x pot; with `raise` the `bettor` RAISES it (his first raise
 * of a wager he did not make) and is called, otherwise the `bettor` himself makes the first bet and is called. Both
 * show. `origin` is the action log's origin of the bettor's actions.
 */
export function shownHandOf(
  key: string,
  variant: 'plo4' | 'plo5',
  bettor: string,
  bettorCards: string,
  opts: {
    raise?: boolean;
    street?: 'turn' | 'river';
    frac?: number;
    origin?: string;
    atMs?: number;
    board?: string;
  } = {}
): OmahaBetReadHand {
  const caller = `${bettor}-caller-${key}`;
  const street = opts.street ?? 'river';
  const origin = opts.origin ?? 'player';
  const co = opts.origin ?? 'player';
  const pot = 12;
  const frac = opts.frac ?? 2 / 3;
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin },
    { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: co },
    { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: co },
    { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin },
  ];
  if (street === 'river')
    actions.push(
      { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: co },
      { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin }
    );
  if (opts.raise)
    actions.push(
      { stage: street, userId: caller, action: 'bet', amount: pot * frac, origin: co },
      { stage: street, userId: bettor, action: 'raise', amount: pot * frac * 3, origin },
      { stage: street, userId: caller, action: 'call', amount: pot * frac * 2, origin: co }
    );
  else
    actions.push(
      { stage: street, userId: caller, action: 'check', amount: 0, origin: co },
      { stage: street, userId: bettor, action: 'bet', amount: pot * frac, origin },
      { stage: street, userId: caller, action: 'call', amount: pot * frac, origin: co }
    );
  return {
    handKey: key,
    variant,
    mode: 'cash',
    actions,
    board: cardsOf(opts.board ?? BOARD5),
    shown: new Map([
      [bettor, cardsOf(bettorCards)],
      [caller, cardsOf(variant === 'plo4' ? '2c3d4h5s' : '2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: bettor, mucked: false },
      { user_id: caller, mucked: false },
    ],
    ...(opts.atMs !== undefined ? { handTimestampMs: opts.atMs } : {}),
  };
}

export interface BettorSpot {
  hero: SeatPlayer;
  gs: Record<string, unknown> & { players: SeatPlayer[] };
}
/**
 * Heads-up on the river of Kh Qs 8d 7c 3h, the hero a Horse holding `hole`: the villain raised preflop and bet the flop,
 * the turn checked through. `raise` false: the hero checks and the villain bets `bet` into 60. `raise` true: the hero
 * bets 20 into 60 and the villain raises to `bet`.
 */
export function bettorSpot(
  variant: 'plo4' | 'plo5',
  hole: string,
  bet: number,
  opts: {
    raise?: boolean;
    villain?: string;
    villainIsHorse?: boolean;
    humanUserIds?: string[];
  } = {}
): BettorSpot {
  const villain = opts.villain ?? '10000000-0000-4000-8000-00000000cr21';
  const pre = 15;
  const lead = opts.raise ? 20 : 0;
  const players = [
    {
      seat: 1,
      user_id: 'hero',
      username: 'h',
      stack: 370 - lead,
      bet: lead,
      totalInvested: 30 + lead,
      cards: cardsOf(hole),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    },
    {
      seat: 2,
      user_id: villain,
      username: `v-${villain.slice(-4)}`,
      stack: 370 - bet,
      bet,
      totalInvested: 30 + bet,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: opts.villainIsHorse === true,
    },
  ] as SeatPlayer[];
  const history = [
    { stage: 'preflop', seat: 2, userId: villain, action: 'raise', amount: pre },
    { stage: 'preflop', seat: 1, userId: 'hero', action: 'call', amount: pre - 2 },
    { stage: 'flop', seat: 1, userId: 'hero', action: 'check', amount: 0 },
    { stage: 'flop', seat: 2, userId: villain, action: 'bet', amount: pre },
    { stage: 'flop', seat: 1, userId: 'hero', action: 'call', amount: pre },
    { stage: 'turn', seat: 1, userId: 'hero', action: 'check', amount: 0 },
    { stage: 'turn', seat: 2, userId: villain, action: 'check', amount: 0 },
    ...(opts.raise
      ? [
          { stage: 'river', seat: 1, userId: 'hero', action: 'bet', amount: lead },
          { stage: 'river', seat: 2, userId: villain, action: 'raise', amount: bet },
        ]
      : [
          { stage: 'river', seat: 1, userId: 'hero', action: 'check', amount: 0 },
          { stage: 'river', seat: 2, userId: villain, action: 'bet', amount: bet },
        ]),
  ];
  return {
    hero: players[0]!,
    gs: {
      players,
      communityCards: cardsOf(BOARD5),
      pot: 60 + lead + bet,
      currentBet: bet,
      toCall: bet - lead,
      minRaiseTo: bet * 2 - lead,
      maxRaiseTo: 370,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      stage: 'river',
      gameVariant: variant,
      bettingStructure: 'pot_limit',
      gameMode: 'cash',
      bigBlind: 2,
      dealerSeat: 2,
      ...(opts.humanUserIds ? { humanUserIds: opts.humanUserIds } : {}),
      actionHistory: history.map((a, k) => ({ ...a, timestamp: k })),
    },
  };
}
