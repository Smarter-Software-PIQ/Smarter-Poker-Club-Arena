import React, { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  fromHandler: vi.fn(),
  rpcHandler: vi.fn(),
  standingsListeners: new Map<string, Set<() => void>>(),
  standingsStop: vi.fn(),
  useRealStandingsReader: false,
  useRealStandingsUpdates: false,
  realtimeTournamentEvents: new Map<string, Set<(event: any) => void>>(),
  busListeners: new Map<string, Set<(event: { payload: any }) => void>>(),
  broadcastOptions: null as any,
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  hudTournamentAnswer: vi.fn(),
  hudStandingsAnswer: vi.fn(),
  engineListeners: new Set<(status: string) => void>(),
  engineStatus: 'connected',
  now: Date.UTC(2026, 11, 16, 12, 0, 0),
  reportError: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: any[]) => fx.fromHandler(...args),
    rpc: (...args: any[]) => fx.rpcHandler(...args),
    getChannels: () => [],
    channel: () => {
      const ch: any = {
        on: () => ch,
        subscribe: (cb?: (s: string) => void) => {
          cb?.('SUBSCRIBED');
          return ch;
        },
        unsubscribe: vi.fn(),
      };
      return ch;
    },
    removeChannel: vi.fn(),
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
    subscribeDebounced: (event: string, cb: (payload: any) => void) => {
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
    getOrCreateChannel: () => {
      const ch: any = {
        on: () => ch,
        subscribe: () => ch,
      };
      return ch;
    },
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    removeRegisteredChannel: vi.fn(),
    forceRemoveRegisteredChannel: vi.fn(),
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: any[]) => fx.reportError(...args),
}));

vi.mock('../../src/utils/serverClock', () => ({
  serverNow: () => fx.now,
}));

vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToLobby: () => () => {},
    subscribeToTournament: (id: string, callbacks: any) => {
      const set = fx.realtimeTournamentEvents.get(id) ?? new Set();
      set.add(callbacks.onEvent);
      fx.realtimeTournamentEvents.set(id, set);
      return () => set.delete(callbacks.onEvent);
    },
  },
}));

vi.mock('../../src/services/tournamentStandingsUpdates', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/services/tournamentStandingsUpdates')
  >('../../src/services/tournamentStandingsUpdates');
  return {
    ...actual,
    subscribeTournamentStandings: (tournamentId: string, cb: () => void, opts?: any) => {
      if (fx.useRealStandingsUpdates) {
        return actual.subscribeTournamentStandings(tournamentId, cb, opts);
      }
      const set = fx.standingsListeners.get(tournamentId) ?? new Set();
      set.add(cb);
      fx.standingsListeners.set(tournamentId, set);
      return () => {
        set.delete(cb);
        fx.standingsStop(tournamentId);
      };
    },
  };
});

vi.mock('../../src/services/readTournamentStandings', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/readTournamentStandings')>(
    '../../src/services/readTournamentStandings'
  );
  return {
    ...actual,
    readTournamentStandings: (...args: any[]) =>
      fx.useRealStandingsReader
        ? actual.readTournamentStandings(
            ...(args as Parameters<typeof actual.readTournamentStandings>)
          )
        : fx.hudStandingsAnswer(...args),
  };
});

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

vi.mock('../../src/services/GameServerAPI', () => ({
  getServerStatus: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../../src/components/tournament/details/useSatellites', () => ({
  useSatellites: () => ({
    cards: [],
    registration: {},
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock('../../src/components/tournament/RegistrationApprovalsPanel', () => ({
  default: () => null,
}));
vi.mock('../../src/components/tournament/TournamentDealReview', () => ({ default: () => null }));
vi.mock('../../src/hooks/useTournamentRegistration', () => ({
  useTournamentRegistration: () => ({ register: vi.fn(), isRegistering: false }),
  isLateStatus: (status: string) => ['RUNNING', 'LATE_REG'].includes(status),
}));
vi.mock('../../src/context/InTabLobbyContext', () => ({ useAppNavigate: () => vi.fn() }));
vi.mock('../../src/hooks/useMysteryBounty', () => ({ useMysteryBounty: () => ({}) }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../src/hooks/usePlatformCapability', () => ({
  usePlatformCapability: () => 'unavailable',
}));
vi.mock('../../src/components/tournament/details/DetailOverviewTab', () => ({
  default: () => <div data-testid="detail-overview" />,
}));
vi.mock('../../src/components/tournament/details/RankingTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/EntriesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/UnionsTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/TablesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/RewardsTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/details/SatellitesTab', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/FinalTableOverlay', () => ({
  FinalTableOverlay: () => null,
}));
vi.mock('../../src/components/tournament/MysteryBountyCelebration', () => ({
  default: () => null,
}));
vi.mock('../../src/services/tableWarmup', () => ({ warmTable: vi.fn() }));
vi.mock('../../src/services/SoundService', () => ({
  soundService: { playSeatTaken: vi.fn(), playBuyInConfirm: vi.fn() },
  haptic: { medium: vi.fn(), light: vi.fn() },
}));
vi.mock('../../src/lib/cashSeatOfferTiming', () => ({ recordCashSeatOfferStage: vi.fn() }));
vi.mock('../../src/services/WaitlistService', () => ({
  waitlistService: { joinWaitlist: vi.fn(), getPosition: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../src/lightning/lightningSession', () => ({
  getLightningPoolSession: () => null,
}));

import { masterBus } from '../../src/core/MasterBus';
import {
  applyHandCompletedPot,
  bindMultiTableClock,
  createMultiTableClockStore,
} from '../../src/lib/multiTableClock';
import { createTimeBankCache, wireTimeBankCacheBusInvalidators } from '../../src/lib/timeBankCache';
import { useTournamentAddOnBreak } from '../../src/hooks/useTournamentAddOnBreak';
import { useSeatedProfileSync } from '../../src/hooks/useSeatedProfileSync';
import GlobalWaitlistListener from '../../src/components/common/GlobalWaitlistListener';
import TournamentDetails from '../../src/pages/tournament/TournamentDetails';
import {
  TournamentHUD,
  __resetTournamentHudCacheForTests,
} from '../../src/components/tournament/TournamentHUD';
import {
  achievementService,
  __resetAchievementSessionCacheForTests,
} from '../../src/services/AchievementService';
import {
  achievementTriggerService,
  __resetAchievementTriggerCacheForTests,
} from '../../src/services/AchievementTriggerService';
import { PlayerCashStats } from '../../src/components/table/PlayerCashStats';
import { useSessionHandStats } from '../../src/hooks/useSessionHandStats';
import { readTournamentStandings } from '../../src/services/readTournamentStandings';
import { subscribeTournamentStandings } from '../../src/services/tournamentStandingsUpdates';
import { setOwnTurnActive, __resetActionLaneForTests } from '../../src/lib/actionLane';

const STRUCTURE = JSON.stringify([
  { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 10 },
  { level: 2, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 10 },
]);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitBus(event: string, payload: unknown) {
  for (const cb of [...(fx.busListeners.get(event) ?? [])]) {
    cb({ payload });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });
  fx.now = Date.now();
  fx.fromHandler.mockReset();
  fx.rpcHandler.mockReset();
  fx.standingsListeners.clear();
  fx.standingsStop.mockClear();
  fx.useRealStandingsReader = false;
  fx.useRealStandingsUpdates = false;
  fx.realtimeTournamentEvents.clear();
  // Preserve module-level AUTH_STATE_CHANGED listeners registered at import time
  for (const [key] of [...fx.busListeners.entries()]) {
    if (key !== 'AUTH_STATE_CHANGED') {
      fx.busListeners.delete(key);
    }
  }
  fx.broadcastOptions = null;
  fx.user = { id: '11111111-1111-4111-8111-111111111111' };
  fx.hudTournamentAnswer.mockReset();
  fx.hudStandingsAnswer.mockReset();
  fx.engineListeners.clear();
  fx.engineStatus = 'connected';
  fx.reportError.mockReset();
  __resetAchievementSessionCacheForTests();
  __resetAchievementTriggerCacheForTests();
  __resetTournamentHudCacheForTests();
  __resetActionLaneForTests();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
});

afterEach(() => {
  cleanup();
  __resetActionLaneForTests();
  __resetAchievementSessionCacheForTests();
  __resetAchievementTriggerCacheForTests();
  __resetTournamentHudCacheForTests();
  vi.useRealTimers();
});

describe('Wave 6A behavioral hardening', () => {
  describe('1. MultiTableClockStore sync & HAND_COMPLETED same-reference updater', () => {
    it('immediately syncs nowMsClock on idle->active, active->idle (expired decision clear), and visibilitychange', () => {
      const clock = createMultiTableClockStore();
      const onTick = vi.fn();
      const syncNow = () => {
        clock.setNowMs(fx.now);
        return clock.value;
      };

      const initialNow = fx.now;
      const decisionDeadline = initialNow + 65_000;

      function TabClockWitness() {
        const now = useSyncExternalStore(clock.subscribe, clock.getSnapshot);
        const decisionLive = decisionDeadline > now;
        return (
          <output data-testid="clock-witness">
            {now}:{decisionLive ? 'LIVE' : 'EXPIRED'}
          </output>
        );
      }

      render(<TabClockWitness />);
      expect(screen.getByTestId('clock-witness').textContent).toBe(`${initialNow}:LIVE`);

      // Stay idle for 60s with anyTurnLive = false.
      const stopIdle = bindMultiTableClock({ anyTurnLive: false, syncNow, onTick });
      fx.now += 60_000;
      vi.advanceTimersByTime(60_000);
      expect(clock.value).toBe(initialNow);
      stopIdle();

      // Transition false -> true: clock syncs IMMEDIATELY before the 1s interval fires.
      let stopActive = () => {};
      act(() => {
        stopActive = bindMultiTableClock({ anyTurnLive: true, syncNow, onTick });
      });
      expect(clock.value).toBe(initialNow + 60_000);
      expect(screen.getByTestId('clock-witness').textContent).toBe(`${initialNow + 60_000}:LIVE`);

      // Advance past decisionDeadline, then transition true -> false: expired decision clears IMMEDIATELY.
      fx.now = decisionDeadline + 500;
      act(() => {
        stopActive();
        stopActive = bindMultiTableClock({ anyTurnLive: false, syncNow, onTick });
      });
      expect(clock.value).toBe(decisionDeadline + 500);
      expect(screen.getByTestId('clock-witness').textContent).toBe(
        `${decisionDeadline + 500}:EXPIRED`
      );

      // Returning via visibilitychange ('visible') syncs clock immediately and runs onTick.
      fx.now += 12_000;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(clock.value).toBe(decisionDeadline + 12_500);
      expect(onTick).toHaveBeenCalledWith(decisionDeadline + 12_500);
      stopActive();
    });

    it('applyHandCompletedPot returns identical array reference for absent tableId or unchanged pot', () => {
      const prev = [
        { id: 't1', pot: 120 },
        { id: 't2', pot: 45 },
      ];
      expect(applyHandCompletedPot(prev, 't-other', 200)).toBe(prev);
      expect(applyHandCompletedPot(prev, 't1', 120)).toBe(prev);

      const updated = applyHandCompletedPot(prev, 't1', 250);
      expect(updated).not.toBe(prev);
      expect(updated[0]).toEqual({ id: 't1', pot: 250 });
      expect(updated[1]).toBe(prev[1]);
    });
  });

  describe('2. useTournamentAddOnBreak freeze/thaw survival & retirement cleanup', () => {
    it('survives serverNow >= end during maintenance freeze and re-shows when thaw extends addon_period_ends_at', async () => {
      let currentRow: Record<string, unknown> = {
        status: 'RUNNING',
        current_level: 8,
        late_reg_levels: 8,
        add_on_available: true,
        addon_from_start: false,
        addon_period_triggered: true,
        addon_period_started_at: new Date(fx.now).toISOString(),
        addon_period_ends_at: new Date(fx.now + 60_000).toISOString(),
        prize_pool_finalized: false,
        addon_cost: 20,
        addon_chips: 10000,
      };
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: { ...currentRow }, error: null }),
        };
        return chain;
      });

      const { result, unmount } = renderHook(() => useTournamentAddOnBreak('t-freeze'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current?.phase).toBe('counting_down');

      // Clock passes pre-freeze end time: hides countdown WITHOUT retiring or unsubscribing.
      await act(async () => {
        fx.now += 65_000;
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(result.current).toBeNull();
      expect(fx.standingsStop).not.toHaveBeenCalled();

      // Maintenance thaw shifts addon_period_ends_at forward -> standings event re-shows countdown.
      const extendedEnd = fx.now + 45_000;
      currentRow = {
        ...currentRow,
        addon_period_ends_at: new Date(extendedEnd).toISOString(),
      };
      await act(async () => {
        for (const cb of [...(fx.standingsListeners.get('t-freeze') ?? [])]) cb();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current).toEqual({
        tournamentId: 't-freeze',
        phase: 'counting_down',
        endsAtMs: extendedEnd,
        totalSeconds: 60,
        cost: 20,
        chips: 10000,
      });
      unmount();
      expect(fx.standingsStop).toHaveBeenCalledTimes(1);
    });

    it('immediately unsubscribes standings and removes visibility listener on terminal retirement without double-stop on unmount', async () => {
      const removeVisSpy = vi.spyOn(document, 'removeEventListener');
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: {
              status: 'RUNNING',
              add_on_available: false,
              prize_pool_finalized: false,
              addon_period_triggered: false,
              addon_period_started_at: null,
              addon_period_ends_at: null,
            },
            error: null,
          }),
        };
        return chain;
      });

      const { unmount } = renderHook(() => useTournamentAddOnBreak('t-retire'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // Immediately torn down upon terminal retirement (before unmount).
      expect(fx.standingsStop).toHaveBeenCalledTimes(1);
      expect(removeVisSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));

      // Unmount is idempotent and does NOT call stop() a second time.
      unmount();
      expect(fx.standingsStop).toHaveBeenCalledTimes(1);
      removeVisSpy.mockRestore();
    });
  });

  describe('3. TablePage timeBankCache invalidation, VIP/off-table events, auth clear & diamond cost TTL', () => {
    it('invalidates allowance cache on VIP upgrade, off-table time_bank purchase, explicit activation, and AUTH_STATE_CHANGED', async () => {
      let allowanceCalls = 0;
      let currentAllowance = {
        is_lifetime: false,
        unlimited_activations: false,
        extra_seconds: 80,
      };
      fx.rpcHandler.mockImplementation(async (name: string) => {
        if (name === 'fn_time_bank_allowance_v2') {
          allowanceCalls += 1;
          return { data: [{ ...currentAllowance }], error: null };
        }
        return { data: null, error: null };
      });

      const cache = createTimeBankCache();
      const unsub = wireTimeBankCacheBusInvalidators(cache, masterBus);

      const first = await cache.readAllowance('u-1');
      expect(first).toEqual({ unlimited: false, secs: 80 });
      expect(allowanceCalls).toBe(1);

      // Cached hit within 30s TTL.
      expect(await cache.readAllowance('u-1')).toEqual({ unlimited: false, secs: 80 });
      expect(allowanceCalls).toBe(1);

      // Off-table VIP upgrade invalidates cache immediately even with no TablePage mounted.
      currentAllowance = {
        is_lifetime: true,
        unlimited_activations: true,
        extra_seconds: 80,
      };
      emitBus('ENTITLEMENTS_CHANGED', {
        userId: 'u-1',
        category: 'vip',
        source: 'vip-purchase',
      });
      expect(await cache.readAllowance('u-1')).toEqual({ unlimited: true, secs: 80 });
      expect(allowanceCalls).toBe(2);

      // Off-table time_bank purchase invalidates cache immediately.
      currentAllowance = {
        is_lifetime: false,
        unlimited_activations: false,
        extra_seconds: 120,
      };
      emitBus('ENTITLEMENTS_CHANGED', {
        userId: 'u-1',
        category: 'time_bank',
        quantity: 2,
        source: 'diamond-purchase',
      });
      expect(await cache.readAllowance('u-1')).toEqual({ unlimited: false, secs: 120 });
      expect(allowanceCalls).toBe(3);

      // Explicit invalidation on auto/manual time-bank activation forces fresh read.
      currentAllowance = {
        is_lifetime: false,
        unlimited_activations: false,
        extra_seconds: 100,
      };
      cache.invalidateAllowance('u-1');
      expect(await cache.readAllowance('u-1')).toEqual({ unlimited: false, secs: 100 });
      expect(allowanceCalls).toBe(4);

      // AUTH_STATE_CHANGED clears both cached AND in-flight entries so account switch never leaks.
      const slowOld = deferred<any>();
      fx.rpcHandler.mockReturnValueOnce(slowOld.promise);
      cache.invalidateAllowance('u-1');
      const oldRead = cache.readAllowance('u-1');
      emitBus('AUTH_STATE_CHANGED', { isAuthenticated: false, userId: null });
      slowOld.resolve({
        data: [{ is_lifetime: true, unlimited_activations: true, extra_seconds: 999 }],
        error: null,
      });
      await oldRead;
      // Stale in-flight read did NOT populate cache after AUTH_STATE_CHANGED cleared in-flight map.
      expect(await cache.readAllowance('u-1')).toEqual({ unlimited: false, secs: 100 });
      expect(allowanceCalls).toBe(5);

      unsub();
    });

    it('readDiamondCost enforces 5-minute TTL and catches thrown query errors cleanly', async () => {
      let pricingCalls = 0;
      let nextPrice = 1;
      let shouldThrow = false;
      fx.fromHandler.mockImplementation((table: string) => {
        if (table === 'feature_pricing') {
          if (shouldThrow) throw new Error('network down');
          pricingCalls += 1;
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({
              data: { diamond_cost: nextPrice, diamond_cost_without_vip: nextPrice * 3 },
              error: null,
            }),
          };
          return chain;
        }
        return {};
      });

      const cache = createTimeBankCache();
      expect(await cache.readDiamondCost(true)).toBe(1);
      // One read answers both viewers: the row carries both prices.
      expect(await cache.readDiamondCost(false)).toBe(3);
      expect(pricingCalls).toBe(1);

      // Within 5-minute TTL: returns cached value without querying.
      vi.advanceTimersByTime(299_000);
      nextPrice = 2;
      expect(await cache.readDiamondCost(true)).toBe(1);
      expect(pricingCalls).toBe(1);

      // Past 5-minute TTL: re-queries and picks up updated price.
      vi.advanceTimersByTime(2_000);
      expect(await cache.readDiamondCost(true)).toBe(2);
      expect(pricingCalls).toBe(2);

      // Thrown error past TTL returns null without rejecting.
      vi.advanceTimersByTime(301_000);
      shouldThrow = true;
      await expect(cache.readDiamondCost(true)).resolves.toBeNull();
    });
  });

  describe('4. Offline visibilitychange -> online recovery across all 3 hooks', () => {
    const UUID_A = 'aaaaaaaa-1111-2222-3333-444444444444';
    const TABLE_A = 'bbbbbbbb-1111-2222-3333-444444444444';

    it('useSeatedProfileSync bypasses 1.5s cooldown on online after offline visibilitychange failure', async () => {
      let offline = false;
      let reads = 0;
      const onChange = vi.fn();
      fx.fromHandler.mockImplementation(() => ({
        select: () => ({
          in: () => {
            reads += 1;
            const reply = offline
              ? Promise.resolve({ data: null, error: new Error('offline') })
              : Promise.resolve({
                  data: [
                    {
                      id: UUID_A,
                      arena_avatar_url: `/v${reads}.webp`,
                      equipped_frame: null,
                      equipped_aura: null,
                    },
                  ],
                  error: null,
                });
            return Object.assign(reply, { abortSignal: () => reply });
          },
        }),
      }));

      const { result } = renderHook(() => useSeatedProfileSync(TABLE_A, [UUID_A], onChange));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => fx.broadcastOptions?.onSubscriptionStatus('SUBSCRIBED'));
      expect(reads).toBe(1);
      expect(result.current.state).toBe('live');

      // Tab wakes while OFFLINE -> fails and enters error state, stamping lastWakeAtRef.
      offline = true;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(2);
      expect(result.current.state).toBe('error');

      // 300ms later (< 1.5s cooldown) connectivity restores -> 'online' MUST bypass cooldown and recover.
      offline = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads).toBe(3);
      expect(result.current.state).toBe('live');
      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ avatar: '/v3.webp' }));
    });

    it('GlobalWaitlistListener bypasses 2s cooldown on online and queues trailing refresh when offline read is in flight', async () => {
      const slowOffline = deferred<any>();
      let waitlistReads = 0;
      fx.fromHandler.mockImplementation((table: string) => {
        if (table === 'table_waitlist') {
          waitlistReads += 1;
          const reply =
            waitlistReads === 2 ? slowOffline.promise : Promise.resolve({ data: [], error: null });
          return {
            select: () => ({
              eq: () => ({
                in: () => reply,
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      });

      render(
        <MemoryRouter initialEntries={['/clubs/midway']}>
          <GlobalWaitlistListener />
        </MemoryRouter>
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(waitlistReads).toBe(1);

      // Visibility wake starts an offline read that hangs in flight.
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(waitlistReads).toBe(2);

      // 300ms later (< 2s cooldown) while offline read is STILL in flight, 'online' fires.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(150);
      });
      // Still 2 while offline read hasn't settled, but trailing refresh is queued.
      expect(waitlistReads).toBe(2);

      // Once offline read settles, the queued trailing online refresh runs immediately.
      await act(async () => {
        slowOffline.resolve({ data: null, error: new Error('offline') });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(waitlistReads).toBe(3);
    });

    it('TournamentDetails bypasses PASSIVE_WAKE_COALESCE_MS on online and queues owner.pending when offline read is in flight', async () => {
      const runningTournament = (level = 1) => ({
        id: 't-online',
        name: 'Online Recovery MTT',
        status: 'RUNNING',
        starting_chips: 1000,
        buy_in_amount: 10,
        buy_in_fee: 1,
        current_level: level,
        current_players: 2,
        blind_structure: [],
        payout_structure: [],
      });

      const slowOffline = deferred<any>();
      fx.hudTournamentAnswer
        .mockResolvedValueOnce(runningTournament(1))
        .mockReturnValueOnce(slowOffline.promise)
        .mockResolvedValueOnce(runningTournament(2));
      fx.hudStandingsAnswer.mockResolvedValue({ data: [], error: null, count: 0 });
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        for (const m of [
          'select',
          'abortSignal',
          'eq',
          'order',
          'not',
          'in',
          'range',
          'limit',
          'gt',
          'maybeSingle',
        ]) {
          chain[m] = () => chain;
        }
        return chain;
      });

      render(
        <MemoryRouter initialEntries={['/tournaments/t-online']}>
          <Routes>
            <Route path="/tournaments/:tournamentId" element={<TournamentDetails />} />
          </Routes>
        </MemoryRouter>
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudTournamentAnswer).toHaveBeenCalledTimes(1);

      // Advance past initial 1.5s coalesce window, then fire offline visibilitychange (starts read #2 which hangs).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudTournamentAnswer).toHaveBeenCalledTimes(2);

      // 300ms later (< PASSIVE_WAKE_COALESCE_MS) while read #2 is STILL in flight, 'online' fires!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
      });
      // Resolve the hanging offline read -> queued owner.pending IMMEDIATELY fires read #3!
      await act(async () => {
        slowOffline.reject(new Error('offline'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudTournamentAnswer).toHaveBeenCalledTimes(3);
    });
  });

  describe('5. TournamentHUD in-flight standings pending & split warm-cache TTLs', () => {
    const runningRow = (over: Record<string, unknown> = {}) => ({
      id: 'tourney-hud-6a',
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

    it('queues fieldPending when standings_changed arrives during <1s in-flight field read and flushes paced trailing read at 5s', async () => {
      const fieldGate = deferred<any>();
      fx.hudTournamentAnswer.mockResolvedValue(runningRow());
      fx.hudStandingsAnswer.mockReturnValueOnce(fieldGate.promise).mockResolvedValue({
        data: [{ user_id: fx.user!.id, chips: 9000, status: 'playing' }],
        error: null,
      });

      render(<TournamentHUD tournamentId="tourney-hud-6a" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudStandingsAnswer).toHaveBeenCalledTimes(1);

      // Real bust arrives 200ms (< 1s) while mount field read is still in flight.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
        for (const cb of [...(fx.standingsListeners.get('tourney-hud-6a') ?? [])]) cb();
        await vi.advanceTimersByTimeAsync(0);
      });

      // First read settles -> paced trailing read is NOT fired immediately at t=200ms...
      await act(async () => {
        fieldGate.resolve({
          data: [
            { user_id: fx.user!.id, chips: 5000, status: 'playing' },
            { user_id: 'villain', chips: 4000, status: 'playing' },
          ],
          error: null,
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.hudStandingsAnswer).toHaveBeenCalledTimes(1);

      // ...but MUST flush once the 5s pacing window elapses (never silently dropped!).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_900);
      });
      expect(fx.hudStandingsAnswer).toHaveBeenCalledTimes(2);
    });

    it('splits rowUpdatedAt and fieldUpdatedAt so frequent field reads cannot keep a >30s row alive, and paint.left updates warm cache', async () => {
      fx.hudTournamentAnswer.mockResolvedValue(runningRow());
      fx.hudStandingsAnswer.mockResolvedValue({
        data: [
          { user_id: fx.user!.id, chips: 5000, status: 'playing' },
          { user_id: 'v1', chips: 5000, status: 'playing' },
          { user_id: 'v2', chips: 5000, status: 'playing' },
        ],
        error: null,
      });

      const first = render(<TournamentHUD tournamentId="tourney-hud-6a" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('50/100')).toBeTruthy();

      // At t=20s: bubble_burst updates paint.left to 2 remaining AND refreshes fieldUpdatedAt
      // WITHOUT touching rowUpdatedAt (which stays stamped at t=0).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
        emitBus('TOURNAMENT_UPDATED', {
          tournamentId: 'tourney-hud-6a',
          status: 'bubble_burst',
          playersRemaining: 2,
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      first.unmount();

      // Immediate table-move remount at t=20s sees updated warm remaining=2!
      const slowRow1 = deferred<any>();
      const slowField1 = deferred<any>();
      fx.hudTournamentAnswer.mockReturnValueOnce(slowRow1.promise);
      fx.hudStandingsAnswer.mockReturnValueOnce(slowField1.promise);
      const second = render(<TournamentHUD tournamentId="tourney-hud-6a" />);
      expect(screen.getByText('50/100')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Players Left 2,|Of 2,/ })).toBeTruthy();
      second.unmount();

      // At t=35s (>30s since rowUpdatedAt=0, <30s since fieldUpdatedAt=20s):
      // stale blind/break row MUST be evicted even though field was updated at t=20s!
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      const slowRow2 = deferred<any>();
      const slowField2 = deferred<any>();
      fx.hudTournamentAnswer.mockReturnValueOnce(slowRow2.promise);
      fx.hudStandingsAnswer.mockReturnValueOnce(slowField2.promise);
      render(<TournamentHUD tournamentId="tourney-hud-6a" />);
      expect(screen.getByText('Loading Tournament Info')).toBeTruthy();
    });
  });

  describe('6. AchievementService, AchievementTriggerService, PlayerCashStats, useSessionHandStats, readTournamentStandings & tournamentStandingsUpdates', () => {
    it('AchievementService throttles hands>100 to 25-hand checkpoints, flushes immediately at target, validates getUserAchievements atomically, and recovers after 60s cooldown', async () => {
      fx.rpcHandler.mockImplementation(async (name: string, params: any) => {
        if (name === 'fn_achievement_record_progress') {
          return { data: params.p_progress >= params.p_target, error: null };
        }
        return { data: null, error: null };
      });

      // At 100: flushes immediately (unlocks hands_100).
      const u100 = await achievementService.checkHandsPlayed('u-ach', 100);
      expect(u100.map((a) => a.id)).toEqual(['hands_100']);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(4);

      // Hands 101..124 fire ZERO RPCs (throttled between 25-hand checkpoints).
      fx.rpcHandler.mockClear();
      for (let h = 101; h <= 124; h += 1) {
        await achievementService.checkHandsPlayed('u-ach', h);
      }
      expect(fx.rpcHandler).not.toHaveBeenCalled();

      // Hand 125 flushes the 3 remaining tiers once.
      await achievementService.checkHandsPlayed('u-ach', 125);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);

      // Hand 1000 flushes immediately and unlocks hands_1000 with zero delay.
      fx.rpcHandler.mockClear();
      const u1000 = await achievementService.checkHandsPlayed('u-ach', 1000);
      expect(u1000.map((a) => a.id)).toEqual(['hands_1000']);

      // Atomic getUserAchievements: throwing on row #2 must NOT leave row #1 in sessionCacheByUser.
      fx.fromHandler.mockImplementation(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          limit: async () => ({
            data: [
              {
                id: 'r1',
                achievement_id: 'hands_1000',
                user_id: 'u-atomic',
                progress: 1000,
                unlocked_at: '2026-12-16T00:00:00Z',
              },
              {
                id: 'r2',
                achievement_id: 'hands_10000',
                user_id: 'u-atomic',
                progress: -5, // invalid row triggers throw!
                unlocked_at: null,
              },
            ],
            error: null,
          }),
        };
        return chain;
      });
      await expect(achievementService.getUserAchievements('u-atomic')).rejects.toThrow(
        'Achievement progress was not valid'
      );
      // Because cache was NOT mutated by row #1, hands_1000 is NOT falsely cached as unlocked!
      fx.rpcHandler.mockClear();
      await achievementService.incrementProgressTo('u-atomic', 'hands_1000', 50);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(1);

      // 60-second circuit breaker cooldown: 3 failures pause writes for 60s, then auto-recover.
      fx.rpcHandler.mockReset();
      fx.rpcHandler.mockResolvedValue({ data: null, error: { message: 'db blip' } });
      await achievementService.incrementProgressTo('u-cool', 'hands_100', 1);
      await achievementService.incrementProgressTo('u-cool', 'hands_100', 2);
      await achievementService.incrementProgressTo('u-cool', 'hands_100', 3);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);

      // During cooldown (<60s): skipped.
      await achievementService.incrementProgressTo('u-cool', 'hands_100', 4);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);

      // After 60s: recovers automatically and writes succeed again.
      vi.advanceTimersByTime(60_000);
      fx.rpcHandler.mockResolvedValue({ data: false, error: null });
      await achievementService.incrementProgressTo('u-cool', 'hands_100', 5);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(4);

      // AUTH_STATE_CHANGED clears session cache so re-checking writes fresh.
      emitBus('AUTH_STATE_CHANGED', { isAuthenticated: false, userId: null });
      fx.rpcHandler.mockClear();
      await achievementService.checkHandsPlayed('u-ach', 100);
      expect(fx.rpcHandler).toHaveBeenCalledTimes(4);
    });

    it('AchievementTriggerService serializes concurrent per-user onHandComplete calls, advances real wins, and guards friend challenge rejection', async () => {
      let persistedHands = 10;
      const upsertValues: number[] = [];
      const winProgressSent: number[] = [];

      fx.fromHandler.mockImplementation((table: string) => {
        if (table === 'training_user_achievements') {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            in: async () => ({
              data: [{ achievement_id: 'wins_1000', progress: 9 }],
              error: null,
            }),
            maybeSingle: async () => ({
              data: { progress: 100, unlocked_at: '2026-12-01T00:00:00Z' },
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'player_stats') {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            upsert: async (payload: any) => {
              // Yield a microtask to expose any concurrent read-modify-write race.
              await Promise.resolve();
              persistedHands = payload.hands_played;
              upsertValues.push(payload.hands_played);
              return { error: null };
            },
            then: (resolve: any) =>
              Promise.resolve({
                data: [
                  {
                    club_id: 'club-q',
                    hands_played: persistedHands,
                    tournaments_played: 0,
                    tournaments_won: 0,
                  },
                ],
                error: null,
              }).then(resolve),
          };
          return chain;
        }
        return {};
      });

      fx.rpcHandler.mockImplementation((name: string, params: any) => {
        if (name === 'fn_bump_friend_challenge_progress') {
          return Promise.reject(new Error('rpc transport error'));
        }
        if (name === 'fn_achievement_record_progress') {
          if (params.p_achievement_id === 'wins_10') {
            winProgressSent.push(params.p_progress);
          }
          return Promise.resolve({ data: params.p_progress >= params.p_target, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      // Fire TWO concurrent hands for the same user (multi-table race).
      const [r1, r2] = await Promise.all([
        achievementTriggerService.onHandComplete('u-multi', {
          won: true,
          potSize: 100,
          showdown: true,
          clubId: 'club-q',
        }),
        achievementTriggerService.onHandComplete('u-multi', {
          won: true,
          potSize: 200,
          showdown: true,
          clubId: 'club-q',
        }),
      ]);

      // Serialized queue prevents lost update: 10 -> 11 -> 12 (never 11, 11!).
      expect(upsertValues).toEqual([11, 12]);
      // Real cumulative wins advanced 9 -> 10 (unlocking wins_10 on hand 1!) and cached to 11.
      expect(winProgressSent).toEqual([10]);
      expect(r1.triggeredAchievements.map((a) => a.id)).toContain('wins_10');
      expect(r2.triggeredAchievements.map((a) => a.id)).not.toContain('wins_10');
    });

    it('PlayerCashStats filters HAND_COMPLETED by tableId, debounces 450ms, skips hidden tab, and yields to action lane', async () => {
      fx.rpcHandler.mockResolvedValue({
        data: [
          {
            tableId: 'tbl-1',
            table: 'NLH 1/2',
            unit: 'chips',
            boughtIn: 200,
            net: 50,
            hands: 10,
            vpip: 25,
            pfr: 18,
          },
        ],
        error: null,
      });

      render(<PlayerCashStats tableId="tbl-1" playerId="p-1" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(1);

      // Expand to subscribe to live bus events (triggers 1 effect re-run read).
      fireEvent.click(screen.getByRole('button', { name: 'Player Stats' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(2);

      // HAND_COMPLETED for ANOTHER table is completely ignored.
      await act(async () => {
        emitBus('HAND_COMPLETED', { tableId: 'tbl-other' });
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(2);

      // HAND_COMPLETED for THIS table is debounced 450ms and yields to active own turn.
      setOwnTurnActive('tbl-1', true);
      await act(async () => {
        emitBus('HAND_COMPLETED', { tableId: 'tbl-1' });
        await vi.advanceTimersByTimeAsync(449);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(2);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      // Still waiting on action lane because own turn is active.
      expect(fx.rpcHandler).toHaveBeenCalledTimes(2);
      await act(async () => {
        setOwnTurnActive('tbl-1', false);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);

      // Hidden tab skips refresh and catches up when visible.
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        emitBus('HAND_COMPLETED', { tableId: 'tbl-1' });
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(3);

      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(4);
    });

    it('useSessionHandStats skips refreshes while hidden, catches up on visible, and yields to action lane', async () => {
      fx.rpcHandler.mockResolvedValue({
        data: {
          hands_played: 12,
          hands_won: 4,
          vpip_percent: 25,
          pfr_percent: 18,
          started_at: '2026-12-16T10:00:00Z',
        },
        error: null,
      });

      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      renderHook(() => useSessionHandStats('tbl-s', 'u-s', true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      // Skipped while hidden!
      expect(fx.rpcHandler).not.toHaveBeenCalled();

      // Returning visible while own turn is active yields to action lane first.
      setOwnTurnActive('tbl-s', true);
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(fx.rpcHandler).not.toHaveBeenCalled();

      await act(async () => {
        setOwnTurnActive('tbl-s', false);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fx.rpcHandler).toHaveBeenCalledTimes(1);
    });

    it('readTournamentStandings catches buildPageQuery throws and clears inFlightStandings on AUTH_STATE_CHANGED', async () => {
      fx.useRealStandingsReader = true;

      // Synchronous throw inside buildPageQuery() returns error result instead of rejecting.
      fx.fromHandler.mockImplementationOnce(() => {
        throw new Error('client disconnected');
      });
      const ac = new AbortController();
      const errRes = await readTournamentStandings('t-err', 'id', true, ac.signal);
      expect(errRes.data).toBeNull();
      expect(errRes.error).toBeInstanceOf(Error);
      expect((errRes.error as Error).message).toBe('client disconnected');

      // AUTH_STATE_CHANGED aborts & clears inFlightStandings so next account gets fresh query.
      const hang = deferred<any>();
      let queries = 0;
      fx.fromHandler.mockImplementation(() => {
        queries += 1;
        const n = queries;
        const q: any = {
          select: () => q,
          eq: () => q,
          order: () => q,
          limit: () => q,
          in: () => q,
          abortSignal: (sig: AbortSignal) => {
            if (n === 1) {
              sig.addEventListener('abort', () => {
                hang.reject(new DOMException('Aborted', 'AbortError'));
              });
            }
            return q;
          },
          then: (res: any, rej: any) =>
            (n === 1
              ? hang.promise
              : Promise.resolve({ data: [{ id: '0001', chips: 500 }], error: null, count: 1 })
            ).then(res, rej),
        };
        return q;
      });

      const firstRead = readTournamentStandings('t-auth', 'id, chips', true);
      emitBus('AUTH_STATE_CHANGED', { isAuthenticated: true, userId: 'u-new' });
      const secondRead = readTournamentStandings('t-auth', 'id, chips', true);
      const [rOld, rNew] = await Promise.all([firstRead, secondRead]);
      expect(queries).toBe(2);
      expect(rOld.data).toBeNull();
      expect(rNew.error).toBeNull();
      expect(rNew.data).toEqual([{ id: '0001', chips: 500 }]);
    });

    it('tournamentStandingsUpdates isolates a throwing subscriber so sibling subscribers still fire', async () => {
      fx.useRealStandingsUpdates = true;

      const throwingUnpaced = vi.fn(() => {
        throw new Error('boom unpaced');
      });
      const healthyUnpaced = vi.fn();
      const throwingPaced = vi.fn(() => {
        throw new Error('boom paced');
      });
      const healthyPaced = vi.fn();

      const stops = [
        subscribeTournamentStandings('t-iso', throwingUnpaced),
        subscribeTournamentStandings('t-iso', healthyUnpaced),
        subscribeTournamentStandings('t-iso', throwingPaced, { minIntervalMs: 5_000 }),
        subscribeTournamentStandings('t-iso', healthyPaced, { minIntervalMs: 5_000 }),
      ];

      // Leading flush: both healthy listeners run even though preceding siblings throw!
      for (const cb of [...(fx.realtimeTournamentEvents.get('t-iso') ?? [])]) {
        cb({ type: 'standings_changed' });
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(throwingUnpaced).toHaveBeenCalledTimes(1);
      expect(healthyUnpaced).toHaveBeenCalledTimes(1);
      expect(throwingPaced).toHaveBeenCalledTimes(1);
      expect(healthyPaced).toHaveBeenCalledTimes(1);

      // Trailing timer isolation: paced throwing listener does not break paced healthy listener.
      await vi.advanceTimersByTimeAsync(500);
      for (const cb of [...(fx.realtimeTournamentEvents.get('t-iso') ?? [])]) {
        cb({ type: 'standings_changed' });
      }
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(throwingPaced).toHaveBeenCalledTimes(2);
      expect(healthyPaced).toHaveBeenCalledTimes(2);
      expect(fx.reportError).toHaveBeenCalled();

      stops.forEach((s) => s());
    });
  });
});
