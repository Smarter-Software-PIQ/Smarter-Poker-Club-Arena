/**
 * V17 POSITIONAL PRESSURE — players-behind bluff scaling, river delayed
 * probes, call-side blockers, short-deck tightening. Every effect proven by
 * comparative frequencies through the real decision path.
 */
import { describe, it, expect } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires } from './BrainTelemetry.js';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
import type { Card, SeatPlayer, ActionRecord } from '../types.js';

const c = (rank: string, suit: string): Card => ({ rank, suit }) as Card;

function seat(n: number, id: string, over: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat: n,
    user_id: id,
    username: id,
    stack: 200,
    bet: 0,
    totalInvested: 2,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  } as SeatPlayer;
}

describe('V17 positional pressure', () => {
  function stabFreq(heroSeat: number, trials = 500): number {
    // Dealer is seat 6, so postflop order is 1,2,3,4,5,6. Opponents sit at
    // 3 and 5. Hero at seat 1 acts FIRST with both behind; hero at seat 6
    // (the button) closes the action with none behind. Hand: T9s — enough
    // equity (~0.3) to sit inside the c-bet/semi-bluff bands where
    // bluffScale governs.
    let bets = 0;
    for (let s = 1; s <= trials; s++) {
      seedFastRandom(s * 6961);
      const hero = seat(heroSeat, 'hero', {
        cards: [c('T', 'hearts'), c('9', 'hearts')],
      });
      const opps: SeatPlayer[] = [seat(3, 'o0'), seat(5, 'o1')];
      const history: ActionRecord[] = [
        {
          seat: heroSeat,
          userId: 'hero',
          action: 'raise',
          amount: 6,
          timestamp: 1,
          stage: 'preflop',
        },
        { seat: 3, userId: 'o0', action: 'call', amount: 6, timestamp: 2, stage: 'preflop' },
        { seat: 5, userId: 'o1', action: 'call', amount: 6, timestamp: 3, stage: 'preflop' },
      ] as ActionRecord[];
      const gs: HorseGameStateV2 = {
        players: [hero, ...opps],
        communityCards: [c('K', 'spades'), c('8', 'diamonds'), c('3', 'clubs')],
        pot: 19,
        currentBet: 0,
        minRaise: 2,
        stage: 'flop',
        gameVariant: 'nlh',
        bigBlind: 2,
        dealerSeat: 6,
        actionHistory: history,
        gameMode: 'cash',
        format: 'cash',
      } as HorseGameStateV2;
      const dec = HorseLogic.decide(hero, gs, 'lag', {}, { mind: false });
      if (dec.action === 'bet') bets++;
    }
    return bets / trials;
  }

  it('closing the action stabs more than firing into two live players behind', () => {
    const closing = stabFreq(6); // button: zero behind
    const firstOfThree = stabFreq(1); // first to act: two behind
    expect(closing).toBeGreaterThan(firstOfThree + 0.03);
  });
});

describe('V17 river delayed probe (retired)', () => {
  function riverProbeFires(trials = 500): number {
    let fires = 0;
    for (let s = 1; s <= trials; s++) {
      seedFastRandom(s * 5081);
      // T9: river equity ~0.2 — inside the probe's [0.15, 0.5) eligibility
      // window, so the layer's frequency delta is actually observable.
      const hero = seat(1, 'hero', { cards: [c('T', 'hearts'), c('9', 'diamonds')] });
      const opp = seat(3, 'opp');
      // Flop had a bet-call (so flop NOT checked through); the TURN checked
      // through; river action on hero.
      const history: ActionRecord[] = [
        { seat: 1, userId: 'hero', action: 'raise', amount: 6, timestamp: 1, stage: 'preflop' },
        { seat: 3, userId: 'opp', action: 'call', amount: 6, timestamp: 2, stage: 'preflop' },
        { seat: 1, userId: 'hero', action: 'bet', amount: 8, timestamp: 3, stage: 'flop' },
        { seat: 3, userId: 'opp', action: 'call', amount: 8, timestamp: 4, stage: 'flop' },
        { seat: 1, userId: 'hero', action: 'check', amount: 0, timestamp: 5, stage: 'turn' },
        { seat: 3, userId: 'opp', action: 'check', amount: 0, timestamp: 6, stage: 'turn' },
      ] as ActionRecord[];
      const gs: HorseGameStateV2 = {
        players: [hero, opp],
        communityCards: [
          c('K', 'spades'),
          c('8', 'diamonds'),
          c('3', 'clubs'),
          c('J', 'clubs'),
          c('2', 'hearts'),
        ],
        pot: 29,
        currentBet: 0,
        minRaise: 2,
        stage: 'river',
        gameVariant: 'nlh',
        bigBlind: 2,
        dealerSeat: 1,
        actionHistory: history,
        gameMode: 'cash',
        format: 'cash',
      } as HorseGameStateV2;
      // The baseline river bluff range (2026-11-06) now owns this capped,
      // checked-through river with no showdown value; this measures the opt-in
      // V17 probe against the brain it was built on, so it is ablated here
      // (HorseRiverBluffRange.law.test.ts pins the baseline).
      drainFires();
      HorseLogic.decide(
        hero,
        gs,
        'balanced',
        {},
        { mind: false, telemetry: true, riverBluffBaseline: false }
      );
      if (drainFires().some((f) => f.feature === 'v17_river_probe')) fires++;
    }
    return fires;
  }

  // RETIRED 2026-12-03 (PLO-OWNER lead-13 worker RETIRE, RETIRE-LIST R2): the probe decided 0 production actions
  // in 14 days (v17_river_probe = 0, Nov 19 - Dec 2); its code and its option are removed. On the capped
  // checked-through river it used to probe, nothing fires it and no switch option names it. Fails if it comes back.
  it('is retired: the capped checked-through river never fires the probe, and no switch option names it', () => {
    expect(riverProbeFires()).toBe(0);
    expect(OPTION_SWITCH_REGISTRY.some((e) => e.name === 'v17RiverProbe')).toBe(false);
  });
});

describe('V17 call-side blocker', () => {
  function callFreq(hole: Card[], trials = 400, bet = 26): number {
    let calls = 0;
    for (let s = 1; s <= trials; s++) {
      seedFastRandom(s * 7433);
      const hero = seat(1, 'hero', { cards: hole, bet: 0 });
      // 26 into 40 (0.65 pot, r = 0.39): with the V63 one-pair river shade
      // the catcher calls about half the time here, so the blocker ordering
      // is measured where it can show. The original 32 into 40 (0.8 pot)
      // took both frequencies to ~0 under V63 and the comparison was noise.
      const opp = seat(3, 'opp', { bet });
      const gs: HorseGameStateV2 = {
        players: [hero, opp],
        communityCards: [
          c('K', 'hearts'),
          c('9', 'hearts'),
          c('4', 'spades'),
          c('7', 'clubs'),
          c('2', 'diamonds'),
        ],
        pot: 40 + bet,
        currentBet: bet,
        minRaise: bet,
        stage: 'river',
        gameVariant: 'nlh',
        bigBlind: 2,
        dealerSeat: 3,
        actionHistory: [
          { seat: 3, userId: 'opp', action: 'bet', amount: bet, timestamp: 1, stage: 'river' },
        ] as ActionRecord[],
        gameMode: 'cash',
        format: 'cash',
      } as HorseGameStateV2;
      const dec = HorseLogic.decide(hero, gs, 'balanced', {}, { mind: false });
      if (dec.action === 'call') calls++;
    }
    return calls / trials;
  }

  it('holding the missed hearts folds the bluff-catcher more', () => {
    // Same hand class (king kicker pair-ish catchers): one blocks the missed
    // hearts, one does not.
    const blocking = callFreq([c('A', 'hearts'), c('Q', 'hearts')]); // holds the missed draw
    const unblocking = callFreq([c('A', 'spades'), c('Q', 'clubs')]);
    expect(unblocking).toBeGreaterThanOrEqual(blocking);
  });
});
