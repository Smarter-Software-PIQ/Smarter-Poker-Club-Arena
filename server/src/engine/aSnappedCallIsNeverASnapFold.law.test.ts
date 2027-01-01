/**
 * LAW: A SNAPPED CALL THAT THE SECOND LOOK TURNS INTO A FOLD IS NOT A SNAP FOLD (owner 2026-08-28 "never snap fold",
 * 2026-12-28 "snap calling"). Driven through the real ServerTableEngine.scheduleHorseAction and a real HandController
 * with a fake clock; only the worker bridge is scripted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workerBridge = vi.hoisted(() => ({
  decideFast: vi.fn(),
  decideDeep: vi.fn(),
  commitDecisionEffects: vi.fn(async () => undefined),
  runWithDispatchBarrier: vi.fn(<T>(fn: () => T): T => fn()),
}));

vi.mock('./horseDecision/index.js', async () => ({
  ...(await vi.importActual<typeof import('./horseDecision/index.js')>('./horseDecision/index.js')),
  getLiveHorseDecisionWorker: () => workerBridge,
}));

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw new Error('Unexpected database query in unit test');
    }),
    rpc: vi.fn(() => {
      throw new Error('Unexpected database RPC in unit test');
    }),
  },
  maintenanceSupabase: {},
}));

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import type { ActionType, Card, CardRank, CardSuit, HandConfig, SeatPlayer } from '../types.js';
import type {
  DeepHorseDecisionResult,
  FastHorseDecisionResult,
  LiveHorseDecisionSnapshot,
} from './horseDecision/protocol.js';
import { HandController } from './HandController.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import {
  createHorseExecutionWitness,
  type HorseExecutionWitness,
} from './HorseExecutionWitness.js';
import { horsePlanBatchBindingFromRequest } from './HorsePlanHandIdentity.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] =>
  text.split(' ').map((s) => ({ rank: s[0] as CardRank, suit: SUITS[s[1]] }));

const TABLE_ID = 'fa100000-0000-4000-8000-000000000a44';

type Scenario = {
  fast: [ActionType, number];
  deep: [ActionType, number];
  deepDelayMs: number;
  /** The money pause of the table: begins at this moment of the turn and lasts a minute. */
  pauseAtMs?: number;
};

const owned: any[] = [];

describe('LAW: a snapped call is never followed by a snap fold at the real table', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 18, 0, 0) });
  });
  afterEach(() => {
    for (const engine of owned.splice(0)) {
      engine.running = false;
      engine.weeklyHandTimers.stop();
      engine.constructor.releaseCurrentEngine(engine.tableId, engine);
    }
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  /** The big blind with 2 chips behind, five all in or called for 30 in front: 2 to win 22 (8%). */
  async function playOneTurn(scenario: Scenario) {
    const seats = [1, 2, 3, 4, 5, 6].map((seat) => ({
      seat,
      user_id: `fa300000-0000-4000-8000-0000000000b${seat}`,
      username: `Horse ${seat}`,
      stack: seat === 3 ? 4 : 200,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    })) as SeatPlayer[];
    const hc = new HandController(
      {
        tableId: TABLE_ID,
        handNumber: 1,
        gameVariant: 'nlh',
        smallBlind: 1,
        bigBlind: 2,
        rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      } as HandConfig,
      seats,
      1
    );
    hc.start();
    expect(hc.performAction(4, 'raise', 30)).toBe(true);
    for (const seat of [5, 6, 1, 2]) expect(hc.performAction(seat, 'call')).toBe(true);
    (hc as any).state.players.find((p: SeatPlayer) => p.seat === 3)!.cards = cards('9c 4d');
    const st = hc.getState();
    expect(st.currentPlayerSeat).toBe(3);
    const hero = st.players.find((p) => p.seat === 3)!;
    const heroRow = {
      seat_number: 3,
      user_id: hero.user_id,
      username: hero.username,
      stack: hero.stack,
      is_horse: true,
      horse_profile: {},
    };
    const engine = new ServerTableEngine(TABLE_ID) as any;
    engine.running = true;
    engine.isCurrentEngine = () => true;
    engine.handCount = 1;
    engine.tableInfo = {
      action_time_seconds: 15,
      big_blind: 2,
      small_blind: 1,
      game_variant: 'nlh',
    };
    engine.seatedPlayers = [heroRow];
    engine.handController = hc;
    engine.disconnectEngine = {
      isSittingOut: () => false,
      recordPlayerActed: vi.fn(),
      pauseForWeeklyPayout: vi.fn(),
      resumeFromWeeklyPayout: vi.fn(),
    };
    engine.timeBankEngine = {
      isAutoActivateEnabled: () => false,
      isArmed: () => false,
      getPlayerBank: () => null,
      pauseForWeeklyPayout: vi.fn(),
      resumeFromWeeklyPayout: vi.fn(),
    };
    engine.getEngineLeaseAuthority = () => ({ verified: true, generation: '11' });
    engine.humansSeated = () => 0;
    engine.tableFormat = () => 'cash';
    engine.markProgress = vi.fn();
    if (scenario.pauseAtMs !== undefined) {
      expect(engine.claimProcessOwnership()).toBe(true);
      owned.push(engine);
      engine.weeklyPayoutStartedController = hc;
      engine.broadcastCurrentState = vi.fn(async () => {});
      engine.broadcastAllInEquity = vi.fn(async () => {});
    }
    engine.playerTurnStartTime = Date.now();
    engine.playerTurnDuration = 15;
    const answer = (snap: LiveHorseDecisionSnapshot, lane: 'fast' | 'deep') => {
      const [action, thinkTime] = scenario[lane];
      const requestId = lane === 'fast' ? 41 : 42;
      return {
        type: lane === 'fast' ? 'FAST_RESULT' : 'DEEP_RESULT',
        planIssueDisposition: 'no_effects',
        planBinding: horsePlanBatchBindingFromRequest({ ...snap, requestId }),
        requestId,
        generation: snap.generation,
        fence: snap.fence,
        decision: {
          action,
          thinkTime,
          executionWitness: createHorseExecutionWitness(
            snap,
            { action, thinkTime },
            { requestId, lane, computeMs: 2, governorScale: 1 }
          ),
        },
        rngBefore: 1,
        rngAfter: 2,
        computeMs: 2,
        governorScale: 1,
        effects: [],
      };
    };
    workerBridge.decideFast.mockImplementation(
      async (snap: LiveHorseDecisionSnapshot) =>
        answer(snap, 'fast') as unknown as FastHorseDecisionResult
    );
    workerBridge.decideDeep.mockImplementation(
      (snap: LiveHorseDecisionSnapshot) =>
        new Promise<DeepHorseDecisionResult>((resolve) =>
          setTimeout(
            () => resolve(answer(snap, 'deep') as unknown as DeepHorseDecisionResult),
            scenario.deepDelayMs
          )
        )
    );
    const startedAt = Date.now();
    const acted: Array<[string, number]> = [];
    const real = hc.performAction.bind(hc);
    vi.spyOn(hc, 'performAction').mockImplementation(((
      ...args: Parameters<typeof hc.performAction>
    ) => {
      if (args[0] === 3) acted.push([args[1], Date.now() - startedAt]);
      return real(...args);
    }) as typeof hc.performAction);
    engine.scheduleHorseAction(heroRow, 3, hero, st);
    if (scenario.pauseAtMs !== undefined) {
      await vi.advanceTimersByTimeAsync(scenario.pauseAtMs);
      expect(acted).toHaveLength(0);
      engine.pauseForWeeklyPayout('weekly');
      engine.engageWeeklyPayoutHandPause('weekly');
      expect(engine.weeklyHandPause.held()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      // Nothing acts while the table is paused, whichever answer is waiting.
      expect(acted).toHaveLength(0);
      engine.resumeFromWeeklyPayout('weekly');
    }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(workerBridge.decideDeep).toHaveBeenCalledTimes(1);
    expect(acted).toHaveLength(1);
    return { action: acted[0][0], atMs: acted[0][1] };
  }

  it('the snapped call acts at its own time', async () => {
    const r = await playOneTurn({ fast: ['call', 900], deep: ['call', 1000], deepDelayMs: 60 });
    expect(['call', 'all_in']).toContain(r.action);
    expect(r.atMs).toBeGreaterThanOrEqual(850);
    expect(r.atMs).toBeLessThanOrEqual(1000);
  });

  it('the second look folds it: the fold takes the time of a fold, whether it lands before or after the snap', async () => {
    for (const deepDelayMs of [60, 1500]) {
      vi.clearAllMocks();
      const r = await playOneTurn({ fast: ['call', 900], deep: ['fold', 3200], deepDelayMs });
      expect(r.action).toBe('fold');
      expect(r.atMs).toBeGreaterThanOrEqual(3150);
      expect(r.atMs).toBeLessThanOrEqual(3300);
    }
    vi.clearAllMocks();
    // A deep answer without a usable time: still never under the fold floor.
    const r = await playOneTurn({ fast: ['call', 900], deep: ['fold', 95_000], deepDelayMs: 60 });
    expect(r.action).toBe('fold');
    expect(r.atMs).toBeGreaterThanOrEqual(1250);
    expect(r.atMs).toBeLessThanOrEqual(6000);
  });

  it('the second look turns a long fold into the obvious call: it does not sit out the time of the fold', async () => {
    const r = await playOneTurn({ fast: ['fold', 9000], deep: ['call', 1100], deepDelayMs: 60 });
    expect(['call', 'all_in']).toContain(r.action);
    expect(r.atMs).toBeGreaterThanOrEqual(1050);
    expect(r.atMs).toBeLessThanOrEqual(1300);
  });

  it('the table is paused while a replaced answer waits: nothing acts in the pause, and the rest of the wait is kept', async () => {
    // The fold is known at 160 ms and due at 3.2 s; the pause begins at 1 s, after the snapped call's own time.
    const fold = await playOneTurn({
      fast: ['call', 900],
      deep: ['fold', 3200],
      deepDelayMs: 60,
      pauseAtMs: 1000,
    });
    expect(fold.action).toBe('fold');
    expect(fold.atMs).toBeGreaterThanOrEqual(63_100);
    expect(fold.atMs).toBeLessThanOrEqual(63_400);
  });

  it('the table is paused before the snap of a replaced fold is due: the call waits out the pause', async () => {
    // A long fold that became the obvious call, paused before the snap is due.
    const call = await playOneTurn({
      fast: ['fold', 9000],
      deep: ['call', 1100],
      deepDelayMs: 60,
      pauseAtMs: 700,
    });
    expect(['call', 'all_in']).toContain(call.action);
    expect(call.atMs).toBeGreaterThanOrEqual(61_050);
    expect(call.atMs).toBeLessThanOrEqual(61_400);
  });
});
