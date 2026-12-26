/** Dealt multiway flops, checked to the Horse, for the laws of plo6ReadsItsOwnEquityScale. No played hand. */
import type { HorseGameStateV2 } from '../engine/HorseLogic.js';
import { BASE_MODS, BASE_STYLE } from '../engine/AHoldemTournamentAllInCallIsPriced.fixtures.js';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

export const MULTIWAY_BASE = {
  decisionTimeMs: 1_766_700_000_000,
  style: BASE_STYLE as never,
  mods: BASE_MODS as never,
};
const HOLE: Record<string, number> = { nlh: 2, plo4: 4, plo8: 4, plo5: 5, plo6: 6 };

export interface MultiwayFlop {
  player: SeatPlayer;
  gs: HorseGameStateV2;
}

/** Deal `k` of a game: 3 to 5 players limp-called to the flop, everyone before the Horse checks to it. */
export function multiwayFlop(game: string, k: number): MultiwayFlop {
  let a = (k + 1) * 2_654_435;
  const random = (): number => {
    a = (a * 1_664_525 + 1_013_904_223) >>> 0;
    return a / 4_294_967_296;
  };
  const deck: Card[] = [...'23456789TJQKA'].flatMap((rank) =>
    ['clubs', 'diamonds', 'hearts', 'spades'].map((suit) => ({
      rank: rank as CardRank,
      suit: suit as CardSuit,
    }))
  );
  for (let i = 0; i < 12; i++) {
    const j = i + Math.floor(random() * (52 - i));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  const seats = 3 + (k % 3);
  const history: unknown[] = [];
  const players = Array.from({ length: seats }, (_, i) => {
    history.push({ stage: 'preflop', seat: i + 1, userId: `u${i + 1}`, action: 'call', amount: 6 });
    return {
      seat: i + 1,
      user_id: `u${i + 1}`,
      username: `u${i + 1}`,
      stack: 194,
      bet: 0,
      totalInvested: 6,
      cards: i === seats - 1 ? deck.slice(0, HOLE[game]) : [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: i === seats - 1,
    } as unknown as SeatPlayer;
  });
  for (let i = 1; i < seats; i++)
    history.push({ stage: 'flop', seat: i, userId: `u${i}`, action: 'check', amount: 0 });
  const pot = 6 * seats;
  const gs = {
    players,
    communityCards: deck.slice(6, 9),
    pot,
    currentBet: 0,
    toCall: 0,
    minRaiseTo: 2,
    maxRaiseTo: game === 'nlh' ? 194 : pot,
    legalActions: ['check', 'bet', 'all_in'],
    stage: 'flop',
    gameVariant: game,
    bettingStructure: game === 'nlh' ? 'no_limit' : 'pot_limit',
    gameMode: 'cash',
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: seats,
    currentPlayerSeat: seats,
    actionHistory: history,
  } as unknown as HorseGameStateV2;
  return { player: players[seats - 1]!, gs };
}
