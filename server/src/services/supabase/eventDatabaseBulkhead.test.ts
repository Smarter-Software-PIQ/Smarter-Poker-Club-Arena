import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_BACKOFF_MAX_MS,
  EVENT_DB_HEALTHY_RECOVERY_MS,
  EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT,
  EVENT_DB_HIGH_PRIORITY_BURST_LIMIT,
  EVENT_DB_IDLE_RESET_MS,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EVENT_DB_NON_HIGH_FRACTION,
  EVENT_DB_REBUY_MAX_IN_FLIGHT,
  EVENT_DB_SERIALIZED_REBUY_RPCS,
  EVENT_DB_SLOW_CALL_MS,
  EventDatabaseBulkhead,
  classifyEventDbConcurrencyLane,
  classifyEventDbFailure,
  classifyEventDbOutcome,
  classifyEventDbPriority,
  eventDbAdmissionPriority,
  getEventDbPriorityOverride,
  isExpectedRebuyPlayerBusy,
  runWithEventDbPriority,
  type EventDbConcurrencyLane,
  type EventDbPermit,
  type EventDbPriority,
} from './eventDatabaseBulkhead.js';

const STUCK = 'stuck-event';
// Date is what the fake clock moves.
const now = () => Date.now();
const quiet = () => new EventDatabaseBulkhead({ log: () => {}, random: () => 1, now });

/** Take a slot the way the fetch wrapper does, recording when it is admitted. */
function ask(
  bulkhead: EventDatabaseBulkhead,
  key: string,
  signal?: AbortSignal,
  priority?: EventDbPriority,
  lane?: EventDbConcurrencyLane
) {
  const call: { permit: EventDbPermit | null; error: unknown; sync: boolean } = {
    permit: null,
    error: null,
    sync: false,
  };
  const admitted = bulkhead.acquire(key, signal, priority, lane);
  if (admitted instanceof Promise) {
    admitted.then(
      (permit) => {
        call.permit = permit;
      },
      (error) => {
        call.error = error;
      }
    );
  } else {
    call.permit = admitted;
    call.sync = true;
  }
  return call;
}

/** A 'slow' answer the bulkhead's own clock agrees with: the call was out for
 * the slow mark. A 'slow' label on a call it saw out for less is not believed. */
function releaseSlow(bulkhead: EventDatabaseBulkhead, permit: EventDbPermit): void {
  permit.admittedAt = now() - EVENT_DB_SLOW_CALL_MS;
  bulkhead.release(permit, 'slow');
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 18, 0, 0) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the limits fit the pool', () => {
  it('leaves 40% of the pool no tournament can take, and one event at most 40% of it', () => {
    // 2026-12-13: the pool fell 100 -> 40 at the 2XL cutover while these stayed 24 / 60, so one event and its
    // rebuy convoy filled the whole pool. They are fractions of DB_POOL_SIZE now, and must stay so.
    expect(DB_POOL_SIZE - ALL_EVENTS_DB_MAX_IN_FLIGHT).toBeGreaterThanOrEqual(
      Math.ceil(DB_POOL_SIZE * 0.4)
    );
    expect(EVENT_DB_MAX_IN_FLIGHT).toBeLessThanOrEqual(Math.floor(DB_POOL_SIZE * 0.4));
    expect(EVENT_DB_MAX_IN_FLIGHT).toBeLessThan(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT).toBeLessThan(DB_POOL_SIZE);
    expect(EVENT_DB_MIN_IN_FLIGHT).toBeLessThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
    expect(EVENT_DB_MIN_IN_FLIGHT).toBeGreaterThanOrEqual(1);
  });
});

describe('a healthy event is never delayed', () => {
  it('admits every call under the bound synchronously, with no timer', () => {
    const bulkhead = quiet();
    for (let i = 0; i < EVENT_DB_MAX_IN_FLIGHT; i++) {
      expect(ask(bulkhead, 'healthy', undefined, 'high').sync).toBe(true);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgets an event once it is idle at its full bound', () => {
    const bulkhead = quiet();
    const call = ask(bulkhead, 'healthy');
    bulkhead.release(call.permit!, 'ok');
    expect(bulkhead.snapshot().events).toHaveLength(0);
  });
});

describe('a stuck event', () => {
  it('never holds more than its bound, however many calls it makes', async () => {
    const bulkhead = quiet();
    const calls = Array.from({ length: 200 }, () => ask(bulkhead, STUCK, undefined, 'high'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((c) => c.permit).length).toBe(EVENT_DB_MAX_IN_FLIGHT);
    const state = bulkhead.snapshot();
    expect(state.totalInFlight).toBe(EVENT_DB_MAX_IN_FLIGHT);
    expect(state.events[0].parked).toBe(200 - EVENT_DB_MAX_IN_FLIGHT);
  });

  it('leaves every other event flowing without a wait', async () => {
    const bulkhead = quiet();
    for (let i = 0; i < 200; i++) ask(bulkhead, STUCK, undefined, 'high');
    // Whatever the stuck event cannot take of the all-events bound is free for the others, at once.
    const room = ALL_EVENTS_DB_MAX_IN_FLIGHT - EVENT_DB_MAX_IN_FLIGHT;
    expect(room).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < room; i++) {
      expect(ask(bulkhead, `other-${i % 4}`, undefined, 'high').sync).toBe(true);
    }
  });

  it('settles at the floor once its answers come back slow or cancelled', async () => {
    const bulkhead = quiet();
    const calls = Array.from({ length: 200 }, () => ask(bulkhead, STUCK, undefined, 'high'));
    // Each second, every admitted call times out and the parked ones take over.
    for (let second = 0; second < 8; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      for (const call of calls) if (call.permit) bulkhead.release(call.permit, 'congested');
    }
    await vi.advanceTimersByTimeAsync(EVENT_DB_BACKOFF_MAX_MS);
    const event = bulkhead.snapshot().events[0];
    expect(event.limit).toBe(EVENT_DB_MIN_IN_FLIGHT);
    expect(event.inFlight + event.cooling).toBeLessThanOrEqual(EVENT_DB_MIN_IN_FLIGHT);
    expect(bulkhead.snapshot().totalInFlight).toBeLessThanOrEqual(EVENT_DB_MIN_IN_FLIGHT);
  });

  it('holds a refused slot closed for a bounded pause before the next call', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      random: () => 1,
      maxPerEvent: 1,
      minPerEvent: 1,
    });
    const first = ask(bulkhead, STUCK);
    const second = ask(bulkhead, STUCK);
    bulkhead.release(first.permit!, 'congested');
    await vi.advanceTimersByTimeAsync(99);
    expect(second.permit).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(second.permit).not.toBeNull();
    // Many refusals in a row never pause longer than the stated maximum.
    let current = second;
    for (let i = 0; i < 12; i++) {
      const next = ask(bulkhead, STUCK);
      bulkhead.release(current.permit!, 'congested');
      await vi.advanceTimersByTimeAsync(EVENT_DB_BACKOFF_MAX_MS);
      expect(next.permit).not.toBeNull();
      current = next;
    }
  });

  it('gets its full bound back from good answers', async () => {
    const bulkhead = quiet();
    // Sustained slowness (slowStreak >= 2) halves 24 -> 12, then after 1 s -> 6.
    let call = ask(bulkhead, STUCK);
    releaseSlow(bulkhead, call.permit!);
    call = ask(bulkhead, STUCK);
    releaseSlow(bulkhead, call.permit!);
    expect(bulkhead.snapshot().events[0].limit).toBe(Math.floor(EVENT_DB_MAX_IN_FLIGHT / 2));
    await vi.advanceTimersByTimeAsync(1_000);
    call = ask(bulkhead, STUCK);
    releaseSlow(bulkhead, call.permit!);
    expect(bulkhead.snapshot().events[0].limit).toBe(EVENT_DB_MIN_IN_FLIGHT);
    for (let i = 0; i < 400; i++) {
      call = ask(bulkhead, STUCK);
      expect(call.sync).toBe(true);
      bulkhead.release(call.permit!, 'ok');
    }
    // Idle at the full bound again, so the event is forgotten.
    expect(bulkhead.snapshot().events).toHaveLength(0);
  });

  it('does not halve a healthy event bound on a single isolated slow outlier, but halves on sustained slow streak >= 2 (1e532243)', async () => {
    const bulkhead = quiet();
    // Single slow call at inFlight=0 (e.g. vacuum tick or single rebuy): keeps full bound 24.
    const quietSlow = ask(bulkhead, 'quiet-slow');
    releaseSlow(bulkhead, quietSlow.permit!);
    expect(bulkhead.snapshot().events.find((e) => e.key === 'quiet-slow')!.limit).toBe(
      EVENT_DB_MAX_IN_FLIGHT
    );
    // A following ok answer resets slowStreak so the idle event is forgotten.
    const quietOk = ask(bulkhead, 'quiet-slow');
    bulkhead.release(quietOk.permit!, 'ok');
    expect(bulkhead.snapshot().events).toHaveLength(0);

    // Single slow call on an active 40-table tournament (20 inFlight): keeps full bound 24.
    const active = Array.from({ length: 20 }, () => ask(bulkhead, 'active-40-tables'));
    releaseSlow(bulkhead, active[0].permit!);
    expect(bulkhead.snapshot().events.find((e) => e.key === 'active-40-tables')!.limit).toBe(
      EVENT_DB_MAX_IN_FLIGHT
    );
    // An ok answer resets the slow streak so another isolated outlier later still does not halve.
    bulkhead.release(active[1].permit!, 'ok');
    releaseSlow(bulkhead, active[2].permit!);
    expect(bulkhead.snapshot().events.find((e) => e.key === 'active-40-tables')!.limit).toBe(
      EVENT_DB_MAX_IN_FLIGHT
    );

    // Two consecutive slow answers DO halve 24 -> 12.
    releaseSlow(bulkhead, active[3].permit!);
    expect(bulkhead.snapshot().events.find((e) => e.key === 'active-40-tables')!.limit).toBe(
      Math.floor(EVENT_DB_MAX_IN_FLIGHT / 2)
    );
  });

  it('does not halve the bound on a single isolated congested refusal at low concurrency, but halves on streak >= 2 or active load', async () => {
    const bulkhead = quiet();
    // Isolated 40001 at inFlight=0: cools one slot, keeps full bound 24.
    const lone = ask(bulkhead, 'quiet-event');
    bulkhead.release(lone.permit!, 'congested');
    expect(bulkhead.snapshot().events[0].limit).toBe(EVENT_DB_MAX_IN_FLIGHT);
    expect(bulkhead.snapshot().events[0].cooling).toBe(1);
    await vi.advanceTimersByTimeAsync(EVENT_DB_BACKOFF_MAX_MS);
    expect(bulkhead.snapshot().events).toHaveLength(0);

    // Two consecutive congested refusals at low concurrency DO halve 24 -> 12.
    const c1 = ask(bulkhead, 'streak-event');
    bulkhead.release(c1.permit!, 'congested');
    expect(bulkhead.snapshot().events[0].limit).toBe(EVENT_DB_MAX_IN_FLIGHT);
    const c2 = ask(bulkhead, 'streak-event');
    bulkhead.release(c2.permit!, 'congested');
    expect(bulkhead.snapshot().events[0].limit).toBe(Math.floor(EVENT_DB_MAX_IN_FLIGHT / 2));

    // Active concurrency (>= minPerEvent still in flight) halves on the first congested answer.
    const active = Array.from({ length: EVENT_DB_MIN_IN_FLIGHT + 1 }, () =>
      ask(bulkhead, 'busy-event')
    );
    bulkhead.release(active[0].permit!, 'congested');
    const busy = bulkhead.snapshot().events.find((e) => e.key === 'busy-event')!;
    expect(busy.limit).toBe(Math.floor(EVENT_DB_MAX_IN_FLIGHT / 2));
  });
});

describe('parked calls', () => {
  it('logs the true parked queue depth (parked=1, never parked=0) when parking the first call', () => {
    const lines: string[] = [];
    const bulkhead = new EventDatabaseBulkhead({
      log: (line) => lines.push(line),
      now,
      maxPerEvent: 1,
      minPerEvent: 1,
    });
    const first = ask(bulkhead, STUCK);
    void bulkhead.acquire(STUCK);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('is parking calls');
    expect(lines[0]).toContain('parked=1');
    expect(lines[0]).not.toContain('parked=0');
    bulkhead.release(first.permit!, 'ok');
  });
  it('leave in the order they arrived', async () => {
    const bulkhead = new EventDatabaseBulkhead({ log: () => {}, maxPerEvent: 1, minPerEvent: 1 });
    const order: number[] = [];
    const first = ask(bulkhead, STUCK);
    const parked = [1, 2, 3].map((n) => {
      const admitted = bulkhead.acquire(STUCK) as Promise<EventDbPermit>;
      return admitted.then((permit) => {
        order.push(n);
        return permit;
      });
    });
    bulkhead.release(first.permit!, 'ok');
    for (const next of parked) bulkhead.release(await next, 'ok');
    expect(order).toEqual([1, 2, 3]);
  });

  it('end with the caller own abort reason and free nothing they never held', async () => {
    const bulkhead = new EventDatabaseBulkhead({ log: () => {}, maxPerEvent: 1, minPerEvent: 1 });
    const held = ask(bulkhead, STUCK);
    const deadline = new AbortController();
    const parked = ask(bulkhead, STUCK, deadline.signal);
    deadline.abort(new Error('supabase_timeout'));
    await vi.advanceTimersByTimeAsync(0);
    expect((parked.error as Error).message).toBe('supabase_timeout');
    expect(bulkhead.snapshot().totalInFlight).toBe(1);
    expect(bulkhead.snapshot().events[0].parked).toBe(0);
    bulkhead.release(held.permit!, 'ok');
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
  });

  it('share the all events total one slot each in turn', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      maxPerEvent: 4,
      minPerEvent: 1,
      maxAllEvents: 4,
    });
    const big = Array.from({ length: 4 }, () => ask(bulkhead, 'big'));
    const bigParked = Array.from({ length: 6 }, () => ask(bulkhead, 'big'));
    const small = [ask(bulkhead, 'small-a'), ask(bulkhead, 'small-b')];
    // Three slots free: the big event was first in line, the small ones are not starved.
    for (let i = 0; i < 3; i++) bulkhead.release(big[i].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(small.every((c) => c.permit)).toBe(true);
    expect(bigParked.filter((c) => c.permit).length).toBe(1);
    expect(bulkhead.snapshot().totalInFlight).toBe(4);
  });

  it('gives the very first freed global slot to a starved zero-in-flight tournament ahead of saturated MTTs (incident 1e532243)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      maxPerEvent: 24,
      minPerEvent: 6,
      maxAllEvents: 48,
    });
    // Two large MTTs saturate all 48 global slots (including reserved high headroom) and park deep queues first.
    const big1Active = Array.from({ length: 24 }, () => ask(bulkhead, 'mtt-1', undefined, 'high'));
    const big2Active = Array.from({ length: 24 }, () => ask(bulkhead, 'mtt-2', undefined, 'high'));
    const big1Parked = Array.from({ length: 5 }, () => ask(bulkhead, 'mtt-1', undefined, 'high'));
    const big2Parked = Array.from({ length: 5 }, () => ask(bulkhead, 'mtt-2', undefined, 'high'));
    // Two small tournaments arrive later with 0 in-flight slots.
    const smallA = ask(bulkhead, 'small-a', undefined, 'high');
    const smallB = ask(bulkhead, 'small-b', undefined, 'high');
    expect(smallA.permit).toBeNull();
    expect(smallB.permit).toBeNull();

    // Release ONE slot from mtt-1: small-a (inFlight=0) MUST take it immediately,
    // not mtt-1 (inFlight=23) or mtt-2 (inFlight=24) even though they parked earlier.
    bulkhead.release(big1Active[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(smallA.permit).not.toBeNull();
    expect(smallB.permit).toBeNull();
    expect(big1Parked.some((c) => c.permit !== null)).toBe(false);
    expect(big2Parked.some((c) => c.permit !== null)).toBe(false);

    // Release ONE slot from mtt-2: small-b (inFlight=0) takes it next.
    bulkhead.release(big2Active[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(smallB.permit).not.toBeNull();
    expect(big1Parked.some((c) => c.permit !== null)).toBe(false);
    expect(big2Parked.some((c) => c.permit !== null)).toBe(false);
    expect(bulkhead.snapshot().totalInFlight).toBe(48);
  });
});

describe('shutdown', () => {
  it('releases every parked call, clears its timers and stops counting', async () => {
    const bulkhead = quiet();
    const calls = Array.from({ length: 60 }, () => ask(bulkhead, STUCK));
    bulkhead.release(calls[0].permit!, 'congested');
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.every((c) => c.permit)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(ask(bulkhead, STUCK).sync).toBe(true);
    for (const call of calls) bulkhead.release(call.permit!, 'ok');
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
  });
});

describe('what an answer says about the lane', () => {
  it('reads lock, statement and serialization refusals as congestion', () => {
    for (const code of ['57014', '55P03', '40001', '40P01', 'PGRST003'])
      expect(classifyEventDbOutcome(500, code, 10)).toBe('congested');
    expect(classifyEventDbOutcome(504, undefined, 10)).toBe('congested');
    expect(classifyEventDbOutcome(200, undefined, 10)).toBe('ok');
    expect(classifyEventDbOutcome(200, undefined, 2_500)).toBe('slow');
    expect(classifyEventDbOutcome(400, 'P0001', 10)).toBe('ok');
    expect(classifyEventDbOutcome(500, 'XX000', 10)).toBe('neutral');
    // Our own deadline is congestion only when the database held the call
    // (queueWaitIsNotDatabaseSlowness.law.test.ts).
    expect(classifyEventDbFailure(new Error('supabase_timeout'), 10)).toBe('neutral');
    expect(classifyEventDbFailure(new Error('supabase_timeout'), 15_000)).toBe('congested');
    expect(classifyEventDbFailure(new TypeError('fetch failed'), 10)).toBe('neutral');
    // A caller's own short AbortSignal.timeout (e.g. 1500 ms on an observe-only
    // memory read) is below EVENT_DB_SLOW_CALL_MS and must not halve the
    // tournament's bulkhead; once it actually waited >= EVENT_DB_SLOW_CALL_MS
    // it still counts as congestion.
    const shortCallerTimeout = Object.assign(
      new Error('The operation was aborted due to timeout'),
      {
        name: 'TimeoutError',
      }
    );
    expect(classifyEventDbFailure(shortCallerTimeout, 1_500)).toBe('neutral');
    expect(classifyEventDbFailure(shortCallerTimeout, 2_000)).toBe('congested');
  });
});

describe('Prometheus exposition', () => {
  it('emits zero-seeded bounded series on cold start and tracks load, timeouts, refusals and open state', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      maxPerEvent: 2,
      minPerEvent: 1,
      maxAllEvents: 4,
      maxParked: 1,
    });
    const cold = bulkhead.toPrometheusLines().join('\n');
    expect(cold).toContain('poker_event_db_bulkhead_open 0');
    expect(cold).toContain('poker_event_db_bulkhead_in_flight 0');
    expect(cold).toContain('poker_event_db_bulkhead_parked_current 0');
    expect(cold).toContain('poker_event_db_bulkhead_cooling_current 0');
    expect(cold).toContain('poker_event_db_bulkhead_active_events 0');
    expect(cold).toContain('poker_event_db_bulkhead_throttled_events 0');
    expect(cold).toContain('poker_event_db_bulkhead_parked_total 0');
    expect(cold).toContain('poker_event_db_bulkhead_park_timeouts_total 0');
    expect(cold).toContain('poker_event_db_bulkhead_refused_full_total 0');

    // Fill 2 slots, park 1 with abort signal, refuse 1 on full queue, trigger congestion cooling.
    const a = ask(bulkhead, STUCK);
    const b = ask(bulkhead, STUCK);
    const ac = new AbortController();
    const parked = ask(bulkhead, STUCK, ac.signal);
    expect(() => bulkhead.acquire(STUCK)).toThrow('supabase_timeout');

    ac.abort(new Error('supabase_timeout'));
    await vi.advanceTimersByTimeAsync(0);
    expect(parked.error).toBeInstanceOf(Error);

    bulkhead.release(a.permit!, 'congested');
    const hot = bulkhead.toPrometheusLines().join('\n');
    expect(hot).toContain('poker_event_db_bulkhead_open 0');
    expect(hot).toContain('poker_event_db_bulkhead_in_flight 1');
    expect(hot).toContain('poker_event_db_bulkhead_cooling_current 1');
    expect(hot).toContain('poker_event_db_bulkhead_active_events 1');
    expect(hot).toContain('poker_event_db_bulkhead_throttled_events 1');
    expect(hot).toContain('poker_event_db_bulkhead_parked_total 1');
    expect(hot).toContain('poker_event_db_bulkhead_park_timeouts_total 1');
    expect(hot).toContain('poker_event_db_bulkhead_refused_full_total 1');
    // Zero unbounded per-event labels in Prometheus exposition.
    expect(hot).not.toContain(STUCK);

    bulkhead.openForShutdown();
    bulkhead.release(b.permit!, 'ok');
    const afterOpen = bulkhead.toPrometheusLines().join('\n');
    expect(afterOpen).toContain('poker_event_db_bulkhead_open 1');
    expect(afterOpen).toContain('poker_event_db_bulkhead_in_flight 0');
  });
});

describe('priority queueing for hand-path and seat-move RPCs (1e532243)', () => {
  it('classifies hand-lifecycle, settlement, and atomic seat-move RPCs as high priority and table scans as normal', () => {
    const base = 'https://example.supabase.co';
    for (const rpc of [
      'fn_f06_allocate_hand_number',
      'fn_f06_hand_number_state',
      'fn_f06_begin_hand',
      'fn_f06_retain_hand_continuation',
      'fn_f06_claim_hand_continuation',
      'fn_f06_finish_hand',
      'fn_next_hand_number',
      'fn_time_bank_allowance_v2',
      'fn_time_bank_allowance',
      'fn_consume_time_bank',
      'fn_ca_operator_floor_state',
      'fn_ca_resolve_unbound_pending_addons',
      'insert_hole_cards',
      'fn_ca_commit_hand_settlement',
      'fn_ca_process_hand_post_commit_obligations',
      'fn_move_tournament_player',
    ]) {
      expect(classifyEventDbPriority(`${base}/rest/v1/rpc/${rpc}`), rpc).toBe('high');
      expect(classifyEventDbPriority(new URL(`${base}/rest/v1/rpc/${rpc}?select=*`)), rpc).toBe(
        'high'
      );
      expect(classifyEventDbPriority(new Request(`${base}/rest/v1/rpc/${rpc}`)), rpc).toBe('high');
    }

    // Detached crash-recovery snapshots run via detachTableWork and must not
    // head-of-line block between-hands high-priority RPCs (5dce66d5).
    for (const rpc of ['save_hand_state_snapshot', 'complete_hand_snapshot']) {
      expect(classifyEventDbPriority(`${base}/rest/v1/rpc/${rpc}`), rpc).toBe('midhand');
      expect(classifyEventDbPriority(new URL(`${base}/rest/v1/rpc/${rpc}?select=*`)), rpc).toBe(
        'midhand'
      );
      expect(classifyEventDbPriority(new Request(`${base}/rest/v1/rpc/${rpc}`)), rpc).toBe(
        'midhand'
      );
    }

    for (const url of [
      `${base}/rest/v1/tables?tournament_id=eq.123`,
      `${base}/rest/v1/table_seats?left_at=is.null`,
      `${base}/rest/v1/tournament_players?status=eq.playing`,
      `${base}/rest/v1/rpc/fn_f06_discover_breaks`,
      `${base}/rest/v1/rpc/process_tournament_rebuy`,
      `${base}/rest/v1/rpc/fn_ensure_late_registration_capacity`,
    ]) {
      expect(classifyEventDbPriority(url), url).toBe('normal');
    }
  });

  it('admits high-priority hand/move calls ahead of queued normal background scans while preserving FIFO per tier', async () => {
    const bulkhead = new EventDatabaseBulkhead({ log: () => {}, maxPerEvent: 1, minPerEvent: 1 });
    const order: string[] = [];
    const holder = ask(bulkhead, STUCK);

    const enqueue = (label: string, priority: EventDbPriority) =>
      (bulkhead.acquire(STUCK, undefined, priority) as Promise<EventDbPermit>).then((permit) => {
        order.push(label);
        return permit;
      });

    const n1 = enqueue('normal-1', 'normal');
    const n2 = enqueue('normal-2', 'normal');
    const h1 = enqueue('high-1', 'high');
    const h2 = enqueue('high-2', 'high');

    bulkhead.release(holder.permit!, 'ok');
    bulkhead.release(await h1, 'ok');
    bulkhead.release(await h2, 'ok');
    bulkhead.release(await n1, 'ok');
    bulkhead.release(await n2, 'ok');

    expect(order).toEqual(['high-1', 'high-2', 'normal-1', 'normal-2']);
  });

  it('enforces bounded anti-starvation so normal sweeps always advance after EVENT_DB_HIGH_PRIORITY_BURST_LIMIT high calls', async () => {
    const bulkhead = new EventDatabaseBulkhead({ log: () => {}, maxPerEvent: 1, minPerEvent: 1 });
    const order: string[] = [];
    const holder = ask(bulkhead, STUCK);

    const waiters: Array<Promise<EventDbPermit>> = [];
    const enqueue = (label: string, priority: EventDbPriority) => {
      const p = (bulkhead.acquire(STUCK, undefined, priority) as Promise<EventDbPermit>).then(
        (permit) => {
          order.push(label);
          return permit;
        }
      );
      waiters.push(p);
      return p;
    };

    const n1 = enqueue('normal-1', 'normal');
    const n2 = enqueue('normal-2', 'normal');
    const highs = Array.from({ length: EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 2 }, (_, i) =>
      enqueue(`high-${i + 1}`, 'high')
    );

    // Release one permit at a time in the exact order waiters are admitted.
    let nextPermit: EventDbPermit = holder.permit!;
    const releaseNext = async (p: Promise<EventDbPermit>) => {
      bulkhead.release(nextPermit, 'ok');
      nextPermit = await p;
    };
    for (let i = 0; i < EVENT_DB_HIGH_PRIORITY_BURST_LIMIT; i++) await releaseNext(highs[i]);
    // After EVENT_DB_HIGH_PRIORITY_BURST_LIMIT consecutive high admissions, normal-1 MUST go next.
    await releaseNext(n1);
    await releaseNext(highs[EVENT_DB_HIGH_PRIORITY_BURST_LIMIT]);
    await releaseNext(highs[EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 1]);
    await releaseNext(n2);
    bulkhead.release(nextPermit, 'ok');

    expect(order).toEqual([
      'high-1',
      'high-2',
      'high-3',
      'high-4',
      'normal-1',
      'high-5',
      'high-6',
      'normal-2',
    ]);
  });

  it('aborts a parked high-priority call cleanly, counts combined queue capacity, and drains both queues on shutdown', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      maxPerEvent: 1,
      minPerEvent: 1,
      maxParked: 2,
    });
    const holder = ask(bulkhead, STUCK);
    const ac = new AbortController();
    const parkedHigh = ask(bulkhead, STUCK, ac.signal, 'high');
    const parkedNormal = ask(bulkhead, STUCK, undefined, 'normal');

    // Combined high(1) + normal(1) hits maxParked(2).
    expect(() => bulkhead.acquire(STUCK, undefined, 'high')).toThrow('supabase_timeout');

    ac.abort(new Error('supabase_timeout'));
    await vi.advanceTimersByTimeAsync(0);
    expect(parkedHigh.error).toBeInstanceOf(Error);
    expect(bulkhead.snapshot().parkTimeoutsTotal).toBe(1);
    expect(bulkhead.snapshot().events[0].parked).toBe(1);

    const secondHigh = ask(bulkhead, STUCK, undefined, 'high');
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(secondHigh.permit?.key).toBeNull();
    expect(parkedNormal.permit?.key).toBeNull();
    bulkhead.release(holder.permit!, 'ok');
  });

  it('exposes zero-seeded per-priority queue-wait histograms, parked counts, and oldest-parked gauges on /metrics', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 1,
      minPerEvent: 1,
    });
    const cold = bulkhead.toPrometheusLines().join('\n');
    expect(cold).toContain('poker_event_db_bulkhead_parked_by_priority{priority="high"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_parked_by_priority{priority="normal"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_oldest_parked_ms{priority="high"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_oldest_parked_ms{priority="normal"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="high"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="normal"} 0');

    const holder = ask(bulkhead, STUCK);
    const n1 = ask(bulkhead, STUCK, undefined, 'normal');
    await vi.advanceTimersByTimeAsync(40);
    const h1 = ask(bulkhead, STUCK, undefined, 'high');
    await vi.advanceTimersByTimeAsync(15);

    const parked = bulkhead.toPrometheusLines().join('\n');
    expect(parked).toContain('poker_event_db_bulkhead_parked_by_priority{priority="high"} 1');
    expect(parked).toContain('poker_event_db_bulkhead_parked_by_priority{priority="normal"} 1');
    expect(parked).toContain('poker_event_db_bulkhead_oldest_parked_ms{priority="high"} 15');
    expect(parked).toContain('poker_event_db_bulkhead_oldest_parked_ms{priority="normal"} 55');

    // High is admitted after 15 ms; normal is admitted 25 ms later (80 ms total wait).
    bulkhead.release(holder.permit!, 'ok');
    await vi.advanceTimersByTimeAsync(25);
    bulkhead.release(h1.permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    bulkhead.release(n1.permit!, 'ok');

    const after = bulkhead.toPrometheusLines().join('\n');
    expect(after).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="high"} 1');
    expect(after).toContain('poker_event_db_bulkhead_queue_wait_ms_sum{priority="high"} 15');
    expect(after).toContain(
      'poker_event_db_bulkhead_queue_wait_ms_bucket{priority="high",le="25"} 1'
    );
    expect(after).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="normal"} 1');
    expect(after).toContain('poker_event_db_bulkhead_queue_wait_ms_sum{priority="normal"} 80');
    expect(after).toContain(
      'poker_event_db_bulkhead_queue_wait_ms_bucket{priority="normal",le="100"} 1'
    );
    expect(after).not.toContain(STUCK);
  });

  it('recovers a throttled event via time-based healthy steps and resets idle throttled events so /metrics never stays stuck', async () => {
    const bulkhead = quiet();
    // Sustained slowness halves the full bound.
    const half = Math.floor(EVENT_DB_MAX_IN_FLIGHT / 2);
    let call = ask(bulkhead, STUCK);
    releaseSlow(bulkhead, call.permit!);
    call = ask(bulkhead, STUCK);
    releaseSlow(bulkhead, call.permit!);
    expect(bulkhead.snapshot().events[0].limit).toBe(half);
    expect(bulkhead.toPrometheusLines().join('\n')).toContain(
      'poker_event_db_bulkhead_throttled_events 1'
    );

    // One healthy window (30 s) steps active limit up by +2 even with a single call.
    await vi.advanceTimersByTimeAsync(EVENT_DB_HEALTHY_RECOVERY_MS);
    call = ask(bulkhead, STUCK);
    expect(bulkhead.snapshot().events[0].limit).toBe(half + 2);
    bulkhead.release(call.permit!, 'ok');

    // Another healthy window (30 s) steps up by +2 again.
    await vi.advanceTimersByTimeAsync(EVENT_DB_HEALTHY_RECOVERY_MS);
    expect(bulkhead.snapshot().events[0].limit).toBe(half + 4);

    // An idle window of EVENT_DB_IDLE_RESET_MS (120 s) restores full bound and evicts the idle entry.
    await vi.advanceTimersByTimeAsync(EVENT_DB_IDLE_RESET_MS);
    expect(bulkhead.snapshot().events).toHaveLength(0);
    expect(bulkhead.toPrometheusLines().join('\n')).toContain(
      'poker_event_db_bulkhead_throttled_events 0'
    );
  });

  it('propagates runWithEventDbPriority override across async boundaries and restores undefined outside', async () => {
    expect(getEventDbPriorityOverride()).toBeUndefined();
    const seen = await runWithEventDbPriority('high', async () => {
      await Promise.resolve();
      return getEventDbPriorityOverride();
    });
    expect(seen).toBe('high');
    expect(getEventDbPriorityOverride()).toBeUndefined();
  });

  it('orders between-hands high strictly ahead of midhand continuations, and midhand ahead of normal sweeps with bounded anti-starvation and midhand metrics (1e532243 Phase 6)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 1,
      minPerEvent: 1,
    });
    const cold = bulkhead.toPrometheusLines().join('\n');
    expect(cold).toContain('poker_event_db_bulkhead_parked_by_priority{priority="midhand"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_oldest_parked_ms{priority="midhand"} 0');
    expect(cold).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="midhand"} 0');

    const order: string[] = [];
    const holder = ask(bulkhead, STUCK);
    const enqueue = (label: string, priority: EventDbPriority) =>
      (bulkhead.acquire(STUCK, undefined, priority) as Promise<EventDbPermit>).then((permit) => {
        order.push(label);
        return permit;
      });

    const n1 = enqueue('normal-1', 'normal');
    await vi.advanceTimersByTimeAsync(10);
    const m1 = enqueue('midhand-1', 'midhand');
    const m2 = enqueue('midhand-2', 'midhand');
    await vi.advanceTimersByTimeAsync(10);
    const h1 = enqueue('high-1', 'high');
    const h2 = enqueue('high-2', 'high');

    const parkedLines = bulkhead.toPrometheusLines().join('\n');
    expect(parkedLines).toContain(
      'poker_event_db_bulkhead_parked_by_priority{priority="midhand"} 2'
    );
    expect(parkedLines).toContain(
      'poker_event_db_bulkhead_oldest_parked_ms{priority="midhand"} 10'
    );

    bulkhead.release(holder.permit!, 'ok');
    bulkhead.release(await h1, 'ok');
    bulkhead.release(await h2, 'ok');
    bulkhead.release(await m1, 'ok');
    bulkhead.release(await m2, 'ok');
    bulkhead.release(await n1, 'ok');

    expect(order).toEqual(['high-1', 'high-2', 'midhand-1', 'midhand-2', 'normal-1']);
    const afterLines = bulkhead.toPrometheusLines().join('\n');
    expect(afterLines).toContain(
      'poker_event_db_bulkhead_queue_wait_ms_count{priority="midhand"} 2'
    );

    // Midhand waiter abort & shutdown cleanup leave zero leaked slots.
    const hold2 = ask(bulkhead, STUCK);
    const ac = new AbortController();
    const abortedMid = ask(bulkhead, STUCK, ac.signal, 'midhand');
    const shutdownMid = ask(bulkhead, STUCK, undefined, 'midhand');
    ac.abort(new Error('supabase_timeout'));
    await vi.advanceTimersByTimeAsync(0);
    expect(abortedMid.error).toBeInstanceOf(Error);
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(shutdownMid.permit?.key).toBeNull();
    bulkhead.release(hold2.permit!, 'ok');
  });

  it('prefers an active event with a ready high-priority waiter over an active event with only normal waiters, while keeping idle events first (2026-12-14)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 4,
      minPerEvent: 2,
      maxAllEvents: 5,
    });
    // Event A (e.g. Prime Time Free Buy) holds 2 slots; Event B (e.g. Nightly 35K) holds 3 slots.
    // Global cap (5) is saturated.
    const aHolds = [ask(bulkhead, 'mtt-a'), ask(bulkhead, 'mtt-a')];
    const bHolds = [ask(bulkhead, 'mtt-b'), ask(bulkhead, 'mtt-b'), ask(bulkhead, 'mtt-b')];
    expect(aHolds.every((c) => c.permit !== null)).toBe(true);
    expect(bHolds.every((c) => c.permit !== null)).toBe(true);

    // Event A parks a normal rebuy/sweep call (inFlight=2).
    // Event B parks a high-priority between-hands call (inFlight=3).
    const aNormal = ask(bulkhead, 'mtt-a', undefined, 'normal');
    const bHigh = ask(bulkhead, 'mtt-b', undefined, 'high');
    expect(aNormal.permit).toBeNull();
    expect(bHigh.permit).toBeNull();

    // Release 1 slot from Event A (now mtt-a inFlight=1, mtt-b inFlight=3).
    // Event B's high-priority call MUST win over Event A's normal call.
    bulkhead.release(aHolds[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(bHigh.permit).not.toBeNull();
    expect(aNormal.permit).toBeNull();

    // Now an idle Event C (inFlight=0) parks a normal call, while Event B parks another high call.
    const cIdleNormal = ask(bulkhead, 'mtt-c', undefined, 'normal');
    const bHigh2 = ask(bulkhead, 'mtt-b', undefined, 'high');
    expect(cIdleNormal.permit).toBeNull();
    expect(bHigh2.permit).toBeNull();

    // Releasing a slot MUST still serve idle Event C first (no small-event starvation).
    bulkhead.release(bHolds[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(cIdleNormal.permit).not.toBeNull();
    expect(bHigh2.permit).toBeNull();

    // Next freed slot goes to Event B's high-priority call over Event A's normal call.
    bulkhead.release(bHolds[1].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(bHigh2.permit).not.toBeNull();
    expect(aNormal.permit).toBeNull();

    // Cleanup
    bulkhead.release(aHolds[1].permit!, 'ok');
    bulkhead.release(bHolds[2].permit!, 'ok');
    bulkhead.release(bHigh.permit!, 'ok');
    bulkhead.release(bHigh2.permit!, 'ok');
    bulkhead.release(cIdleNormal.permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(aNormal.permit).not.toBeNull();
    bulkhead.release(aNormal.permit!, 'ok');
  });

  it('bounds serialized process_tournament_rebuy storms per event and globally so live hand-path calls never starve (2026-12-14)', async () => {
    const base = 'https://example.supabase.co';
    expect(classifyEventDbConcurrencyLane(`${base}/rest/v1/rpc/process_tournament_rebuy`)).toBe(
      'serialized_rebuy'
    );
    expect(
      classifyEventDbConcurrencyLane(new Request(`${base}/rest/v1/rpc/process_tournament_rebuy`))
    ).toBe('serialized_rebuy');
    expect(classifyEventDbConcurrencyLane(`${base}/rest/v1/rpc/fn_f06_begin_hand`)).toBe('general');
    expect(
      classifyEventDbConcurrencyLane(`${base}/rest/v1/rpc/fn_f06_retain_hand_continuation`)
    ).toBe('general');
    expect(classifyEventDbPriority(`${base}/rest/v1/rpc/fn_decline_tournament_rebuy`)).toBe('high');
    // Matches TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY = 3
    expect(EVENT_DB_REBUY_MAX_IN_FLIGHT).toBe(3);
    expect(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT).toBe(9);

    const bulkhead = quiet();
    // 20 simultaneous process_tournament_rebuy calls hit one tournament (e.g. Prime Time Free Buy).
    const rebuys = Array.from({ length: 20 }, () =>
      ask(bulkhead, 'mtt-free-buy', undefined, 'normal', 'serialized_rebuy')
    );
    expect(rebuys.filter((r) => r.permit !== null)).toHaveLength(EVENT_DB_REBUY_MAX_IN_FLIGHT);
    expect(bulkhead.snapshot().events[0].parked).toBe(20 - EVENT_DB_REBUY_MAX_IN_FLIGHT);

    // Despite 17 rebuys parked in rebuyQueue, live high and midhand calls MUST
    // still acquire the remaining 13/16 per-event slots synchronously (0 ms wait)!
    const handHigh = ask(bulkhead, 'mtt-free-buy', undefined, 'high', 'general');
    const actionMid = ask(bulkhead, 'mtt-free-buy', undefined, 'midhand', 'general');
    expect(handHigh.sync).toBe(true);
    expect(actionMid.sync).toBe(true);
    bulkhead.release(handHigh.permit!, 'ok');
    bulkhead.release(actionMid.permit!, 'ok');

    // Slow (200 OK) serialized rebuys must NOT halve the event's hand-path bound down to 6.
    releaseSlow(bulkhead, rebuys[0].permit!);
    await vi.advanceTimersByTimeAsync(0);
    releaseSlow(bulkhead, rebuys[1].permit!);
    await vi.advanceTimersByTimeAsync(0);
    expect(bulkhead.snapshot().events[0].limit).toBe(EVENT_DB_MAX_IN_FLIGHT);
    // Next two parked rebuys took the freed rebuy slots in FIFO order (3 in flight total: indices 2, 3, 4).
    expect(rebuys[2].permit).not.toBeNull();
    expect(rebuys[3].permit).not.toBeNull();
    expect(rebuys[4].permit).not.toBeNull();
    expect(rebuys[5].permit).toBeNull();

    // Fleet-wide cap across 4 simultaneous rebuy MTTs never exceeds ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT (9 of 24),
    // guaranteeing at least 15 of 24 global slots stay open for live gameplay.
    const otherRebuys = ['mtt-2', 'mtt-3', 'mtt-4'].flatMap((id) =>
      Array.from({ length: 4 }, () => ask(bulkhead, id, undefined, 'normal', 'serialized_rebuy'))
    );
    const totalActiveRebuys =
      rebuys.filter((r) => r.permit !== null && !r.permit.released).length +
      otherRebuys.filter((r) => r.permit !== null).length;
    expect(totalActiveRebuys).toBe(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT);
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT - ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT).toBeGreaterThanOrEqual(
      15
    );

    // A 5th tournament's live high-priority call still enters synchronously with 0 ms wait.
    const fifthHigh = ask(bulkhead, 'mtt-5', undefined, 'high', 'general');
    expect(fifthHigh.sync).toBe(true);

    // Shutdown cleanly drains all parked rebuy waiters with zero leaked slots.
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(rebuys.every((r) => r.permit !== null)).toBe(true);
    expect(otherRebuys.every((r) => r.permit !== null)).toBe(true);
    bulkhead.release(fifthHigh.permit!, 'ok');
  });

  it("widens one event's rebuy lane to eight only while its add-on break holds its field, and leaves every other event its slots (2026-12-17)", async () => {
    expect(EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT).toBe(8);
    const bulkhead = quiet();
    const rebuy = (key: string) => ask(bulkhead, key, undefined, 'normal', 'serialized_rebuy');
    const admitted = (calls: ReturnType<typeof rebuy>[]) =>
      calls.filter((c) => c.permit !== null && !c.permit.released).length;

    // Declared before the event's first call: the hold survives the state being created.
    const release = bulkhead.holdFieldForAddOnBreak('nightly');
    const held = Array.from({ length: 20 }, () => rebuy('nightly'));
    expect(admitted(held)).toBe(EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT);

    // Two other events in play keep the three each they had before the hold.
    const others = ['free-buy', 'satellite'].flatMap((key) =>
      Array.from({ length: 6 }, () => rebuy(key))
    );
    expect(admitted(others)).toBe(2 * EVENT_DB_REBUY_MAX_IN_FLIGHT);
    expect(admitted(held) + admitted(others)).toBeLessThanOrEqual(
      ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT +
        (EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT - EVENT_DB_REBUY_MAX_IN_FLIGHT)
    );

    // The held event's own between-hands slots stay reserved and open.
    const high = ask(bulkhead, 'nightly', undefined, 'high', 'general');
    expect(high.sync).toBe(true);
    bulkhead.release(high.permit!, 'ok');

    // A freed slot goes to the next parked purchase, in arrival order.
    bulkhead.release(held[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(held[8].permit).not.toBeNull();
    expect(held[9].permit).toBeNull();

    // The hold ends: purchases in flight finish, and no new one is admitted
    // until the lane is back under three. Releasing twice changes nothing.
    release();
    release();
    for (const index of [1, 2, 3, 4, 5]) bulkhead.release(held[index].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(admitted(held)).toBe(EVENT_DB_REBUY_MAX_IN_FLIGHT);
    bulkhead.release(held[6].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(admitted(held)).toBe(EVENT_DB_REBUY_MAX_IN_FLIGHT);

    // An event that never declared a hold is three wide throughout.
    const plain = Array.from({ length: 10 }, () => rebuy('never-held'));
    expect(admitted(plain)).toBeLessThanOrEqual(EVENT_DB_REBUY_MAX_IN_FLIGHT);

    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('cap-blocked rebuy waiters on an idle/active event never block another event from winning pump() (2026-12-14)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 4,
      minPerEvent: 2,
      maxAllEvents: 4,
      maxRebuyPerEvent: 2,
      maxAllEventsRebuy: 2,
    });
    // Event A saturates the global rebuy cap (2/2) plus holds 2 general slots (4/4 global).
    const r1 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'serialized_rebuy');
    const r2 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'serialized_rebuy');
    const g1 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'general');
    const g2 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'general');
    expect([r1, r2, g1, g2].every((c) => c.permit !== null)).toBe(true);

    // Idle Event B (inFlight=0) parks a rebuy (cap-blocked because global rebuy 2/2 is full).
    // Active Event A parks a high-priority hand call.
    const bRebuyBlocked = ask(bulkhead, 'mtt-b', undefined, 'normal', 'serialized_rebuy');
    const aHigh = ask(bulkhead, 'mtt-a', undefined, 'high', 'general');
    expect(bRebuyBlocked.permit).toBeNull();
    expect(aHigh.permit).toBeNull();

    // Free a general slot: Event B is idle=true but NOT admissible (global rebuy full),
    // so pump() MUST skip B and immediately admit Event A's high-priority call.
    bulkhead.release(g1.permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(aHigh.permit).not.toBeNull();
    expect(bRebuyBlocked.permit).toBeNull();

    // Free a rebuy slot: now Event B becomes admissible and takes the slot.
    bulkhead.release(r1.permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(bRebuyBlocked.permit).not.toBeNull();

    bulkhead.release(r2.permit!, 'ok');
    bulkhead.release(g2.permit!, 'ok');
    bulkhead.release(aHigh.permit!, 'ok');
    bulkhead.release(bRebuyBlocked.permit!, 'ok');
  });

  it('exposes parkedByPriority in snapshot() for /health diagnostics (2026-12-15)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 1,
      minPerEvent: 1,
      maxAllEvents: 1,
    });
    expect(bulkhead.snapshot().parkedByPriority).toEqual({
      high: 0,
      midhand: 0,
      normal: 0,
      rebuy: 0,
    });
    const holder = ask(bulkhead, STUCK);
    const pHigh = ask(bulkhead, STUCK, undefined, 'high');
    const pMid = ask(bulkhead, STUCK, undefined, 'midhand');
    const pNorm = ask(bulkhead, STUCK, undefined, 'normal');
    const pRebuy = ask(bulkhead, STUCK, undefined, 'normal', 'serialized_rebuy');
    expect(bulkhead.snapshot().parkedByPriority).toEqual({
      high: 1,
      midhand: 1,
      normal: 1,
      rebuy: 1,
    });
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect([pHigh, pMid, pNorm, pRebuy].every((c) => c.permit !== null)).toBe(true);
    bulkhead.release(holder.permit!, 'ok');
    expect(bulkhead.snapshot().parkedByPriority).toEqual({
      high: 0,
      midhand: 0,
      normal: 0,
      rebuy: 0,
    });
  });

  it('classifies fast 55P03 TOURNAMENT_PURCHASE_PLAYER_BUSY in serialized_rebuy as neutral without halving or cooling live hand slots (2026-12-15 Wave 3B)', () => {
    expect(
      isExpectedRebuyPlayerBusy(
        '55P03',
        'TOURNAMENT_PURCHASE_PLAYER_BUSY: wallet busy',
        'serialized_rebuy'
      )
    ).toBe(true);
    expect(
      classifyEventDbOutcome(400, '55P03', 18, {
        errorMessage: 'TOURNAMENT_PURCHASE_PLAYER_BUSY: player lock held',
        lane: 'serialized_rebuy',
      })
    ).toBe('neutral');
    // Non-rebuy 55P03 or genuine lock_not_available without TOURNAMENT_PURCHASE_PLAYER_BUSY stays congested!
    expect(
      classifyEventDbOutcome(400, '55P03', 18, {
        errorMessage: 'TOURNAMENT_PURCHASE_PLAYER_BUSY: player lock held',
        lane: 'general',
      })
    ).toBe('congested');
    expect(
      classifyEventDbOutcome(400, '55P03', 520, {
        errorMessage: 'could not obtain lock on row in relation "table_seats"',
        lane: 'serialized_rebuy',
      })
    ).toBe('congested');

    // End-to-end on bulkhead: releasing a busy rebuy as 'neutral' while >= 6 calls are in flight
    // leaves limit at full EVENT_DB_MAX_IN_FLIGHT and cooling at 0.
    const bulkhead = quiet();
    const hands = Array.from({ length: 6 }, () => ask(bulkhead, 'mtt-live', undefined, 'high'));
    const rebuy = ask(bulkhead, 'mtt-live', undefined, 'normal', 'serialized_rebuy');
    bulkhead.release(
      rebuy.permit!,
      classifyEventDbOutcome(400, '55P03', 15, {
        errorMessage: 'TOURNAMENT_PURCHASE_PLAYER_BUSY',
        lane: 'serialized_rebuy',
      })
    );
    expect(bulkhead.snapshot().events[0]).toMatchObject({
      limit: EVENT_DB_MAX_IN_FLIGHT,
      cooling: 0,
    });
    for (const h of hands) bulkhead.release(h.permit!, 'ok');
  });

  it('orders normalQueue vs rebuyQueue FIFO once a rebuy slot opens and records serialized_rebuy wait under normal priority even under ALS high override (2026-12-15 Wave 3B)', async () => {
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 1,
      minPerEvent: 1,
      maxAllEvents: 1,
      maxRebuyPerEvent: 1,
      maxAllEventsRebuy: 1,
    });
    const order: string[] = [];
    const holder = ask(bulkhead, STUCK);

    // Rebuy parks BEFORE normal background sweep (even if caller had priority='high' override).
    const r1 = (
      bulkhead.acquire(STUCK, undefined, 'high', 'serialized_rebuy') as Promise<EventDbPermit>
    ).then((p) => {
      order.push('rebuy-1');
      return p;
    });
    await vi.advanceTimersByTimeAsync(20);
    const n1 = (
      bulkhead.acquire(STUCK, undefined, 'normal', 'general') as Promise<EventDbPermit>
    ).then((p) => {
      order.push('normal-1');
      return p;
    });
    await vi.advanceTimersByTimeAsync(10);
    const h1 = (
      bulkhead.acquire(STUCK, undefined, 'high', 'general') as Promise<EventDbPermit>
    ).then((p) => {
      order.push('high-1');
      return p;
    });

    bulkhead.release(holder.permit!, 'ok');
    bulkhead.release(await h1, 'ok');
    bulkhead.release(await r1, 'ok');
    bulkhead.release(await n1, 'ok');

    // High hand-path call still wins first; between rebuy and normal, older rebuy-1 wins FIFO!
    expect(order).toEqual(['high-1', 'rebuy-1', 'normal-1']);
    const prom = bulkhead.toPrometheusLines().join('\n');
    // Only h1 counted as high priority (1); r1 + n1 counted as normal (2).
    expect(prom).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="high"} 1');
    expect(prom).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="normal"} 2');
  });

  it('hard-reserves per-event and fleet-wide headroom exclusively for high-priority between-hands calls under multi-tournament midhand/normal/rebuy saturation (2026-12-16)', async () => {
    expect(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT).toBe(16);
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT - ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT).toBe(8);
    expect(EVENT_DB_NON_HIGH_FRACTION).toBe(0.75);

    const bulkhead = quiet();
    // 7 simultaneous tournaments flood midhand + normal + serialized_rebuy traffic (100+ calls).
    const nonHighCalls = Array.from({ length: 7 }, (_, i) => {
      const key = `mtt-${i + 1}`;
      return [
        ...Array.from({ length: 6 }, () => ask(bulkhead, key, undefined, 'midhand', 'general')),
        ...Array.from({ length: 6 }, () => ask(bulkhead, key, undefined, 'normal', 'general')),
        ...Array.from({ length: 4 }, () =>
          ask(bulkhead, key, undefined, 'normal', 'serialized_rebuy')
        ),
      ];
    }).flat();

    // Non-high traffic MUST cap at 16/24 globally, never filling all 24 slots!
    const snap = bulkhead.snapshot();
    expect(snap.nonHighInFlight).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
    expect(snap.totalInFlight).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
    expect(snap.maxAllEventsNonHigh).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
    expect(snap.parkedByPriority.high).toBe(0);
    expect(
      snap.parkedByPriority.midhand + snap.parkedByPriority.normal + snap.parkedByPriority.rebuy
    ).toBeGreaterThan(0);

    // Every single one of the 8 reserved global slots is IMMEDIATELY available synchronously
    // (0 ms wait) to high-priority between-hands calls — even on tournaments with deep parked
    // midhand/normal/rebuy queues!
    const reservedHighs = Array.from({ length: 8 }, (_, i) =>
      ask(bulkhead, `mtt-${(i % 7) + 1}`, undefined, 'high', 'general')
    );
    expect(reservedHighs.every((h) => h.sync && h.permit !== null)).toBe(true);
    expect(bulkhead.snapshot().totalInFlight).toBe(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    expect(bulkhead.snapshot().nonHighInFlight).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);

    // A 9th high call parks, and releasing ONE high permit admits that waiting high call —
    // NOT a waiting non-high call (because nonHighInFlight is still at 16/16)!
    const ninthHigh = ask(bulkhead, 'mtt-1', undefined, 'high', 'general');
    expect(ninthHigh.permit).toBeNull();
    bulkhead.release(reservedHighs[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(ninthHigh.permit).not.toBeNull();
    expect(bulkhead.snapshot().nonHighInFlight).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);

    // Per-event cap: one tournament alone caps non-high at 12/16 (leaving 4 slots for high),
    // and when throttled to minPerEvent=6 caps non-high at 4/6 (leaving 2 slots for high).
    const single = quiet();
    const sNonHigh = Array.from({ length: 20 }, () =>
      ask(single, 'single-mtt', undefined, 'midhand', 'general')
    );
    expect(sNonHigh.filter((c) => c.permit !== null)).toHaveLength(12);
    const sHighs = Array.from({ length: 4 }, () =>
      ask(single, 'single-mtt', undefined, 'high', 'general')
    );
    expect(sHighs.every((h) => h.sync && h.permit !== null)).toBe(true);

    // Release everything cleanly and confirm zero slot leaks.
    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    for (const c of nonHighCalls)
      if (c.permit && !c.permit.released) bulkhead.release(c.permit, 'ok');
    for (const h of reservedHighs)
      if (h.permit && !h.permit.released) bulkhead.release(h.permit, 'ok');
    if (ninthHigh.permit && !ninthHigh.permit.released) bulkhead.release(ninthHigh.permit, 'ok');
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
    expect(bulkhead.snapshot().nonHighInFlight).toBe(0);

    single.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    for (const c of sNonHigh) if (c.permit && !c.permit.released) single.release(c.permit, 'ok');
    for (const h of sHighs) if (h.permit && !h.permit.released) single.release(h.permit, 'ok');
    expect(single.snapshot().totalInFlight).toBe(0);
    expect(single.snapshot().nonHighInFlight).toBe(0);
  });

  it('classifies fn_cash_hourly_table_drain_candidate and fn_nit_enforce as high priority and prevents cross-event midhand/rebuy starvation (Wave 5B)', async () => {
    const base = 'https://example.supabase.co';
    expect(
      classifyEventDbPriority(`${base}/rest/v1/rpc/fn_cash_hourly_table_drain_candidate`)
    ).toBe('high');
    expect(classifyEventDbPriority(`${base}/rest/v1/rpc/fn_nit_enforce`)).toBe('high');

    // Event A holds 2 slow serialized_rebuy slots (0 general in flight); Event B holds 2 general
    // slots (total non-high cap = 4 saturated). Both park waiters: Event A parks a normal read,
    // Event B parks a burst of midhand calls. Fleet-wide midhand anti-starvation + general-lane
    // fairInFlight MUST admit Event A's normal call after <= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT
    // midhand admissions instead of starving it behind Event B's continuous midhand stream.
    const bulkhead = new EventDatabaseBulkhead({
      log: () => {},
      now,
      maxPerEvent: 6,
      minPerEvent: 2,
      maxAllEvents: 6,
      maxAllEventsNonHigh: 4,
      maxRebuyPerEvent: 2,
      maxAllEventsRebuy: 2,
    });
    const aRebuy1 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'serialized_rebuy');
    const aRebuy2 = ask(bulkhead, 'mtt-a', undefined, 'normal', 'serialized_rebuy');
    const bGen1 = ask(bulkhead, 'mtt-b', undefined, 'midhand', 'general');
    const bGen2 = ask(bulkhead, 'mtt-b', undefined, 'midhand', 'general');
    expect([aRebuy1, aRebuy2, bGen1, bGen2].every((c) => c.permit !== null)).toBe(true);

    const aNormal = ask(bulkhead, 'mtt-a', undefined, 'normal', 'general');
    const bMids = Array.from({ length: EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 2 }, () =>
      ask(bulkhead, 'mtt-b', undefined, 'midhand', 'general')
    );
    expect(aNormal.permit).toBeNull();

    // Release Event B's general slots one at a time while Event B continuously refills midhand:
    // Event A (0 general in flight!) MUST be admitted within EVENT_DB_HIGH_PRIORITY_BURST_LIMIT + 1 releases.
    const toRelease: EventDbPermit[] = [bGen1.permit!, bGen2.permit!];
    for (let i = 0; i <= EVENT_DB_HIGH_PRIORITY_BURST_LIMIT; i++) {
      const next = toRelease.shift();
      if (!next) break;
      bulkhead.release(next, 'ok');
      await vi.advanceTimersByTimeAsync(0);
      for (const m of bMids) {
        if (m.permit && !m.permit.released && !toRelease.includes(m.permit)) {
          toRelease.push(m.permit);
        }
      }
      if (aNormal.permit) break;
    }
    expect(aNormal.permit).not.toBeNull();

    bulkhead.openForShutdown();
    await vi.advanceTimersByTimeAsync(0);
    for (const c of [aRebuy1, aRebuy2, bGen1, bGen2, aNormal, ...bMids]) {
      if (c.permit && !c.permit.released) bulkhead.release(c.permit, 'ok');
    }
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
  });
});

describe("an event's change lane (2026-12-18)", () => {
  const rpc = (name: string) => `https://example.supabase.co/rest/v1/rpc/${name}`;

  it('sends every call that takes the lane in Postgres through the lane, and nothing else', () => {
    for (const name of EVENT_DB_SERIALIZED_REBUY_RPCS) {
      expect(classifyEventDbConcurrencyLane(rpc(name)), name).toBe('serialized_rebuy');
    }
    for (const name of [
      'fn_move_tournament_player',
      'fn_eliminate_tournament_player_atomic',
      'fn_claim_tournament_bounty_elimination',
      'fn_collect_bounty',
      'fn_f06_begin_break',
      'fn_f06_request_park',
      'fn_close_tournament_entry_window',
      'fn_sweep_pending_tournament_bounties',
    ]) {
      expect(EVENT_DB_SERIALIZED_REBUY_RPCS.has(name), name).toBe(true);
    }
    expect(classifyEventDbConcurrencyLane(rpc('fn_f06_begin_hand'))).toBe('general');
    expect(classifyEventDbConcurrencyLane(rpc('fn_f06_finish_hand'))).toBe('general');
    expect(
      classifyEventDbConcurrencyLane('https://example.supabase.co/rest/v1/table_seats?select=id')
    ).toBe('general');
  });

  it('keeps high only for a call a table waits on, never for a purchase in a high scope', () => {
    expect(eventDbAdmissionPriority(rpc('fn_move_tournament_player'), undefined)).toBe('high');
    expect(eventDbAdmissionPriority(rpc('fn_eliminate_tournament_player_atomic'), 'high')).toBe(
      'high'
    );
    expect(eventDbAdmissionPriority(rpc('fn_eliminate_tournament_player_atomic'), undefined)).toBe(
      'normal'
    );
    expect(eventDbAdmissionPriority(rpc('process_tournament_rebuy'), 'high')).toBe('normal');
    expect(eventDbAdmissionPriority(rpc('fn_register_horse_for_tournament'), 'high')).toBe(
      'normal'
    );
    expect(eventDbAdmissionPriority(rpc('fn_f06_begin_hand'), undefined)).toBe('high');
    expect(eventDbAdmissionPriority(rpc('fn_f06_begin_hand'), 'midhand')).toBe('midhand');
  });

  it.each([
    ['fn_move_tournament_player', undefined, false, true],
    ['fn_eliminate_tournament_player_atomic', 'high', false, true],
    ['process_tournament_rebuy', 'high', false, false],
    ['fn_move_tournament_player', undefined, true, false],
  ] as const)(
    'ranks the next admissible call across saturated events (%s, scope %s, earlier scan %s)',
    async (name, scope, earlierScan, laneWins) => {
      const bulkhead = quiet();
      // Both events are active. B has more slots, so its next hand must yield
      // to A on an equal rank. Only the call actually up next can claim high.
      const a = Array.from({ length: ALL_EVENTS_DB_MAX_IN_FLIGHT - EVENT_DB_MAX_IN_FLIGHT }, () =>
        ask(bulkhead, 'a', undefined, 'high')
      );
      const b = Array.from({ length: EVENT_DB_MAX_IN_FLIGHT }, () =>
        ask(bulkhead, 'b', undefined, 'high')
      );
      expect(bulkhead.snapshot().totalInFlight).toBe(ALL_EVENTS_DB_MAX_IN_FLIGHT);
      const scan = earlierScan ? ask(bulkhead, 'a') : undefined;
      await vi.advanceTimersByTimeAsync(1);
      const lane = ask(
        bulkhead,
        'a',
        undefined,
        eventDbAdmissionPriority(rpc(name), scope),
        classifyEventDbConcurrencyLane(rpc(name))
      );
      const hand = ask(bulkhead, 'b', undefined, 'high');
      expect(lane.permit).toBeNull();
      expect(hand.permit).toBeNull();
      bulkhead.release(b[0].permit!, 'ok');
      await vi.advanceTimersByTimeAsync(0);
      expect(lane.permit !== null).toBe(laneWins);
      expect(hand.permit !== null).toBe(!laneWins);
      expect(scan?.permit ?? null).toBeNull();
      expect(bulkhead.snapshot().totalInFlight).toBe(ALL_EVENTS_DB_MAX_IN_FLIGHT);
      expect(bulkhead.snapshot().nonHighInFlight).toBe(0);
      for (const call of [...a, ...b.slice(1)]) bulkhead.release(call.permit!, 'ok');
      await vi.advanceTimersByTimeAsync(0);
      for (const call of [lane, hand, scan]) {
        if (call) bulkhead.release(call.permit!, 'ok');
      }
      expect(bulkhead.snapshot().totalInFlight).toBe(0);
    }
  );

  it('serves a parked seat move before purchases that parked earlier, moves in arrival order', async () => {
    const bulkhead = quiet();
    const order: string[] = [];
    const held = Array.from({ length: EVENT_DB_REBUY_MAX_IN_FLIGHT }, () =>
      ask(bulkhead, 'mtt-35k', undefined, 'normal', 'serialized_rebuy')
    );
    expect(held.every((c) => c.sync)).toBe(true);
    const track = (label: string, priority: EventDbPriority) =>
      (
        bulkhead.acquire(
          'mtt-35k',
          undefined,
          priority,
          'serialized_rebuy'
        ) as Promise<EventDbPermit>
      ).then((p) => {
        order.push(label);
        return p;
      });
    const p1 = track('purchase-1', 'normal');
    const p2 = track('purchase-2', 'normal');
    const m1 = track('move-1', 'high');
    const m2 = track('move-2', 'high');
    for (const c of held) bulkhead.release(c.permit!, 'ok');
    const permits = await Promise.all([m1, m2, p1]);
    expect(order).toEqual(['move-1', 'move-2', 'purchase-1']);
    for (const p of permits) bulkhead.release(p, 'ok');
    bulkhead.release(await p2, 'ok');
    expect(order).toEqual(['move-1', 'move-2', 'purchase-1', 'purchase-2']);
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
  });

  it("never holds more of one event's lane than its bound, moves included", async () => {
    const bulkhead = quiet();
    const calls = [
      ...Array.from({ length: 4 }, () =>
        ask(bulkhead, 'mtt-35k', undefined, 'high', 'serialized_rebuy')
      ),
      ...Array.from({ length: 4 }, () =>
        ask(bulkhead, 'mtt-35k', undefined, 'normal', 'serialized_rebuy')
      ),
    ];
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((c) => c.permit !== null)).toHaveLength(EVENT_DB_REBUY_MAX_IN_FLIGHT);
    expect(calls.slice(0, EVENT_DB_REBUY_MAX_IN_FLIGHT).every((c) => c.permit !== null)).toBe(true);
  });

  it("lets a move through on its own event's lane while other events' purchases fill the fleet bound", async () => {
    const bulkhead = quiet();
    const others = ['mtt-a', 'mtt-b', 'mtt-c'].flatMap((key) =>
      Array.from({ length: EVENT_DB_REBUY_MAX_IN_FLIGHT }, () =>
        ask(bulkhead, key, undefined, 'normal', 'serialized_rebuy')
      )
    );
    expect(others).toHaveLength(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT);
    expect(others.every((c) => c.sync)).toBe(true);
    const purchase = ask(bulkhead, 'mtt-35k', undefined, 'normal', 'serialized_rebuy');
    const move = ask(bulkhead, 'mtt-35k', undefined, 'high', 'serialized_rebuy');
    expect(purchase.permit).toBeNull();
    expect(move.sync).toBe(true);
    // The move took no fleet purchase slot and no non-high hand-path headroom.
    const before = bulkhead.snapshot().nonHighInFlight;
    bulkhead.release(move.permit!, 'ok');
    expect(bulkhead.snapshot().nonHighInFlight).toBe(before);
    bulkhead.release(others[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(purchase.permit).not.toBeNull();
    bulkhead.release(purchase.permit!, 'ok');
    for (const c of others.slice(1)) bulkhead.release(c.permit!, 'ok');
    expect(bulkhead.snapshot().totalInFlight).toBe(0);
  });

  it('admits a parked move when its lane frees even with no non-high headroom left', async () => {
    const bulkhead = quiet();
    const general = Array.from({ length: ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT * 2 }, (_, i) =>
      ask(bulkhead, `scan-${i % 8}`, undefined, 'normal', 'general')
    );
    const lane = Array.from({ length: EVENT_DB_REBUY_MAX_IN_FLIGHT }, () =>
      ask(bulkhead, 'mtt-35k', undefined, 'high', 'serialized_rebuy')
    );
    expect(lane.every((c) => c.sync)).toBe(true);
    expect(bulkhead.snapshot().nonHighInFlight).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
    const move = ask(bulkhead, 'mtt-35k', undefined, 'high', 'serialized_rebuy');
    expect(move.permit).toBeNull();
    bulkhead.release(lane[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(move.permit).not.toBeNull();
    for (const c of [...lane.slice(1), move]) bulkhead.release(c.permit!, 'ok');
    for (const c of general) if (c.permit) bulkhead.release(c.permit, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    for (const c of general) if (c.permit) bulkhead.release(c.permit, 'ok');
  });

  it('records a lane wait as normal, never as a between-hands wait', async () => {
    const bulkhead = quiet();
    const held = Array.from({ length: EVENT_DB_REBUY_MAX_IN_FLIGHT }, () =>
      ask(bulkhead, 'mtt-35k', undefined, 'normal', 'serialized_rebuy')
    );
    const move = ask(bulkhead, 'mtt-35k', undefined, 'high', 'serialized_rebuy');
    await vi.advanceTimersByTimeAsync(500);
    bulkhead.release(held[0].permit!, 'ok');
    await vi.advanceTimersByTimeAsync(0);
    expect(move.permit).not.toBeNull();
    const prom = bulkhead.toPrometheusLines().join('\n');
    expect(prom).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="high"} 0');
    expect(prom).toContain('poker_event_db_bulkhead_queue_wait_ms_count{priority="normal"} 1');
    bulkhead.release(move.permit!, 'ok');
    for (const c of held.slice(1)) bulkhead.release(c.permit!, 'ok');
  });
});
