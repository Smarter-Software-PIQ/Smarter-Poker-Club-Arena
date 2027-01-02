import React from 'react';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  fromHandler: vi.fn(),
  rpcHandler: vi.fn(),
  standingsListeners: new Map<string, Set<() => void>>(),
  standingsStop: vi.fn(),
  busListeners: new Map<string, Set<(event: { payload: any }) => void>>(),
  broadcastOptions: null as any,
  user: { id: 'hero-1' } as { id: string } | null,
  hudTournamentAnswer: vi.fn(),
  hudStandingsAnswer: vi.fn(),
  engineListeners: new Set<(status: string) => void>(),
  engineStatus: 'connected',
  now: Date.UTC(2026, 11, 16, 12, 0, 0),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: any[]) => fx.fromHandler(...args),
    rpc: (...args: any[]) => fx.rpcHandler(...args),
    getChannels: () => [],
  },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (event: string, cb: (payload: any) => void) => {
      const set = fx.busListeners.get(event) ?? new Set();
      set.add(cb);
      fx.busListeners.set(event, set);
      return () => set.delete(cb);
    },
    emit: (event: string, payload: any) => {
      for (const cb of [...(fx.busListeners.get(event) ?? [])]) {
        cb({ payload });
      }
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/utils/serverClock', () => ({
  serverNow: () => fx.now,
}));

vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (tournamentId: string, cb: () => void) => {
    const set = fx.standingsListeners.get(tournamentId) ?? new Set();
    set.add(cb);
    fx.standingsListeners.set(tournamentId, set);
    return () => {
      set.delete(cb);
      fx.standingsStop(tournamentId);
    };
  },
}));

vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (opts: any) => {
    fx.broadcastOptions = opts;
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fx.user }),
}));

vi.mock('../../src/hooks/useTournamentHandForHand', () => ({
  useTournamentHandForHand: () => false,
}));

vi.mock('../../src/components/tournament/details/useSatelliteAwardPlan', () => ({
  satelliteBubbleLine: () => '',
  satellitePlanMoney: () => () => '',
  useSatellitePlanFor: () => ({ plan: null }),
}));

vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: (...args: any[]) => fx.hudStandingsAnswer(...args),
}));

vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    getStatus: () => fx.engineStatus,
    onStatusChange: (cb: (status: string) => void) => {
      fx.engineListeners.add(cb);
      return () => fx.engineListeners.delete(cb);
    },
  },
}));

vi.mock('../../src/services/TournamentService', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/TournamentService')>(
    '../../src/services/TournamentService'
  );
  return {
    ...actual,
    tournamentService: Object.assign(
      Object.create(Object.getPrototypeOf(actual.tournamentService)),
      actual.tournamentService,
      {
        getTournament: (...args: any[]) => fx.hudTournamentAnswer(...args),
      }
    ),
  };
});

import {
  achievementService,
  __resetAchievementSessionCacheForTests,
} from '../../src/services/AchievementService';
import { achievementTriggerService } from '../../src/services/AchievementTriggerService';
import {
  TournamentHUD,
  __resetTournamentHudCacheForTests,
} from '../../src/components/tournament/TournamentHUD';
import { useTournamentAddOnBreak } from '../../src/hooks/useTournamentAddOnBreak';
import { useServerCashSessionProfit } from '../../src/hooks/useServerCashSessionProfit';
import { useSeatedProfileSync } from '../../src/hooks/useSeatedProfileSync';
import { useTableTournament } from '../../src/hooks/useTableTournament';
import { setOwnTurnActive, __resetActionLaneForTests } from '../../src/lib/actionLane';

const STRUCTURE = JSON.stringify([
  { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 10 },
  { level: 2, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 10 },
]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });
  fx.now = Date.now();
  fx.fromHandler.mockReset();
  fx.rpcHandler.mockReset();
  fx.standingsListeners.clear();
  fx.standingsStop.mockClear();
  fx.busListeners.clear();
  fx.broadcastOptions = null;
  fx.user = { id: 'hero-1' };
  fx.hudTournamentAnswer.mockReset();
  fx.hudStandingsAnswer.mockReset();
  fx.engineListeners.clear();
  fx.engineStatus = 'connected';
  __resetAchievementSessionCacheForTests();
  __resetTournamentHudCacheForTests();
  __resetActionLaneForTests();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});

afterEach(() => {
  cleanup();
  __resetActionLaneForTests();
  __resetAchievementSessionCacheForTests();
  __resetTournamentHudCacheForTests();
  vi.useRealTimers();
});

describe('Wave 5A behavioral hardening', () => {
  describe('1. AchievementService & AchievementTriggerService', () => {
    it('removes wasteful incrementProgress(..., 0) from checkHandsPlayed and short-circuits cached unlocked / unchanged progress', async () => {
      fx.rpcHandler.mockImplementation(async (name: string, params: any) => {
        if (name === 'fn_achievement_record_progress') {
          return {
            data: params.p_progress >= params.p_target,
            error: null,
          };
        }
        return { data: null, error: null };
      });

      const unlocked1 = await achievementService.checkHandsPlayed('user-a', 100);
      // 4 tiers written directly via single RPC each, zero SELECTs from incrementProgress(..., 0)
      expect(fx.fromHandler).not.toHaveBeenCalled();
      expect(fx.rpcHandler).toHaveBeenCalledTimes(4);
      expect(unlocked1.map((a) => a.id)).toEqual(['hands_100']);

      // Repeating with same hand count (100) makes ZERO DB calls (hands_100 cached unlocked, others <= lastProgress)
      fx.rpcHandler.mockClear();
      const unlocked2 = await achievementService.checkHandsPlayed('user-a', 100);
      expect(unlocked2).toEqual([]);
      expect(fx.rpcHandler).not.toHaveBeenCalled();

      // Advancing to 101 is throttled between 25-hand milestone checkpoints (Wave 6A),
      // while 125 skips already-unlocked hands_100 and updates only the 3 remaining tiers.
      await achievementService.checkHandsPlayed('user-a', 101);
      expect(fx.rpcHandler).not.toHaveBeenCalled();

      await achievementService.checkHandsPlayed('user-a', 125);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);
      expect(fx.rpcHandler.mock.calls.every(([, p]) => p.p_achievement_id !== 'hands_100')).toBe(
        true
      );

      // setProgress stops repeating wins_10/wins_100/wins_1000 with p_progress: 1 on subsequent wins
      fx.rpcHandler.mockClear();
      await achievementService.checkWins('user-a', 1);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);
      fx.rpcHandler.mockClear();
      await achievementService.checkWins('user-a', 1);
      expect(fx.rpcHandler).not.toHaveBeenCalled();
    });

    it('onHandComplete awaits action lane and reuses player_stats club row without a duplicate SELECT', async () => {
      const playerStatsSelects: string[] = [];
      const playerStatsUpserts: any[] = [];
      fx.fromHandler.mockImplementation((table: string) => {
        if (table === 'training_user_achievements') {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({
              data: { progress: 100, unlocked_at: '2026-12-01T00:00:00Z' },
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'player_stats') {
          const chain: any = {
            select: (cols: string) => {
              playerStatsSelects.push(cols);
              return chain;
            },
            eq: () => chain,
            maybeSingle: async () => {
              throw new Error('duplicate player_stats SELECT must not run');
            },
            upsert: async (payload: any) => {
              playerStatsUpserts.push(payload);
              return { error: null };
            },
            then: (resolve: (v: any) => void) =>
              resolve({
                data: [
                  {
                    club_id: 'club-1',
                    hands_played: 150,
                    tournaments_played: 2,
                    tournaments_won: 1,
                  },
                ],
                error: null,
              }),
          };
          return chain;
        }
        return {};
      });
      fx.rpcHandler.mockResolvedValue({ data: false, error: null });

      setOwnTurnActive('table-active', true);
      let completed = false;
      const done = achievementTriggerService
        .onHandComplete('user-lane', {
          won: false,
          potSize: 50,
          showdown: false,
          clubId: 'club-1',
        })
        .then(() => {
          completed = true;
        });

      await Promise.resolve();
      expect(completed).toBe(false);
      expect(playerStatsSelects).toHaveLength(0);

      setOwnTurnActive('table-active', false);
      await done;
      expect(completed).toBe(true);
      expect(playerStatsSelects).toEqual([
        'club_id, hands_played, tournaments_played, tournaments_won',
      ]);
      expect(playerStatsUpserts).toEqual([
        {
          user_id: 'user-lane',
          club_id: 'club-1',
          hands_played: 151,
          tournaments_played: 2,
          tournaments_won: 1,
        },
      ]);
    });
  });

  describe('2. TournamentHUD warm-snapshot cache & passive wake coalescing', () => {
    const runningRow = (over: Record<string, unknown> = {}) => ({
      id: 'tourney-1',
      name: 'Nightly MTT',
      status: 'RUNNING',
      start_time: new Date(fx.now - 60_000).toISOString(),
      started_at: new Date(fx.now - 60_000).toISOString(),
      current_level: 1,
      level_started_at: new Date(fx.now).toISOString(),
      blind_structure: STRUCTURE,
      on_break: false,
      break_ends_at: null,
      ...over,
    });

    it('seeds remounted TournamentHUD synchronously from 30s warm cache and invalidates on terminal status', async () => {
      fx.hudTournamentAnswer.mockResolvedValue(runningRow());
      fx.hudStandingsAnswer.mockResolvedValue({
        data: [
          { user_id: 'hero-1', chips: 5000, status: 'playing' },
          { user_id: 'villain-1', chips: 8000, status: 'playing' },
        ],
        error: null,
      });

      const first = render(<TournamentHUD tournamentId="tourney-1" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('50/100')).toBeTruthy();
      expect(screen.getByText('Your Rank')).toBeTruthy();
      first.unmount();

      // Table-move remount with slow network: warm cache renders immediately without "Loading Tournament Info"
      const slowRow = deferred<any>();
      const slowField = deferred<any>();
      fx.hudTournamentAnswer.mockReturnValue(slowRow.promise);
      fx.hudStandingsAnswer.mockReturnValue(slowField.promise);

      const second = render(<TournamentHUD tournamentId="tourney-1" />);
      expect(screen.queryByText('Loading Tournament Info')).toBeNull();
      expect(screen.getByText('50/100')).toBeTruthy();

      // Resolving terminal status invalidates the warm cache
      await act(async () => {
        slowRow.resolve(runningRow({ status: 'COMPLETED' }));
        slowField.resolve({ data: [], error: null });
        await vi.advanceTimersByTimeAsync(0);
      });
      second.unmount();

      // Next mount starts uncached (loading state while pending)
      const thirdRow = deferred<any>();
      const thirdField = deferred<any>();
      fx.hudTournamentAnswer.mockReturnValue(thirdRow.promise);
      fx.hudStandingsAnswer.mockReturnValue(thirdField.promise);
      render(<TournamentHUD tournamentId="tourney-1" />);
      expect(screen.getByText('Loading Tournament Info')).toBeTruthy();
    });

    it('coalesces passive visibility/standings wakes onto an active <1s in-flight read without queueing a trailing read', async () => {
      const rowGate = deferred<any>();
      const fieldGate = deferred<any>();
      fx.hudTournamentAnswer.mockReturnValueOnce(rowGate.promise).mockResolvedValue(runningRow());
      fx.hudStandingsAnswer
        .mockReturnValueOnce(fieldGate.promise)
        .mockResolvedValue({ data: [], error: null });

      render(<TournamentHUD tournamentId="tourney-wake" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudTournamentAnswer).toHaveBeenCalledTimes(1);
      expect(fx.hudStandingsAnswer).toHaveBeenCalledTimes(1);

      // Passive wake triggers within 1s of the active in-flight mount reads
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
        document.dispatchEvent(new Event('visibilitychange'));
        for (const cb of [...(fx.standingsListeners.get('tourney-wake') ?? [])]) cb();
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        rowGate.resolve(runningRow());
        fieldGate.resolve({ data: [], error: null });
        await vi.advanceTimersByTimeAsync(0);
      });

      // Neither passive wake queued a redundant trailing read
      expect(fx.hudTournamentAnswer).toHaveBeenCalledTimes(1);
      expect(fx.hudStandingsAnswer).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. useTournamentAddOnBreak retired latch', () => {
    it('retires permanently after a valid row proves add-on is unavailable and skips future queries', async () => {
      let queryCount = 0;
      let currentRow: Record<string, unknown> = {
        status: 'RUNNING',
        add_on_available: false,
        prize_pool_finalized: false,
        addon_period_triggered: false,
        addon_period_started_at: null,
        addon_period_ends_at: null,
      };
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            queryCount += 1;
            return { data: { ...currentRow }, error: null };
          },
        };
        return chain;
      });

      renderHook(() => useTournamentAddOnBreak('t-no-addon'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queryCount).toBe(1);

      // Standings updates must NOT re-query once retired
      await act(async () => {
        for (const cb of [...(fx.standingsListeners.get('t-no-addon') ?? [])]) cb();
        for (const cb of [...(fx.standingsListeners.get('t-no-addon') ?? [])]) cb();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queryCount).toBe(1);

      // Also skips while hidden when not retired, then refreshes on visible
      currentRow = {
        status: 'RUNNING',
        add_on_available: true,
        prize_pool_finalized: false,
        addon_period_triggered: false,
        addon_period_started_at: null,
        addon_period_ends_at: null,
        current_level: 1,
        late_reg_levels: 8,
      };
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      renderHook(() => useTournamentAddOnBreak('t-hidden'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queryCount).toBe(1);

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(queryCount).toBe(2);
    });
  });

  describe('4. useServerCashSessionProfit settle debounce & wake coalescing', () => {
    it('coalesces HAND_COMPLETED behind 450ms settle timer and visibility/focus/WS_CONNECTED behind 150ms timer', async () => {
      fx.rpcHandler.mockResolvedValue({
        data: { started_at: '2026-12-16T10:00:00Z', hands_played: 1 },
        error: null,
      });
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {};
        for (const m of ['select', 'eq', 'is', 'gte', 'order']) chain[m] = () => chain;
        chain.range = async () => ({
          data: [{ hand_id: 'h1', net: 10 }],
          count: 1,
          error: null,
        });
        return chain;
      });

      const { unmount } = renderHook(() => useServerCashSessionProfit('hero-1', 'tbl-1', true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // Initial mount read runs once (2 identity RPCs + 1 ca_hand_facts read)
      expect(fx.fromHandler).toHaveBeenCalledTimes(1);

      // Burst of HAND_COMPLETED events within 450ms produces ONE settled read at 450ms
      await act(async () => {
        for (const cb of [...(fx.busListeners.get('HAND_COMPLETED') ?? [])]) {
          cb({ payload: { tableId: 'tbl-1' } });
        }
        await vi.advanceTimersByTimeAsync(200);
        for (const cb of [...(fx.busListeners.get('HAND_COMPLETED') ?? [])]) {
          cb({ payload: { tableId: 'tbl-1' } });
        }
        await vi.advanceTimersByTimeAsync(449);
      });
      expect(fx.fromHandler).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fx.fromHandler).toHaveBeenCalledTimes(2);

      // Simultaneous visibilitychange + focus + WS_CONNECTED coalesce into ONE wake read at 150ms
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        for (const cb of [...(fx.busListeners.get('WS_CONNECTED') ?? [])]) {
          cb({ payload: { url: 'engine' } });
        }
        await vi.advanceTimersByTimeAsync(149);
      });
      expect(fx.fromHandler).toHaveBeenCalledTimes(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(fx.fromHandler).toHaveBeenCalledTimes(3);
      unmount();
    });
  });

  describe('5. useSeatedProfileSync & useTableTournament single mount reads', () => {
    const UUID_A = 'aaaaaaaa-1111-2222-3333-444444444444';
    const TABLE_A = 'bbbbbbbb-1111-2222-3333-444444444444';

    it('useSeatedProfileSync performs a single mount read when initial SUBSCRIBED arrives and dedupes visibility+online wakes', async () => {
      let reads = 0;
      fx.fromHandler.mockImplementation(() => ({
        select: () => ({
          in: () => {
            reads += 1;
            const res = Promise.resolve({
              data: [
                {
                  id: UUID_A,
                  arena_avatar_url: '/a.webp',
                  equipped_frame: null,
                  equipped_aura: null,
                },
              ],
              error: null,
            });
            return Object.assign(res, { abortSignal: () => res });
          },
        }),
      }));

      const { result } = renderHook(() => useSeatedProfileSync(TABLE_A, [UUID_A], vi.fn()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(1);

      // Initial SUBSCRIBED within 2s after a healthy mount read promotes to 'live' with ZERO duplicate query
      await act(async () => {
        fx.broadcastOptions?.onSubscriptionStatus('SUBSCRIBED');
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(1);
      expect(result.current.state).toBe('live');

      // Simultaneous visibilitychange + online wakes dedupe within 1.5s
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(2);
    });

    it('useTableTournament skips duplicate mount read on initial connecting->connected and still recovers after a real drop', async () => {
      let reads = 0;
      fx.fromHandler.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              reads += 1;
              return { data: { id: 'T1', on_break: false, break_ends_at: null }, error: null };
            },
          }),
        }),
      }));

      const { rerender } = renderHook(
        ({ status }) => useTableTournament({ tournamentId: 'T1', engineStatus: status }),
        { initialProps: { status: 'connecting' } }
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(1);

      // First connect after mount must NOT fire a duplicate read
      rerender({ status: 'connected' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(1);

      // Real drop + reconnect MUST re-read break state
      rerender({ status: 'reconnecting' });
      rerender({ status: 'connected' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(2);
    });
  });
});
