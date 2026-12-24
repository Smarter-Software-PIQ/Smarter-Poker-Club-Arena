/**
 * Spots for the cash 5-bet laws (cashtwo25, 2026-12-22): a No Limit Hold'em cash hand where the Horse opened or 3-bet,
 * one player 4-bet without moving all in, and everybody else folded. All cards and chips are made up; the sizes are the
 * medians of the measured node (a 3-bet to about 9 big blinds, a 4-bet to 2.3 times it).
 */
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { ActionRecord, Card, SeatPlayer } from '../types.js';
import { HorseMind } from './HorseMind.js';
import { freshExploitCounters } from './HorseOpponentExploit.js';
import { cards } from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

export { cards };
export const BB = 2;
export interface FiveBetSpot {
  hero: string;
  /** Players dealt in (2 to 9). */
  dealt?: number;
  /** Both stacks at the start of the hand, big blinds (the 4-bettor's when `villainBB` is absent too). */
  depthBB?: number;
  villainBB?: number;
  /** The 4-bet is an all in (the all-in call rule's node, not this one). */
  fourBetAllIn?: boolean;
  /** A third player called the 3-bet and is still in. */
  third?: boolean;
  raked?: boolean;
}
export const idOf = (seat: number) =>
  `00000000-0000-4000-8b00-0000000000${String(seat).padStart(2, '0')}`;
export const HERO = 1;
export const VILLAIN = 2;
export const OPEN_BB = 3;
export const THREE_BET_BB = 9;
export const FOUR_BET_BB = 21;

/** The decision request at the Horse's turn. Seat 2 opened, seat 1 (the Horse) 3-bet, seat 2 4-bet; the rest folded. */
export function fiveBetSpot(s: FiveBetSpot): { gs: HorseGameStateV2; player: SeatPlayer } {
  const dealt = s.dealt ?? 8;
  const heroChips = (s.depthBB ?? 150) * BB;
  const villainChips = (s.villainBB ?? s.depthBB ?? 150) * BB;
  const put: Record<number, number> = {};
  const hist: ActionRecord[] = [];
  let t = 1795000000000;
  const act = (seat: number, action: string, amount: number, full = false) => {
    hist.push({
      seat,
      userId: idOf(seat),
      action: action as ActionRecord['action'],
      amount,
      timestamp: (t += 1000),
      stage: 'preflop',
      isFullRaise: full,
      origin: 'player',
    } as ActionRecord);
    if (action !== 'fold') put[seat] = amount;
  };
  const fourBet = s.fourBetAllIn ? villainChips : FOUR_BET_BB * BB;
  for (let seat = 3; seat <= dealt; seat++) if (!(seat === 3 && s.third)) act(seat, 'fold', 0);
  act(VILLAIN, 'raise', OPEN_BB * BB, true);
  act(HERO, 'raise', THREE_BET_BB * BB, true);
  if (s.third) act(3, 'call', THREE_BET_BB * BB);
  act(VILLAIN, s.fourBetAllIn ? 'all_in' : 'raise', fourBet, true);
  const chips = (seat: number) =>
    seat === HERO ? heroChips : seat === VILLAIN ? villainChips : Math.max(600, heroChips);
  const players = Array.from({ length: dealt }, (_, i) => i + 1).map((seat) => {
    const bet = put[seat] ?? 0;
    const folded = seat > 2 && !(seat === 3 && s.third);
    return {
      seat,
      user_id: idOf(seat),
      username: `p${seat}`,
      stack: chips(seat) - bet,
      bet,
      totalInvested: bet,
      deadInvested: 0,
      individualAnteInvested: 0,
      cards: [],
      is_folded: folded,
      is_all_in: seat === VILLAIN && s.fourBetAllIn === true,
      is_sitting_out: false,
      is_horse: seat === HERO,
    } as unknown as SeatPlayer;
  });
  const hero = players[0];
  const pot = players.reduce((n, p) => n + p.totalInvested, 0);
  const toCall = Math.min(fourBet - hero.bet, hero.stack);
  const gs = {
    stateSchemaVersion: 1,
    players,
    communityCards: [],
    boardCount: 1,
    bombPot: false,
    allInOrFold: false,
    pot,
    currentBet: fourBet,
    toCall,
    minRaiseTo: s.fourBetAllIn
      ? null
      : Math.min(hero.bet + hero.stack, 2 * fourBet - THREE_BET_BB * BB),
    maxRaiseTo: s.fourBetAllIn ? null : hero.bet + hero.stack,
    legalActions: s.fourBetAllIn ? ['fold', 'call'] : ['fold', 'call', 'raise', 'all_in'],
    stage: 'preflop',
    gameVariant: 'nlh',
    gameMode: 'cash',
    bettingStructure: 'no_limit',
    bigBlind: BB,
    smallBlind: BB / 2,
    ante: 0,
    dealerSeat: dealt >= 3 ? 3 : 2,
    dealtSeatIds: players.map((p) => p.seat),
    chipUnit: 0.01,
    heroSeat: HERO,
    currentPlayerSeat: HERO,
    publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    rakeConfig: s.raked
      ? {
          percent: 10,
          cap: 5,
          noFlopNoDrop: true,
          playerCountCaps: [
            { players: 2, cap: 2.5 },
            { players: 4, cap: 5 },
          ],
        }
      : { percent: 0, cap: 0, noFlopNoDrop: true, playerCountCaps: [] },
    bbjConfig: s.raked ? { enabled: true, feeBB: 0.25, minPotBB: 10, minPlayersDealt: 3 } : null,
    actionHistory: hist,
  } as unknown as HorseGameStateV2;
  return { gs, player: { ...hero, cards: cards(s.hero) as Card[] } };
}

/** Gives the 4-bettor a stored public profile: straight hands at a VPIP, per ring size. */
export function setPublicVpip(
  rows: ReadonlyArray<{ size: 'full' | 'short' | 'hu'; hands: number; vpip: number }>,
  user = idOf(VILLAIN)
): void {
  const d = Math.pow(0.5, 1 / 120);
  HorseMind.importDurableOpponentProfiles(
    rows.map((r) => {
      const l = (1 - Math.pow(d, r.hands)) / (1 - d);
      return {
        user_id: user,
        variant: 'nlh',
        mode: 'cash',
        size: r.size,
        observed_hands: r.hands,
        initialized: true,
        counters: {
          ...freshExploitCounters(),
          hands: Math.min(r.hands, 40),
          vpip: Math.min(r.hands, 40) * r.vpip,
        },
        long_counters: { lHands: l, lVpip: l * r.vpip, lPfr: 0 },
      } as never;
    })
  );
}
