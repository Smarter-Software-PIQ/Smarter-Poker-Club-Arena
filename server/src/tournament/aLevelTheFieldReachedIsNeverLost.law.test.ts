/**
 * LAW: A LEVEL THE FIELD REACHED IS NEVER LOST (Nightly 35K, December 30 2026).
 *
 * While the event was being handed from successor to successor, the engine log
 * read `Level 11: 1000/2000`, then `Resumed - 81 tables, level 10`, then
 * `level_started_at persist failed: Error: supabase_timeout`.
 *
 *  - Level 11 was never reached. The line was written before the publication
 *    was sent; the publication, at the priority of a background sweep, timed
 *    out in the event's own queue; the row, the tables and the players stayed
 *    on level 10. The line is now written only once the level is committed,
 *    and the publication goes ahead of the sweeps.
 *  - The level clock a successor armed was written once and never again, so a
 *    failed write left the row on the previous generation's clock. It is now
 *    sent again until it is saved, at the same priority, and dropped only
 *    when it is no longer the clock this manager runs on.
 *
 * No level length changes: both rules are about saving what was decided.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';
import {
  classifyEventDbPriority,
  getEventDbPriorityOverride,
} from '../services/supabase/eventDatabaseBulkhead.js';

const brainContext = vi.hoisted(() => ({ refreshAfterClockCommit: vi.fn() }));
vi.mock('../services/TournamentBrainContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/TournamentBrainContext.js')>()),
  refreshTournamentBrainContextAfterClockCommit: brainContext.refreshAfterClockCommit,
}));

let TournamentManagerBase: (typeof import('./TournamentManagerBase.js'))['TournamentManagerBase'];
let supabase: (typeof import('../services/supabase.js'))['supabase'];
let tableStateHub: (typeof import('../transport/TableStateHub.js'))['tableStateHub'];

beforeAll(async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-placeholder-key';
  ({ TournamentManagerBase } = await import('./TournamentManagerBase.js'));
  ({ supabase } = await import('../services/supabase.js'));
  ({ tableStateHub } = await import('../transport/TableStateHub.js'));
});

let logs: string[];
beforeEach(() => {
  setMaintenanceFrozen(false);
  brainContext.refreshAfterClockCommit.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-31T02:50:00.000Z'));
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, 'warn').mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(tableStateHub, 'emitEvent').mockImplementation(() => {});
});
afterEach(() => {
  setMaintenanceFrozen(false);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const structure = Array.from({ length: 14 }, (_, i) => ({
  smallBlind: 100 * (i + 1),
  bigBlind: 200 * (i + 1),
  durationMinutes: 8,
}));
structure[11] = { smallBlind: 1000, bigBlind: 2000, durationMinutes: 8 };

type Timer = { callback: () => unknown; delay: number };

function world() {
  const row: Record<string, any> = {
    id: '8dc7e413-0000-4000-8000-000000000001',
    status: 'RUNNING',
    current_level: 10,
    level_started_at: '2026-12-31T02:40:00.000Z',
    blind_structure: structure,
    prize_pool_finalized: true,
  };
  const timers: Timer[] = [];
  const state: any = Object.assign(Object.create(TournamentManagerBase.prototype), {
    tournamentId: row.id,
    tournamentLeaseGeneration: 'successor-generation',
    tournamentCache: structuredClone(row),
    running: true,
    currentLevel: 10,
    onBreak: false,
    addOnBreakActive: false,
    blindTimer: null,
    blindTimerStartedAt: 0,
    lastObservedHandCompletedAtMs: Date.now(),
    tableEngines: new Map([['table-one', {}]]),
    lifecycleEpoch: { current: () => 1, isCurrent: () => state.running },
    lifecycleIsCurrent: () => state.running,
    reconcileTournamentEntryWindow: vi.fn().mockResolvedValue(undefined),
    requestUrgentEliminationSweepAfter: vi.fn(),
    broadcast: vi.fn().mockResolvedValue(undefined),
    trackLifecycleJob: (promise: Promise<unknown>) => promise,
    setLifecycleTimeout: (callback: () => unknown, delay: number) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearLifecycleTimeout: (timer: Timer) => {
      const at = timers.indexOf(timer);
      if (at >= 0) timers.splice(at, 1);
    },
  });
  /** Each anchor write: what it carried, the priority it was sent at, and its fate. */
  const anchorWrites: Array<{ anchor: string; priority: string | undefined; saved: boolean }> = [];
  let failing = 0;
  vi.spyOn(supabase, 'from').mockReturnValue({
    update: (patch: Record<string, unknown>) => {
      const filters: Array<[string, unknown]> = [];
      const builder: any = {
        eq(column: string, value: unknown) {
          filters.push([column, value]);
          return builder;
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          const fail = failing > 0;
          if (fail) failing--;
          const matches = filters.every(([column, value]) => row[column] === value);
          if (!fail && matches) Object.assign(row, patch);
          anchorWrites.push({
            anchor: String(patch.level_started_at),
            priority: getEventDbPriorityOverride(),
            saved: !fail && matches,
          });
          return Promise.resolve(
            fail ? { error: { message: 'Error: supabase_timeout' } } : { error: null }
          ).then(resolve, reject);
        },
      };
      return builder;
    },
  } as never);
  return {
    row,
    state,
    timers,
    anchorWrites,
    failNext: (n: number) => {
      failing = n;
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the level clock a field is playing on is saved, not tried once', () => {
  it('sends a failed anchor again until it is saved, at high priority', async () => {
    const w = world();
    w.failNext(3);
    // The successor resumes level 10 with five minutes of it left.
    w.state.startBlindTimer(structure, 5 * 60_000);
    const anchor = new Date(w.state.blindTimerStartedAt).toISOString();
    await settle();
    expect(w.anchorWrites).toEqual([{ anchor, priority: 'high', saved: false }]);
    expect(w.row.level_started_at).toBe('2026-12-31T02:40:00.000Z');

    const delays: number[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const retry = w.timers.find((timer) => timer !== w.state.blindTimer)!;
      expect(retry).toBeDefined();
      delays.push(retry.delay);
      w.timers.splice(w.timers.indexOf(retry), 1);
      retry.callback();
      await settle();
    }
    expect(delays).toEqual([1000, 2000, 4000]);
    expect(w.anchorWrites).toHaveLength(4);
    expect(w.anchorWrites.every((write) => write.anchor === anchor)).toBe(true);
    expect(w.anchorWrites.every((write) => write.priority === 'high')).toBe(true);
    expect(w.anchorWrites.at(-1)!.saved).toBe(true);
    // Saved: the row carries this generation's clock and nothing tries again.
    expect(w.row.level_started_at).toBe(anchor);
    expect(w.timers.filter((timer) => timer !== w.state.blindTimer)).toHaveLength(0);
    expect(brainContext.refreshAfterClockCommit).toHaveBeenCalledTimes(1);
    expect(logs.filter((line) => line.includes('level_started_at persist failed'))).toHaveLength(3);
  });

  it('never waits longer than the cap between two attempts', async () => {
    const w = world();
    w.failNext(40);
    w.state.startBlindTimer(structure, 5 * 60_000);
    await settle();
    let longest = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const retry = w.timers.find((timer) => timer !== w.state.blindTimer)!;
      longest = Math.max(longest, retry.delay);
      w.timers.splice(w.timers.indexOf(retry), 1);
      retry.callback();
      await settle();
    }
    expect(longest).toBe(TournamentManagerBase.LEVEL_ANCHOR_PERSIST_RETRY_MAX_MS);
    expect(w.anchorWrites).toHaveLength(13);
  });

  it.each([
    ['the level moved on', (state: any) => void (state.currentLevel = 11)],
    ['the clock was re-anchored', (state: any) => void (state.blindTimerStartedAt += 60_000)],
    ['a break took the clock', (state: any) => void (state.onBreak = true)],
    ['the maintenance freeze took the clock', () => setMaintenanceFrozen(true)],
    [
      'a thaw moved the saved anchor',
      (state: any) => void (state.blindClockNeedsThawResync = true),
    ],
    ['the manager stopped', (state: any) => void (state.running = false)],
  ])('drops a retry once %s', async (_why, change) => {
    const w = world();
    w.failNext(5);
    w.state.startBlindTimer(structure, 5 * 60_000);
    await settle();
    const retry = w.timers.find((timer) => timer !== w.state.blindTimer)!;
    w.timers.splice(w.timers.indexOf(retry), 1);
    change(w.state);
    retry.callback();
    await settle();
    // No second write: an older anchor must never land on a newer clock.
    expect(w.anchorWrites).toHaveLength(1);
    expect(w.timers.filter((timer) => timer !== w.state.blindTimer)).toHaveLength(0);
  });

  it('a newer arm replaces the retry of an older anchor', async () => {
    const w = world();
    w.failNext(1);
    w.state.startBlindTimer(structure, 5 * 60_000);
    await settle();
    vi.setSystemTime(new Date('2026-12-31T02:51:00.000Z'));
    w.state.startBlindTimer(structure, 8 * 60_000);
    await settle();
    const anchor = new Date(w.state.blindTimerStartedAt).toISOString();
    expect(w.anchorWrites.at(-1)).toEqual({ anchor, priority: 'high', saved: true });
    expect(w.timers.filter((timer) => timer !== w.state.blindTimer)).toHaveLength(0);
    expect(w.row.level_started_at).toBe(anchor);
  });
});

describe('a level is announced once it is committed', () => {
  const announced = () => logs.filter((line) => /\] Level 11: 1000\/2000/.test(line));

  it('does not say "Level 11" while its publication has not committed', async () => {
    const w = world();
    w.state.blindTimerStartedAt = Date.now() - 8 * 60_000;
    w.state.lastObservedHandCompletedAtMs = Date.now();
    const rpc = vi
      .spyOn(supabase as unknown as { rpc: (name: string, args: any) => Promise<any> }, 'rpc')
      .mockResolvedValue({ data: null, error: { message: 'supabase_timeout' } } as never);
    await w.state.advanceBlindLevel(structure);
    expect(rpc).toHaveBeenCalledWith(
      'fn_publish_tournament_blind_level',
      expect.objectContaining({ p_previous_level: 10, p_next_level: 11 })
    );
    expect(w.state.currentLevel).toBe(10);
    expect(announced()).toHaveLength(0);
    expect(logs.some((line) => line.includes('Level 11 is due - publishing 1000/2000'))).toBe(true);
    // Still owed: the publication is retried a second later.
    expect(w.state.pendingBlindTransition?.nextLevel).toBe(11);
    expect(w.state.blindTimer?.delay).toBe(1000);
  });

  it('says it once the row, the tables and the clock carry it', async () => {
    const w = world();
    w.state.blindTimerStartedAt = Date.now() - 8 * 60_000;
    vi.spyOn(
      supabase as unknown as { rpc: (name: string, args: any) => Promise<any> },
      'rpc'
    ).mockImplementation(async (_name: string, args: any) => {
      Object.assign(w.row, {
        current_level: args.p_next_level,
        level_started_at: new Date().toISOString(),
      });
      return {
        data: {
          ok: true,
          tournament_id: w.row.id,
          current_level: args.p_next_level,
          level_started_at: w.row.level_started_at,
          blind_level_state: {
            index: args.p_next_level,
            small_blind: args.p_small_blind,
            big_blind: args.p_big_blind,
            ante: args.p_ante,
          },
        },
        error: null,
      } as never;
    });
    await w.state.advanceBlindLevel(structure);
    expect(w.state.currentLevel).toBe(11);
    expect(announced()).toHaveLength(1);
  });

  it('publishes the level ahead of the sweeps it used to wait behind', () => {
    expect(
      classifyEventDbPriority('https://db.example/rest/v1/rpc/fn_publish_tournament_blind_level')
    ).toBe('high');
  });
});
