import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindTournamentDataAuthority,
  currentTournamentDataAuthority,
  runWithTournamentDataAuthority,
} from './services/supabase/dataActorContext.js';

/**
 * TOURNAMENT CHANGE FEEDS (2026-12-05). tournament_manager_wakes,
 * tournament_bounty_obligations and tournament_deal_votes reach the engine over
 * private Realtime broadcasts (migration 20261205191347) instead of Realtime's WAL poller.
 * Tournament behaviour must not change, so these specs prove the feed hands
 * the SAME rows, in the SAME order, to the SAME handlers the Realtime callbacks
 * use, with no added hop, and that the subscribe-then-drain rule holds on
 * every transport switch.
 */

vi.mock('./services/errorReporter.js', () => ({ reportError: vi.fn() }));

const sourceOwner = {
  tournamentId: 'aaaaaaaa-0000-4000-8000-000000000001',
  leaseGeneration: 'bbbbbbbb-0000-4000-8000-000000000001',
};
const targetOwner = {
  tournamentId: 'aaaaaaaa-0000-4000-8000-000000000002',
  leaseGeneration: 'bbbbbbbb-0000-4000-8000-000000000002',
};

type Callback = (payload: any) => void;
type Channel = {
  callbacks: Map<string, Callback>;
  status?: (status: string) => void;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
};

class FakeFeed {
  isConnected = false;
  rows = new Map<string, Array<(row: Record<string, unknown>) => void>>();
  states: Array<(connected: boolean) => void> = [];
  start = vi.fn();
  on(channel: string, listener: (row: Record<string, unknown>) => void) {
    const list = this.rows.get(channel) ?? [];
    list.push(listener);
    this.rows.set(channel, list);
    return () =>
      this.rows.set(
        channel,
        (this.rows.get(channel) ?? []).filter((l) => l !== listener)
      );
  }
  onState(listener: (connected: boolean) => void) {
    this.states.push(listener);
    return () => (this.states = this.states.filter((l) => l !== listener));
  }
  deliver(channel: string, row: Record<string, unknown>) {
    for (const l of this.rows.get(channel) ?? []) l(row);
  }
  set(connected: boolean) {
    this.isConnected = connected;
    for (const l of this.states) l(connected);
  }
}

let GameServer: typeof import('./GameServer.js').GameServer;
let supabase: typeof import('./services/supabase/client.js').supabase;
let channels: Channel[];
let server: any;
let feed: FakeFeed;
let requestSweep: ReturnType<typeof vi.fn>;
let admitted: Array<{ row: Record<string, unknown>; authority: unknown }>;

beforeAll(async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-placeholder-key';
  ({ GameServer } = await import('./GameServer.js'));
  ({ supabase } = await import('./services/supabase/client.js'));
}, 60_000);

beforeEach(() => {
  channels = [];
  admitted = [];
  feed = new FakeFeed();
  requestSweep = vi.fn(() => {
    expect(currentTournamentDataAuthority()).toEqual(targetOwner);
  });
  const manager = {
    requestEliminationSweep: bindTournamentDataAuthority(targetOwner, requestSweep),
  };
  vi.spyOn(supabase, 'channel').mockImplementation(() => {
    const channel: Channel = { callbacks: new Map(), on: vi.fn(), subscribe: vi.fn() };
    channel.on.mockImplementation((_kind, filter, callback) => {
      channel.callbacks.set(filter.table + ':' + filter.event, callback);
      return channel;
    });
    channel.subscribe.mockImplementation((callback) => {
      channel.status = callback;
      return channel;
    });
    channels.push(channel);
    return channel as any;
  });
  vi.spyOn(supabase, 'removeChannel').mockResolvedValue('ok');
  server = Object.assign(Object.create(GameServer.prototype), {
    running: true,
    lifecycleGeneration: 1,
    engineChangeFeed: feed,
    tournamentChangeFeedOff: [],
    tournamentRealtimeFallbackTimer: null,
    tournamentManagerWakeReconnectTimer: null,
    tournamentBountyReconnectTimer: null,
    tournamentRealtimeChannelGeneration: 0,
    tournamentEngines: new Map([[targetOwner.tournamentId, manager]]),
    tournamentBountyObligationChannel: null,
    tournamentManagerWakeChannel: null,
    requestPendingTournamentBountyRecovery: vi.fn(),
    drainTournamentManagerWakes: vi.fn(() => Promise.resolve()),
    scheduleTournamentCapacityWakeRecheck: vi.fn(),
    launchServerLifecycleJob: vi.fn((job: Promise<unknown>) => {
      void job.catch(() => {});
    }),
    admitTournamentManagerWake: vi.fn((row: Record<string, unknown>) => {
      admitted.push({ row, authority: currentTournamentDataAuthority() });
      manager.requestEliminationSweep('wake');
      return Promise.resolve(true);
    }),
  });
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wakeRows = [
  {
    id: 11,
    tournament_id: targetOwner.tournamentId,
    reason: 'late_registration',
    generation: 1,
    created_at: 't1',
    consumed_at: null,
  },
  {
    id: 12,
    tournament_id: targetOwner.tournamentId,
    reason: 'rebuy',
    generation: 1,
    created_at: 't2',
    consumed_at: null,
  },
  // A re-armed pending row (the emit's ON CONFLICT bumps generation).
  {
    id: 11,
    tournament_id: targetOwner.tournamentId,
    reason: 'late_registration',
    generation: 2,
    created_at: 't1',
    consumed_at: null,
  },
  // The acknowledgement: completion, never a signal.
  {
    id: 12,
    tournament_id: targetOwner.tournamentId,
    reason: 'rebuy',
    generation: 1,
    created_at: 't2',
    consumed_at: 't3',
  },
];

async function fromOtherManager(work: () => void): Promise<void> {
  await runWithTournamentDataAuthority(sourceOwner, async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    work();
  });
}

describe('tournament wakes over the engine change feed', () => {
  it('admits exactly what Realtime admitted, in the same order, synchronously and under the receiver context', async () => {
    // Realtime transport (the fallback).
    server.startTournamentManagerWakeSubscription();
    const realtime = channels[0];
    await fromOtherManager(() => {
      for (const row of wakeRows)
        realtime.callbacks.get('tournament_manager_wakes:INSERT')!({ new: row });
    });
    const viaRealtime = admitted.splice(0);
    const sweepsViaRealtime = requestSweep.mock.calls.length;

    // Feed transport.
    server.tournamentManagerWakeChannel = null;
    feed.isConnected = true;
    server.startTournamentChangeFeeds();
    await fromOtherManager(() => {
      for (const row of wakeRows) {
        const before = admitted.length;
        feed.deliver('ca_tournament_manager_wakes', row);
        // Admission starts inside the notification callback: no queue, no timer.
        if (row.consumed_at == null) expect(admitted.length).toBe(before + 1);
      }
    });
    const viaFeed = admitted.splice(0);

    expect(viaFeed).toEqual(viaRealtime);
    expect(viaFeed.map((a) => [a.row.id, a.row.generation])).toEqual([
      [11, 1],
      [12, 1],
      [11, 2],
    ]);
    expect(viaFeed.every((a) => a.authority === null)).toBe(true);
    expect(requestSweep.mock.calls.length).toBe(sweepsViaRealtime * 2);
  });

  it('a failed feed admission is continued by the same durable drain retry', async () => {
    server.scheduleTournamentManagerWakeDrainRetry = vi.fn();
    server.admitTournamentManagerWake = vi.fn(() => Promise.reject(new Error('busy')));
    feed.isConnected = true;
    server.startTournamentChangeFeeds();
    feed.deliver('ca_tournament_manager_wakes', wakeRows[0]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.scheduleTournamentManagerWakeDrainRetry).toHaveBeenCalledOnce();
  });

  it('routes bounty obligations and deal votes to the handlers Realtime used', async () => {
    feed.isConnected = true;
    server.startTournamentChangeFeeds();
    server.requestPendingTournamentBountyRecovery.mockClear();
    await fromOtherManager(() => {
      feed.deliver('ca_tournament_bounty_obligations', {
        id: 'b1',
        tournament_id: targetOwner.tournamentId,
        state: 'pending',
      });
      feed.deliver('ca_tournament_bounty_obligations', {
        id: 'b1',
        tournament_id: targetOwner.tournamentId,
        state: 'settled',
      });
      feed.deliver('ca_tournament_deal_votes', { tournament_id: targetOwner.tournamentId });
    });
    expect(server.requestPendingTournamentBountyRecovery).toHaveBeenCalledOnce();
    expect(requestSweep.mock.calls.map((c) => c[0])).toEqual(['bounty_settled', 'deal_vote']);
  });
});

describe('subscribe-then-drain holds on every transport switch', () => {
  it('boot drains once whatever the transport does, and a live feed opens no Realtime channel', () => {
    vi.useFakeTimers();
    feed.isConnected = true;
    server.startTournamentChangeFeeds();
    expect(feed.start).toHaveBeenCalledOnce();
    expect(server.drainTournamentManagerWakes).toHaveBeenCalledOnce();
    expect(server.requestPendingTournamentBountyRecovery).toHaveBeenCalledOnce();
    expect(server.scheduleTournamentCapacityWakeRecheck).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(channels).toHaveLength(0);
  });

  it('a feed that is down at boot falls back to Realtime after the grace; connecting retires it and drains', () => {
    vi.useFakeTimers();
    server.startTournamentChangeFeeds();
    vi.advanceTimersByTime(4_999);
    expect(channels).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(channels).toHaveLength(2); // the wake channel and the bounty channel
    expect(server.tournamentManagerWakeChannel).toBe(channels[0]);
    expect(server.tournamentBountyObligationChannel).toBe(channels[1]);

    server.drainTournamentManagerWakes.mockClear();
    server.requestPendingTournamentBountyRecovery.mockClear();
    feed.set(true);
    expect(server.tournamentManagerWakeChannel).toBeNull();
    expect(server.tournamentBountyObligationChannel).toBeNull();
    expect(supabase.removeChannel).toHaveBeenCalledTimes(2);
    expect(server.drainTournamentManagerWakes).toHaveBeenCalledOnce();
    expect(server.requestPendingTournamentBountyRecovery).toHaveBeenCalledOnce();

    // A retired channel's late CLOSED neither drains nor reconnects.
    server.drainTournamentManagerWakes.mockClear();
    channels[0].status!('CLOSED');
    channels[1].status!('CLOSED');
    expect(server.drainTournamentManagerWakes).not.toHaveBeenCalled();
    expect(server.tournamentManagerWakeReconnectTimer).toBeNull();
    expect(server.tournamentBountyReconnectTimer).toBeNull();

    // A Realtime reconnect never fires while the feed is live.
    server.scheduleTournamentManagerWakeSubscriptionReconnect();
    server.scheduleTournamentBountySubscriptionReconnect();
    expect(server.tournamentManagerWakeReconnectTimer).toBeNull();
    expect(server.tournamentBountyReconnectTimer).toBeNull();

    // Feed lost: Realtime returns after the grace, and drains on SUBSCRIBED.
    feed.set(false);
    vi.advanceTimersByTime(5_000);
    expect(channels).toHaveLength(4);
    server.drainTournamentManagerWakes.mockClear();
    channels[2].status!('SUBSCRIBED');
    expect(server.drainTournamentManagerWakes).toHaveBeenCalledOnce();
  });
});
