/**
 * Spots for the cash preflop all-in laws (cashjam24, 2026-12-22): a No Limit Hold'em cash hand, 3 or more dealt in (or
 * two), where the Horse is last to act against one all-in player, in every role of the jam, with a chosen price. All cards
 * and chips are made up; the shape is the one of the audited folds of Dec 15 - Dec 21.
 */
import type { HorseGameStateV2 } from './HorseLogic.js';
import type { ActionRecord, Card, SeatPlayer } from '../types.js';
import { HorseMind } from './HorseMind.js';
import { freshExploitCounters } from './HorseOpponentExploit.js';
import { cards } from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

export { cards };
export const BB = 2;
export type SpotRole = 'open' | 'rejam' | 'over3' | 'fiveBet';
export interface CashJamSpot {
  role: SpotRole;
  hero: string;
  /** Players dealt in (2 to 9). */
  dealt?: number;
  /** The jammer's chips at the start of the hand, big blinds. */
  jamBB?: number;
  /** The Horse's chips at the start of the hand, big blinds. */
  heroBB?: number;
  /** Chips folded players left behind, big blinds (moves the price and nothing else). */
  deadBB?: number;
  /** A third player still in: calls the jam, or still has to act. */
  third?: 'called' | 'behind';
  raked?: boolean;
}
export const idOf = (seat: number) =>
  `00000000-0000-4000-8a00-0000000000${String(seat).padStart(2, '0')}`;
export const HERO = 1;
export const JAMMER = 2;

/** The decision request at the Horse's turn. Seat 1 is the Horse, seat 2 the all-in player; the rest folded. */
export function cashJamSpot(s: CashJamSpot): { gs: HorseGameStateV2; player: SeatPlayer } {
  const dealt = s.dealt ?? 8;
  const jam = (s.jamBB ?? 50) * BB;
  const heroChips = (s.heroBB ?? 100) * BB;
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
    if (action !== 'fold') put[seat] = action === 'call' ? (put[seat] ?? 0) + amount : amount;
  };
  put[HERO] = s.role === 'open' ? BB : 0;
  for (let seat = 3; seat <= dealt; seat++) if (!(seat === 3 && s.third)) act(seat, 'fold', 0);
  if (s.role === 'rejam') act(HERO, 'raise', 3 * BB, true);
  if (s.role === 'over3') {
    act(JAMMER, 'raise', 3 * BB, true);
    act(HERO, 'raise', 10 * BB, true);
  }
  if (s.role === 'fiveBet') {
    act(HERO, 'raise', 3 * BB, true);
    act(JAMMER, 'raise', 9 * BB, true);
    act(HERO, 'raise', 22 * BB, true);
  }
  act(JAMMER, 'all_in', jam, true);
  if (s.third === 'called') act(3, 'call', jam);
  const deadSeat = dealt >= 3 ? dealt : 0;
  if (deadSeat && s.deadBB) put[deadSeat] = s.deadBB * BB;
  const chips = (seat: number) =>
    seat === HERO ? heroChips : seat === JAMMER ? jam : Math.max(300, jam + 100);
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
      is_all_in: seat === JAMMER,
      is_sitting_out: false,
      is_horse: seat === HERO,
    } as unknown as SeatPlayer;
  });
  const hero = players[0];
  const pot = players.reduce((n, p) => n + p.totalInvested, 0);
  const toCall = Math.min(jam - hero.bet, hero.stack);
  const gs = {
    stateSchemaVersion: 1,
    players,
    communityCards: [],
    boardCount: 1,
    bombPot: false,
    allInOrFold: false,
    pot,
    currentBet: jam,
    toCall,
    minRaiseTo: null,
    maxRaiseTo: null,
    legalActions: hero.stack <= jam - hero.bet ? ['fold', 'all_in'] : ['fold', 'call'],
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

/** Gives the all-in player a stored public profile: straight hands at a VPIP, per ring size. */
export function setPublicVpip(
  rows: ReadonlyArray<{ size: 'full' | 'short' | 'hu'; hands: number; vpip: number }>,
  user = idOf(JAMMER)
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
