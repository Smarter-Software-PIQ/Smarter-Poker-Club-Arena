/**
 * LAW: A TOURNAMENT'S HORSES NEVER STAND BETWEEN A CASH TABLE AND ITS NEXT HAND (2026-12-31).
 *
 * The load is the one measured on the serving engine that evening: tournament
 * turns begin in bunches and each holds the one main thread for 8 ms. Driven
 * through the real ServerTableEngine.scheduleHorseAction on real hands; only
 * the decision worker is supplied, and it holds the thread as the real
 * preparation did.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandConfig, SeatPlayer } from '../types.js';

const worker = vi.hoisted(() => ({
  decideFast: vi.fn(),
  decideDeep: vi.fn(),
  commitDecisionEffects: vi.fn(async () => undefined),
  runWithDispatchBarrier: vi.fn(<T>(fn: () => T): T => fn()),
}));
vi.mock('./horseDecision/index.js', async () => ({
  ...(await vi.importActual<typeof import('./horseDecision/index.js')>('./horseDecision/index.js')),
  getLiveHorseDecisionWorker: () => worker,
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access');
    }),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC');
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { HandController } from './HandController.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { HorseLogic } from './HorseLogic.js';
import {
  TOURNAMENT_TURN_OVERDUE_MS,
  TOURNAMENT_TURN_OVERDUE_PASS_MS,
  TOURNAMENT_TURN_PASS_MS,
  TournamentHorseTurnLane,
  tournamentHorseTurnLane,
} from './tournamentHorseTurnLane.js';

const TURN_MS = 8;
const nextPass = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const holdTheThread = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* the thread is held, as the real preparation holds it */
  }
};
const engines: any[] = [];

function table(index: number, tournament: boolean) {
  const tableId = `fa300000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const players = [200, 200, 200].map((stack, i) => ({
    seat: i + 1,
    user_id: `fa4000${i}0-0000-4000-8000-${String(index).padStart(12, '0')}`,
    username: `Horse ${i + 1}`,
    stack,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  })) as SeatPlayer[];
  const hc = new HandController(
    {
      tableId,
      handNumber: 1,
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as HandConfig,
    players,
    1
  );
  hc.start();
  const state = hc.getState();
  const seat = state.currentPlayerSeat!;
  const actor = state.players.find((p) => p.seat === seat)!;
  const player = {
    seat_number: seat,
    user_id: actor.user_id,
    username: actor.username,
    stack: actor.stack,
    is_horse: true,
    horse_profile: {},
  };
  const engine = new ServerTableEngine(tableId) as any;
  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.handCount = 1;
  engine.tableInfo = {
    action_time_seconds: 15,
    big_blind: 2,
    small_blind: 1,
    game_variant: 'nlh',
  };
  engine.seatedPlayers = [player];
  engine.handController = hc;
  engine.disconnectEngine = { isSittingOut: () => false, recordPlayerActed: vi.fn() };
  engine.timeBankEngine = {
    isAutoActivateEnabled: () => true,
    isArmed: () => false,
    getPlayerBank: () => null,
  };
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation: '9' });
  engine.humansSeated = () => 0;
  engine.tableFormat = () => (tournament ? 'tournament' : 'cash');
  engine.isTournamentTable = () => tournament;
  engine.horseTournamentContext = () => ({});
  engine.markProgress = vi.fn();
  engines.push(engine);
  return {
    engine,
    tableId,
    begin: () => engine.scheduleHorseAction(player, seat, actor, state),
  };
}
const decidedTables = (): string[] =>
  worker.decideFast.mock.calls.map(([snapshot]) => String(snapshot.fence).split(':')[0]!);

beforeEach(() => {
  vi.clearAllMocks();
  worker.decideFast.mockImplementation(() => {
    holdTheThread(TURN_MS);
    return new Promise(() => undefined);
  });
});
afterEach(async () => {
  for (const engine of engines.splice(0)) engine.cancelHorseDecisionWork();
  while (tournamentHorseTurnLane.waitingCount() > 0 || !tournamentHorseTurnLane.hasRoomNow())
    await nextPass();
  vi.restoreAllMocks();
});

describe('a cash table beside a bunch of tournament turns', () => {
  it('reads each of its answers within one tournament turn, and every tournament turn is decided', async () => {
    const tournaments = Array.from({ length: 40 }, (_, i) => table(i + 1, true));
    // One bunch of database answers begins all forty turns in one pass.
    for (const t of tournaments) void Promise.resolve().then(t.begin);

    // The cash table needs ten answers, one after another, to deal its next hand.
    const turnsBetweenAnswers: number[] = [];
    let seen = 0;
    for (let answer = 0; answer < 10; answer++) {
      await nextPass();
      turnsBetweenAnswers.push(worker.decideFast.mock.calls.length - seen);
      seen = worker.decideFast.mock.calls.length;
    }
    expect(Math.max(...turnsBetweenAnswers)).toBeLessThanOrEqual(1);

    // The rest of the work is owed, and done in order.
    for (let pass = 0; pass < 60 && worker.decideFast.mock.calls.length < 40; pass++)
      await nextPass();
    expect(decidedTables()).toEqual(tournaments.map((t) => t.tableId));
  });

  it('a cash Horse never waits behind them', async () => {
    const tournaments = Array.from({ length: 6 }, (_, i) => table(i + 1, true));
    const cash = table(99, false);
    for (const t of tournaments) t.begin();
    expect(tournamentHorseTurnLane.waitingCount()).toBe(5);
    cash.begin();
    expect(decidedTables()).toEqual([tournaments[0]!.tableId, cash.tableId]);
  });

  it('a lone tournament turn is prepared at once', () => {
    const only = table(1, true);
    only.begin();
    expect(decidedTables()).toEqual([only.tableId]);
  });
});

describe('a turn that waits', () => {
  it('spends its wait inside its think time', async () => {
    vi.spyOn(HorseLogic, 'releaseTimeMs').mockReturnValue(2_000);
    worker.decideFast.mockImplementation(async (snapshot: any) => {
      holdTheThread(60);
      return {
        type: 'FAST_RESULT',
        requestId: 1,
        planBinding: null,
        generation: snapshot.generation,
        fence: snapshot.fence,
        decision: { action: 'fold', thinkTime: 2_000 },
        rngBefore: 0,
        rngAfter: 0,
        computeMs: 1,
        governorScale: 1,
        effects: [],
      };
    });
    const tournaments = Array.from({ length: 6 }, (_, i) => table(i + 1, true));
    const last = tournaments[5]!;
    const delays: number[] = [];
    const arm = last.engine.setHandTimeout.bind(last.engine);
    last.engine.setHandTimeout = (run: () => void, ms: number) => {
      delays.push(ms);
      return arm(run, ms);
    };
    for (const t of tournaments) t.begin();
    while (worker.decideFast.mock.calls.length < 6) await nextPass();
    await nextPass();
    // The first turn was over before it began; four turns of 60 ms were ahead of it and its own took 60.
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeLessThanOrEqual(2_000 - 295);
  });

  it('is pending for the watchdogs, and is dropped when its turn is cancelled', async () => {
    const [first, second, third] = [table(1, true), table(2, true), table(3, true)];
    first.begin();
    second.begin();
    third.begin();
    expect(second.engine.horseDecisionAbortController).not.toBeNull();
    second.engine.cancelHorseDecisionWork();
    for (let pass = 0; pass < 6; pass++) await nextPass();
    expect(decidedTables()).toEqual([first.tableId, third.tableId]);
  });

  it('never acts for a hand, a seat or a player that is not there any more', async () => {
    const first = table(1, true);
    const replaced = table(2, true);
    const moved = table(3, true);
    const taken = table(4, true);
    for (const t of [first, replaced, moved, taken]) t.begin();
    replaced.engine.handCount = 2;
    expect(
      moved.engine.handController.performAction(
        moved.engine.handController.getState().currentPlayerSeat,
        'fold'
      )
    ).toBe(true);
    taken.engine.isOwnClientControlling = () => true;
    for (let pass = 0; pass < 8; pass++) await nextPass();
    expect(decidedTables()).toEqual([first.tableId]);
    for (const t of [replaced, moved, taken])
      expect(t.engine.horseDecisionAbortController).toBeNull();
  });
});

describe('tournaments keep their share', () => {
  function lane() {
    let now = 0;
    const passes: Array<() => void> = [];
    const errors: unknown[] = [];
    const subject = new TournamentHorseTurnLane({
      clock: () => now,
      nextPass: (run) => void passes.push(run),
      onError: (error) => void errors.push(error),
    });
    return {
      subject,
      errors,
      work: (ms: number) => () => {
        now += ms;
      },
      later: (ms: number) => {
        now += ms;
      },
      pass: () => passes.shift()?.(),
    };
  }
  const live = () => new AbortController().signal;

  it('at least one turn in every pass, however long it takes', () => {
    const { subject, work, pass } = lane();
    for (let i = 0; i < 3; i++) subject.wait(live(), work(TOURNAMENT_TURN_PASS_MS * 5));
    for (const left of [2, 1, 0]) {
      pass();
      expect(subject.waitingCount()).toBe(left);
    }
  });

  it('a larger share once the oldest has waited a second, and only until then', () => {
    const { subject, work, later, pass } = lane();
    for (let i = 0; i < 9; i++) subject.wait(live(), work(TURN_MS));
    pass();
    expect(subject.waitingCount()).toBe(8);
    later(TOURNAMENT_TURN_OVERDUE_MS);
    pass();
    expect(subject.waitingCount()).toBe(8 - TOURNAMENT_TURN_OVERDUE_PASS_MS / TURN_MS);
    for (let i = 0; i < 4; i++) pass();
    expect(subject.waitingCount()).toBe(0);
  });

  it('one table that throws costs nobody behind it', () => {
    const { subject, work, errors, pass } = lane();
    const broken = new Error('broken table');
    subject.wait(live(), () => {
      throw broken;
    });
    subject.wait(live(), work(1));
    pass();
    expect(subject.waitingCount()).toBe(0);
    expect(errors).toEqual([broken]);
  });

  it('a turn runs in its own async context', async () => {
    const context = new AsyncLocalStorage<string>();
    const subject = new TournamentHorseTurnLane();
    const seen: Array<string | undefined> = [];
    for (const name of ['a', 'b'])
      context.run(name, () => subject.wait(live(), () => void seen.push(context.getStore())));
    while (subject.waitingCount() > 0) await nextPass();
    expect(seen).toEqual(['a', 'b']);
  });
});
