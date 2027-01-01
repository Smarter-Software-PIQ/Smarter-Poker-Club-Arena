/**
 * A THROTTLED LANE HEALS ITSELF (Nightly 35K, December 30 2026).
 *
 * The Nightly 35K's lane sat at 6 of 16 for forty minutes with over 200 calls
 * parked while the database answered in about 100 ms. The labels that held it
 * there were wrong, and nothing in the engine could overrule them: a hard
 * restart, which threw the lane's in-memory state away, was the only cure.
 *
 * These drive the real EventDatabaseBulkhead on a fake clock, with a closed
 * loop of tables that each ask again as soon as they are answered. One
 * direction: a database that answers in 100 ms gets the lane its full bound
 * back within seconds whatever the callers' labels say. The other: a database
 * that is really slow, silent or refusing is never healed.
 */
import { describe, expect, it } from 'vitest';
import {
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
  EVENT_DB_SELF_HEAL_AFTER_MS,
  EVENT_DB_SELF_HEAL_FAST_ANSWERS,
  EVENT_DB_SELF_HEAL_FAST_MS,
  EVENT_DB_SLOW_CALL_MS,
  EventDatabaseBulkhead,
  type EventDbOutcome,
  type EventDbPermit,
} from './eventDatabaseBulkhead.js';

const EVENT = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const TABLES = 40;
const TICK_MS = 10;

interface Answer {
  /** How long the database takes; null is a reply that never comes. */
  afterMs: number | null;
  /** What the caller tells the bulkhead when it comes back. */
  label: EventDbOutcome;
}

function harness() {
  let clock = 0;
  const lines: string[] = [];
  const bulkhead = new EventDatabaseBulkhead({
    now: () => clock,
    random: () => 0.5,
    log: (line) => lines.push(line),
  });
  const out = new Set<{ permit: EventDbPermit; at: number; label: EventDbOutcome }>();
  const limit = () => bulkhead.snapshot().events.find((e) => e.key === EVENT)?.limit;
  const flush = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  /** A call the database really held for the slow mark. */
  const reallySlow = () => {
    const permit = bulkhead.acquire(EVENT) as EventDbPermit;
    clock += EVENT_DB_SLOW_CALL_MS;
    bulkhead.release(permit, 'slow');
  };
  /** A real blink: slow answers take the bound to its floor. */
  const throttle = () => {
    for (let i = 0; i < 4; i++) reallySlow();
    expect(limit()).toBe(EVENT_DB_MIN_IN_FLIGHT);
  };
  /** TABLES tables each ask, wait for the answer and ask again, for `ms`. */
  const play = async (
    ms: number,
    answer: (n: number, at: number) => Answer,
    each?: () => void
  ): Promise<void> => {
    let n = 0;
    let asking = 0;
    const ask = () => {
      asking++;
      const send = (permit: EventDbPermit) => {
        const { afterMs, label } = answer(n++, clock);
        if (afterMs !== null) out.add({ permit, at: clock + afterMs, label });
      };
      const admitted = bulkhead.acquire(EVENT);
      if (admitted instanceof Promise) void admitted.then(send);
      else send(admitted);
    };
    const end = clock + ms;
    for (; clock < end; clock += TICK_MS) {
      for (const call of [...out]) {
        if (call.at > clock) continue;
        out.delete(call);
        bulkhead.release(call.permit, call.label);
        asking--;
      }
      await flush();
      while (asking < TABLES) ask();
      await flush();
      each?.();
    }
  };
  return { bulkhead, lines, limit, throttle, play, now: () => clock };
}

const healed = (lines: string[]) => lines.filter((line) => line.includes('healed itself'));
const metric = (bulkhead: EventDatabaseBulkhead, name: string) =>
  bulkhead.toPrometheusLines().find((line) => line.startsWith(`${name} `));

describe('a throttled lane heals itself', () => {
  it('the incident: 100 ms answers the callers call slow never lower the bound, and the lane is whole again in seconds', async () => {
    const h = harness();
    h.throttle();
    const startedAt = h.now();
    let lowest = Number.POSITIVE_INFINITY;
    let healedAt: number | null = null;
    await h.play(
      10_000,
      () => ({ afterMs: 100, label: 'slow' }),
      () => {
        const limit = h.limit() ?? EVENT_DB_MAX_IN_FLIGHT;
        if (limit < lowest) lowest = limit;
        if (healedAt === null && limit === EVENT_DB_MAX_IN_FLIGHT) healedAt = h.now();
      }
    );
    expect(lowest, 'a wrong label lowered the bound').toBe(EVENT_DB_MIN_IN_FLIGHT);
    expect(healedAt, 'the lane never got its bound back').not.toBeNull();
    expect(healedAt! - startedAt).toBeLessThanOrEqual(EVENT_DB_SELF_HEAL_AFTER_MS + 500);
    expect(h.limit() ?? EVENT_DB_MAX_IN_FLIGHT).toBe(EVENT_DB_MAX_IN_FLIGHT);
    // Once, with a log line and a count.
    expect(healed(h.lines)).toHaveLength(1);
    expect(healed(h.lines)[0]).toContain(EVENT);
    expect(h.bulkhead.selfHealTotals().selfHeals).toBe(1);
    expect(h.bulkhead.selfHealTotals().disbelievedSlowLabels).toBeGreaterThan(100);
    expect(metric(h.bulkhead, 'poker_event_db_bulkhead_self_heals_total')).toBe(
      'poker_event_db_bulkhead_self_heals_total 1'
    );
    h.bulkhead.openForShutdown();
  });

  it('does not act before the lane has been starved for the stated time', async () => {
    const h = harness();
    h.throttle();
    await h.play(EVENT_DB_SELF_HEAL_AFTER_MS - 100, () => ({ afterMs: 100, label: 'slow' }));
    expect(h.limit()).toBe(EVENT_DB_MIN_IN_FLIGHT);
    expect(h.bulkhead.selfHealTotals().selfHeals).toBe(0);
    h.bulkhead.openForShutdown();
  });

  it('a database that is really slow is never healed', async () => {
    const h = harness();
    h.throttle();
    await h.play(60_000, () => ({ afterMs: EVENT_DB_SLOW_CALL_MS + 500, label: 'slow' }));
    expect(h.limit()).toBe(EVENT_DB_MIN_IN_FLIGHT);
    expect(h.bulkhead.selfHealTotals()).toEqual({ selfHeals: 0, disbelievedSlowLabels: 0 });
    h.bulkhead.openForShutdown();
  });

  it('answers that are not slow but not fast either are not proof of a fast database', async () => {
    const h = harness();
    h.throttle();
    await h.play(30_000, () => ({ afterMs: EVENT_DB_SELF_HEAL_FAST_MS + 100, label: 'neutral' }));
    expect(h.bulkhead.selfHealTotals().selfHeals).toBe(0);
    h.bulkhead.openForShutdown();
  });

  it('a database that is silent on one call is not healed until that call is back', async () => {
    const h = harness();
    h.throttle();
    // The first call gets no reply; the rest come back in 100 ms, mislabelled.
    await h.play(12_000, (n) => ({ afterMs: n === 0 ? null : 100, label: 'slow' }));
    expect(h.bulkhead.selfHealTotals().selfHeals).toBe(0);
    // Only the ordinary rule moved it: two slots per five quiet seconds.
    expect(h.limit()).toBeLessThan(EVENT_DB_MAX_IN_FLIGHT);
    h.bulkhead.openForShutdown();
  });

  it('real refusals among fast answers (a lock timeout, a gateway answer) restart the wait', async () => {
    const h = harness();
    h.throttle();
    // One refusal a second: never EVENT_DB_SELF_HEAL_AFTER_MS without one.
    await h.play(20_000, (n) => ({ afterMs: 100, label: n % 60 === 59 ? 'congested' : 'slow' }));
    expect(h.bulkhead.selfHealTotals().selfHeals).toBe(0);
    expect(h.limit()).toBe(EVENT_DB_MIN_IN_FLIGHT);
    h.bulkhead.openForShutdown();
  });

  it('needs the stated number of fast answers, not one', () => {
    expect(EVENT_DB_SELF_HEAL_FAST_ANSWERS).toBeGreaterThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
    expect(EVENT_DB_SELF_HEAL_FAST_MS).toBeLessThan(EVENT_DB_SLOW_CALL_MS);
    expect(EVENT_DB_SELF_HEAL_AFTER_MS).toBeLessThanOrEqual(5_000);
  });

  it('a slow label is believed when the call really was out for the slow mark', () => {
    const h = harness();
    h.throttle();
    expect(h.bulkhead.selfHealTotals().disbelievedSlowLabels).toBe(0);
    h.bulkhead.openForShutdown();
  });
});
