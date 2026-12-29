import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  F06_LANE_ACQUIRE_MS,
  F06_LANE_POOL_MAX,
  F06_LANE_SQL,
  F06_LANE_WAITERS_MAX,
  createF06LaneSession,
  type F06LaneClient,
  type F06LanePool,
} from './lightningLaneSession.js';

/* December 27, 2026, 8:35 PM: one tournament hand call in eight met a full lane
   and was sent to the shared road without waiting, where it queued 250 ms. */
const URL_ =
  'postgresql://engine_lightning_lane.project:private-secret@db.example.test:5432/postgres';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

function lane() {
  const holds: Array<() => void> = [];
  const sent: number[] = [];
  const free: F06LaneClient[] = [];
  const line: Array<{ resolve: (c: F06LaneClient) => void; reject: (error: Error) => void }> = [];
  let opening = 0;
  let mostOpening = 0;
  let made = 0;
  const give = (c: F06LaneClient) => {
    const next = line.shift();
    if (next) next.resolve(c);
    else free.push(c);
  };
  const make = (): F06LaneClient => {
    const c: F06LaneClient = {
      release: () => give(c),
      query: async (text) => {
        if (text.includes('to_regprocedure')) return { rows: [{ ok: true }] };
        if (text === F06_LANE_SQL) {
          sent.push(Date.now());
          await new Promise<void>((done) => holds.push(done));
          return { rows: [{ result: { ok: true } }] };
        }
        return { rows: [], command: text === 'COMMIT' ? 'COMMIT' : 'SET' };
      },
    };
    return c;
  };
  const pool: F06LanePool = {
    on: () => pool,
    end: async () => undefined,
    connect: async () => {
      const ready = free.pop();
      if (ready) return ready;
      if (made < F06_LANE_POOL_MAX) {
        made++;
        mostOpening = Math.max(mostOpening, ++opening);
        await new Promise((r) => setTimeout(r, 500));
        opening--;
        return make();
      }
      return new Promise<F06LaneClient>((resolve, reject) => line.push({ resolve, reject }));
    },
  };
  const session = createF06LaneSession({
    readUrl: async () => URL_,
    openPool: () => pool,
    actorHeaders: () => ({}),
    log: () => undefined,
    timeoutMs: 5_000,
  });
  return { session, holds, sent, line, mostOpening: () => mostOpening };
}

const ask = (f: ReturnType<typeof lane>) => f.session.call('fn_f06_begin_hand', { p: 1 });
const settled = (n: number) => vi.advanceTimersByTimeAsync(n);

describe('LAW: a full tournament hand lane is waited for, not left', () => {
  async function full() {
    const f = lane();
    const started = f.session.start();
    await settled(1_500);
    expect(await started).toBe(true);
    const busy = Array.from({ length: F06_LANE_POOL_MAX }, () => ask(f));
    await settled(1);
    expect(f.sent).toHaveLength(F06_LANE_POOL_MAX);
    return { f, busy };
  }

  it('opens every connection inside its five seconds, even at half a second each', async () => {
    const { f } = await full();
    expect(f.mostOpening()).toBeGreaterThan(1);
  });

  it('a call that meets a full lane goes out on the next connection to come free', async () => {
    const { f, busy } = await full();
    const next = ask(f);
    await settled(20);
    expect(f.sent).toHaveLength(F06_LANE_POOL_MAX);
    f.holds[0]();
    await settled(1);
    expect(f.sent).toHaveLength(F06_LANE_POOL_MAX + 1);
    f.holds.forEach((done) => done());
    await settled(1);
    expect(await next).toEqual({ data: { ok: true }, error: null });
    await Promise.all(busy);
    expect(f.session.snapshot()).toMatchObject({ waited: 1, admissionRefused: 0, active: 0 });
  });

  it('when none comes free in time it was never sent, and the shared road may take it', async () => {
    const { f, busy } = await full();
    const next = ask(f);
    await settled(F06_LANE_ACQUIRE_MS + 1);
    expect(await next).toBeNull();
    expect(f.sent).toHaveLength(F06_LANE_POOL_MAX);
    f.holds.forEach((done) => done());
    await settled(1);
    await Promise.all(busy);
    // The connection it no longer wanted went back: the lane still serves.
    const later = ask(f);
    await settled(1);
    f.holds.at(-1)!();
    await settled(1);
    expect((await later)?.error).toBeNull();
  });

  it('keeps expired checkouts in the bound until the pool resolves or rejects them', async () => {
    const { f, busy } = await full();
    for (let wave = 0; wave < 3; wave++) {
      const calls = Array.from({ length: F06_LANE_WAITERS_MAX }, () => ask(f));
      await settled(F06_LANE_ACQUIRE_MS + 1);
      expect(await Promise.all(calls)).toEqual(calls.map(() => null));
      expect(f.line).toHaveLength(F06_LANE_WAITERS_MAX);
      expect(f.session.snapshot().expiredCheckouts).toBe(F06_LANE_WAITERS_MAX);
      expect(f.session.toPrometheus()).toContain(
        `poker_f06_lane_expired_checkouts ${F06_LANE_WAITERS_MAX}`
      );
      expect(f.sent).toHaveLength(F06_LANE_POOL_MAX);
    }
    f.line.shift()!.reject(new Error('pool checkout failed'));
    await settled(1);
    const next = ask(f);
    expect(f.line).toHaveLength(F06_LANE_WAITERS_MAX);
    expect(await ask(f)).toBeNull();
    f.holds[0]();
    await settled(1);
    expect(f.line).toHaveLength(0);
    expect(f.sent).toHaveLength(F06_LANE_POOL_MAX + 1);
    f.holds.forEach((done) => done());
    await settled(1);
    expect(await next).toEqual({ data: { ok: true }, error: null });
    await Promise.all(busy);
    expect(f.session.snapshot()).toMatchObject({
      active: 0,
      expiredCheckouts: 0,
      waited: 1,
      unknown: 0,
    });
  });

  it('the line is bounded', async () => {
    const { f, busy } = await full();
    const line = Array.from({ length: F06_LANE_WAITERS_MAX }, () => ask(f));
    expect(await ask(f)).toBeNull();
    await settled(F06_LANE_ACQUIRE_MS + 1);
    expect(await Promise.all(line)).toEqual(line.map(() => null));
    f.holds.forEach((done) => done());
    await settled(1);
    await Promise.all(busy);
  });
});
