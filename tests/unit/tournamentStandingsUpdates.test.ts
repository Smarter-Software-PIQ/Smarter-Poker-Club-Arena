import { afterEach, describe, expect, it, vi } from 'vitest';
const fx = vi.hoisted(() => ({
  events: new Map<string, (event: unknown) => void>(),
  subscribeOpts: new Map<string, unknown>(),
  statuses: new Set<(status: string) => void>(),
  bus: new Map<string, Set<(event: any) => void>>(),
  stops: vi.fn(),
}));
vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToTournament: (id: string, callbacks: any, opts?: unknown) => {
      fx.events.set(id, callbacks.onEvent);
      fx.subscribeOpts.set(id, opts);
      return () => {
        fx.events.delete(id);
        fx.subscribeOpts.delete(id);
        fx.stops();
      };
    },
  },
}));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    onStatusChange: (cb: (status: string) => void) => {
      fx.statuses.add(cb);
      return () => {
        fx.statuses.delete(cb);
      };
    },
  },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (name: string, cb: any) => {
      const set = fx.bus.get(name) ?? new Set();
      set.add(cb);
      fx.bus.set(name, set);
      return () => {
        set.delete(cb);
      };
    },
  },
}));
import { subscribeTournamentStandings } from '../../src/services/tournamentStandingsUpdates';
afterEach(() => {
  vi.useRealTimers();
  fx.stops.mockClear();
});
describe('shared committed standings invalidations', () => {
  it('coalesces ordinary hands for table and lobby without cross-event updates', async () => {
    vi.useFakeTimers();
    const table = vi.fn();
    const lobby = vi.fn();
    const other = vi.fn();
    const stops = [
      subscribeTournamentStandings('one', table),
      subscribeTournamentStandings('one', lobby),
      subscribeTournamentStandings('two', other),
    ];
    expect(fx.events.size).toBe(2);
    for (let i = 0; i < 20; i++) fx.events.get('one')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(table).toHaveBeenCalledOnce();
    expect(lobby).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    stops[0]();
    fx.events.get('one')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(table).toHaveBeenCalledOnce();
    expect(lobby).toHaveBeenCalledTimes(2);
    stops[1]();
    stops[2]();
    expect(fx.events.size).toBe(0);
    expect(fx.statuses.size).toBe(0);
  });
  it('refreshes committed readers on engine reconnect without database change broadcasts', async () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const stop = subscribeTournamentStandings('reconnect', notify);
    for (const status of fx.statuses) status('connected');
    await vi.advanceTimersByTimeAsync(100);
    expect(notify).toHaveBeenCalledOnce();
    stop();
    expect(fx.statuses.size).toBe(0);
  });
  it('rebinds at the identity boundary and cancels a pending flush on cleanup', async () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const stop = subscribeTournamentStandings('identity', notify);
    for (const cb of [...(fx.bus.get('AUTH_STATE_CHANGED') ?? [])]) {
      cb({ payload: { isAuthenticated: false } });
    }
    expect(fx.events.size).toBe(0);
    for (const cb of [...(fx.bus.get('AUTH_STATE_CHANGED') ?? [])]) {
      cb({ payload: { isAuthenticated: true } });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(fx.events.has('identity')).toBe(true);
    fx.events.get('identity')?.({ type: 'standings_changed' });
    stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(notify).not.toHaveBeenCalled();
  });

  it('paces opt-in secondary listeners with leading+trailing coalescing while keeping unpaced readers at 100ms', async () => {
    vi.useFakeTimers();
    const hud = vi.fn();
    const secondary = vi.fn();
    const stopHud = subscribeTournamentStandings('paced', hud);
    const stopSecondary = subscribeTournamentStandings('paced', secondary, {
      minIntervalMs: 5_000,
    });

    // Leading edge fires on the normal 100ms coalesced tick for both listeners.
    fx.events.get('paced')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(hud).toHaveBeenCalledTimes(1);
    expect(secondary).toHaveBeenCalledTimes(1);

    // Burst of 10 ordinary hands over 2 seconds: HUD gets each coalesced tick,
    // secondary paces to a single trailing notification at 5,000ms.
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(200);
      fx.events.get('paced')?.({ type: 'standings_changed' });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(hud).toHaveBeenCalledTimes(11);
    expect(secondary).toHaveBeenCalledTimes(1);

    // Advance remaining pacing window -> trailing notification fires once.
    await vi.advanceTimersByTimeAsync(2_100);
    expect(secondary).toHaveBeenCalledTimes(2);

    stopHud();
    stopSecondary();
  });

  it('bypasses pacing immediately for urgent lifecycle events and reconnects, and cancels trailing timers on cleanup', async () => {
    vi.useFakeTimers();
    const secondary = vi.fn();
    const stop = subscribeTournamentStandings('urgent', secondary, {
      minIntervalMs: 5_000,
    });

    // Leading edge at t=100ms
    fx.events.get('urgent')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(1);

    // Non-urgent event schedules a trailing timer at +5s
    await vi.advanceTimersByTimeAsync(500);
    fx.events.get('urgent')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(1);

    // Urgent lifecycle event arrives inside the 5s window -> fires immediately at 100ms and clears pending trailing timer
    fx.events.get('urgent')?.({ type: 'ADDON_PERIOD_START' });
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(2);

    // Reconnect also bypasses pacing
    await vi.advanceTimersByTimeAsync(200);
    for (const status of fx.statuses) status('connected');
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(3);

    // Schedule another trailing timer and unsubscribe before it fires -> must not fire
    await vi.advanceTimersByTimeAsync(200);
    fx.events.get('urgent')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    stop();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(secondary).toHaveBeenCalledTimes(3);
  });

  it('omits presentationSnapshot, ignores tournament_presentation snapshots, and relays MasterBus urgent lifecycle events past minIntervalMs (2026-12-15 Wave 3A)', async () => {
    vi.useFakeTimers();
    const secondary = vi.fn();
    const stop = subscribeTournamentStandings('bus-urgent', secondary, {
      minIntervalMs: 5_000,
    });
    expect(fx.subscribeOpts.get('bus-urgent')).toBeUndefined();

    // Pure presentation snapshot replay must NOT trigger a read or burn the leading edge.
    fx.events.get('bus-urgent')?.({ type: 'tournament_presentation' });
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).not.toHaveBeenCalled();

    // First real standings mutation still gets the immediate leading edge.
    fx.events.get('bus-urgent')?.({ type: 'standings_changed' });
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(1);

    // MasterBus TOURNAMENT_BREAK for ANOTHER tournament is ignored.
    await vi.advanceTimersByTimeAsync(200);
    for (const cb of [...(fx.bus.get('TOURNAMENT_BREAK') ?? [])]) {
      cb({ payload: { tournamentId: 'other-tourn' } });
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(1);

    // MasterBus TOURNAMENT_BREAK for THIS tournament bypasses the 5s window immediately.
    for (const cb of [...(fx.bus.get('TOURNAMENT_BREAK') ?? [])]) {
      cb({ payload: { tournamentId: 'bus-urgent' } });
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(2);

    // MasterBus TOURNAMENT_UPDATED (bubble_burst) also bypasses the 5s window immediately.
    await vi.advanceTimersByTimeAsync(200);
    for (const cb of [...(fx.bus.get('TOURNAMENT_UPDATED') ?? [])]) {
      cb({ payload: { tournamentId: 'bus-urgent', status: 'bubble_burst' } });
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(secondary).toHaveBeenCalledTimes(3);

    stop();
  });
});
