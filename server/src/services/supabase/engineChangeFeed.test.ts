import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENGINE_CHANGE_FEED_CHANNELS,
  ENGINE_CHANGE_FEED_TOPIC,
  EngineChangeFeed,
  type FeedRealtimeChannel,
} from './engineChangeFeed.js';

type Handler = (message: { payload?: unknown }) => void;
class FakeChannel implements FeedRealtimeChannel {
  handlers = new Map<string, Handler>();
  status: ((status: string, err?: Error) => void) | null = null;
  constructor(
    public topic: string,
    public options: unknown
  ) {}
  on(_type: 'broadcast', filter: { event: string }, callback: Handler) {
    this.handlers.set(filter.event, callback);
    return this;
  }
  subscribe(callback: (status: string, err?: Error) => void) {
    this.status = callback;
    return this;
  }
  send(event: string, payload: unknown) {
    this.handlers.get(event)?.({ payload });
  }
}

function harness() {
  const channels: FakeChannel[] = [];
  const removed: FakeChannel[] = [];
  const errors: string[] = [];
  const client = {
    channel: vi.fn((topic: string, options: unknown) => {
      // The real client keys channels by topic: a second live one is a bug.
      expect(channels.filter((c) => !removed.includes(c))).toHaveLength(0);
      const channel = new FakeChannel(topic, options);
      channels.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(async (channel: FakeChannel) => {
      removed.push(channel);
      return 'ok';
    }),
  };
  const feed = new EngineChangeFeed({
    client: client as any,
    random: () => 0.5,
    onError: (_e, site) => errors.push(site),
  });
  const states: boolean[] = [];
  feed.onState((connected) => states.push(connected));
  return { feed, client, channels, removed, states, errors };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('engine change feed (private broadcast transport for engine-only tables)', () => {
  it('joins one PRIVATE channel on the engine topic, bound to every event, and is connected only on SUBSCRIBED', async () => {
    const { feed, channels, states, removed } = harness();
    feed.start();
    await flush();
    expect(channels).toHaveLength(1);
    expect(channels[0].topic).toBe(ENGINE_CHANGE_FEED_TOPIC);
    expect(channels[0].options).toEqual({ config: { private: true } });
    expect([...channels[0].handlers.keys()]).toEqual([
      'ca_cash_cluster_events',
      'ca_tournament_manager_wakes',
      'ca_tournament_bounty_obligations',
      'ca_tournament_deal_votes',
    ]);
    expect(feed.isConnected).toBe(false);
    channels[0].status!('SUBSCRIBED');
    expect(states).toEqual([true]);
    expect(feed.isConnected).toBe(true);
    await feed.stop();
    expect(states).toEqual([true, false]);
    expect(removed).toEqual([channels[0]]);
  });

  it('delivers each message synchronously, in arrival (commit) order, to its own event only', async () => {
    const { feed, channels } = harness();
    const wakes: Array<Record<string, unknown>> = [];
    const votes: Array<Record<string, unknown>> = [];
    feed.on(ENGINE_CHANGE_FEED_CHANNELS.tournamentManagerWakes, (row) => wakes.push(row));
    feed.on(ENGINE_CHANGE_FEED_CHANNELS.tournamentDealVotes, (row) => votes.push(row));
    feed.start();
    await flush();
    channels[0].status!('SUBSCRIBED');
    const rows = [1, 2, 3].map((id) => ({
      id,
      tournament_id: 't-1',
      reason: 'late_registration',
      generation: id,
      created_at: '2026-12-05T19:00:00+00:00',
      consumed_at: null,
    }));
    for (const row of rows) channels[0].send('ca_tournament_manager_wakes', row);
    // No await between send and assertion: zero added latency.
    expect(wakes).toEqual(rows);
    channels[0].send('ca_tournament_deal_votes', { tournament_id: 't-1' });
    expect(votes).toEqual([{ tournament_id: 't-1' }]);
    expect(wakes).toHaveLength(3);
    expect(feed.toPrometheus().join('\n')).toContain(
      'poker_engine_change_feed_messages_total{event="ca_tournament_manager_wakes"} 3'
    );
    await feed.stop();
  });

  it('discards malformed payloads and never delivers before SUBSCRIBED (the drain on subscribe covers that gap)', async () => {
    const { feed, channels } = harness();
    const seen: unknown[] = [];
    feed.on(ENGINE_CHANGE_FEED_CHANNELS.cashClusterEvents, (row) => seen.push(row));
    feed.start();
    await flush();
    channels[0].send('ca_cash_cluster_events', { id: 1 });
    expect(seen).toEqual([]);
    channels[0].status!('SUBSCRIBED');
    channels[0].send('ca_cash_cluster_events', 'not an object');
    channels[0].send('ca_cash_cluster_events', [1, 2]);
    channels[0].send('ca_cash_cluster_events', undefined);
    expect(seen).toEqual([]);
    expect(feed.toPrometheus().join('\n')).toContain('poker_engine_change_feed_malformed_total 3');
    await feed.stop();
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'])(
    'a %s reports disconnected, removes the channel BEFORE recreating it, and reconnects (the drain cue)',
    async (status) => {
      vi.useFakeTimers();
      const { feed, channels, removed, states, errors } = harness();
      const seen: unknown[] = [];
      feed.on(ENGINE_CHANGE_FEED_CHANNELS.tournamentBountyObligations, (row) => seen.push(row));
      feed.start();
      await flush();
      channels[0].status!('SUBSCRIBED');
      channels[0].status!(status);
      expect(states).toEqual([true, false]);
      expect(errors).toEqual(['EngineChangeFeed.channel_lost']);
      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
      expect(removed).toEqual([channels[0]]);
      expect(channels).toHaveLength(2);
      channels[1].status!('SUBSCRIBED');
      expect(states).toEqual([true, false, true]);
      // A late status or frame from the retired channel is ignored.
      channels[0].status!('CHANNEL_ERROR');
      channels[0].send('ca_tournament_bounty_obligations', { id: 'a', state: 'pending' });
      expect(states).toEqual([true, false, true]);
      expect(seen).toEqual([]);
      channels[1].send('ca_tournament_bounty_obligations', { id: 'b', state: 'pending' });
      expect(seen).toEqual([{ id: 'b', state: 'pending' }]);
      await feed.stop();
    }
  );

  it('a join that never succeeds keeps retrying with backoff and never claims to be connected', async () => {
    vi.useFakeTimers();
    const { feed, channels, states } = harness();
    feed.start();
    await flush();
    channels[0].status!('CHANNEL_ERROR', new Error('Unauthorized'));
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    channels[1].status!('CHANNEL_ERROR');
    await vi.advanceTimersByTimeAsync(2_000);
    await flush();
    expect(channels).toHaveLength(3);
    expect(states).toEqual([]);
    await feed.stop();
    // Nothing reopens after stop.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(channels).toHaveLength(3);
  });
});

describe('the broadcast triggers send exactly what the handlers read', () => {
  it('pins the topic, events, payload fields and filters of migration 20261205191347', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const sql = readFileSync(
      join(
        process.cwd(),
        '..',
        'supabase/migrations/20261205191347_engine_change_feeds_broadcast_to_the_engine.sql'
      ),
      'utf8'
    );
    for (const channel of Object.values(ENGINE_CHANGE_FEED_CHANNELS))
      expect(sql).toContain(`v_channel := '${channel}'`);
    // The wake handler reads id, generation, tournament_id, reason, consumed_at.
    expect(sql).toContain('v_row jsonb := to_jsonb(NEW);');
    expect(sql).toContain('v_payload := v_row;');
    // Only rows the handlers would act on are signalled.
    expect(sql).toMatch(
      /AFTER INSERT OR UPDATE ON public\.tournament_manager_wakes\s+FOR EACH ROW\s+WHEN \(NEW\.consumed_at IS NULL\)/
    );
    expect(sql).toMatch(
      /AFTER INSERT OR UPDATE ON public\.tournament_bounty_obligations\s+FOR EACH ROW\s+WHEN \(NEW\.state IN \('pending', 'settled'\)\)/
    );
    expect(sql.replace(/\s+/g, ' ')).toContain(
      "jsonb_build_object('id', v_row->'id', 'tournament_id', v_row->'tournament_id', 'state', v_row->'state')"
    );
    expect(sql.replace(/\s+/g, ' ')).toContain(
      "jsonb_build_object('id', v_row->'id', 'game_id', v_row->'game_id', 'kind', v_row->'kind', 'at', v_row->'at')"
    );
    // A private broadcast on the fixed engine topic; never the notify lock.
    expect(sql).toContain(
      `PERFORM realtime.send(v_payload, v_channel, '${ENGINE_CHANGE_FEED_TOPIC}', true);`
    );
    const code = sql.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/pg_notify|\bNOTIFY\s/i);
    // Every writing role reaches realtime.messages; nobody may call it directly.
    expect(code).toContain('SECURITY DEFINER');
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION public.trg_notify_engine_change_feed() FROM PUBLIC, anon, authenticated, service_role;'
    );
    // Step 1 keeps every feed in the publication until the listener is live.
    expect(sql).not.toMatch(/DROP TABLE public\.(cash_cluster_events|tournament_)/);
  });
});
