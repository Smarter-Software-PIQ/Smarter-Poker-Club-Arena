/**
 * A HUD READ IS TIMED FROM WHEN IT IS SENT (alert 466430, December 31 2026).
 *
 * After each engine cutover every table asks for its players' profiles in the same second. The two-second limit of a
 * read ran while the read was still parked in the engine's own service database lane, so reads that were never sent
 * were given up, counted as failed loads (OpponentHudLoadFailing) and asked for again on top of the same burst. At
 * 07:05Z on December 31 the store gave up 153 reads while the gateway answered all 213 it received, the slowest in
 * 615 ms. These cases replay that burst through the real lane.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { ServiceReadBulkhead } from './supabase/backgroundDatabaseBulkhead.js';
import {
  HUD_DB_TIMEOUT_MS,
  HUD_READY_DEADLINE_MS,
  HUD_SEAT_LOADS_IN_FLIGHT,
  OpponentHudStore,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';

const T0 = 1_800_000_000_000;
const TABLES = 300;
const SEATS = 6;
/** The mean time the gateway took for these reads in that minute (232 ms), rounded up. */
const DB_MS = 240;
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const seatsOf = (table: number) =>
  Array.from({ length: SEATS }, (_, seat) => U(table * SEATS + seat + 1));

function fires(): Record<string, number> {
  return Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
}

/** `answer`: what the database does with one read it was sent. */
function deps(answer: (users: string[], signal: AbortSignal) => Promise<HudStoredRow[]>) {
  const lane = new ServiceReadBulkhead({ now: () => Date.now(), log: () => undefined });
  const sent: string[][] = [];
  const d: OpponentHudStoreDeps = {
    async read(users, _family, signal) {
      // the store's own rows (population prior, sync point) are not seat loads
      if (users.includes('*')) return [];
      const permit = await lane.acquire('opponent_hud_read', signal);
      try {
        sent.push(users);
        return await answer(users, signal);
      } finally {
        lane.release(permit, true);
      }
    },
    recent: async () => [],
    upsert: async () => [],
    now: () => Date.now(),
  };
  return { d, sent };
}
const after = (ms: number) => new Promise<HudStoredRow[]>((r) => setTimeout(() => r([]), ms));

async function armed(d: OpponentHudStoreDeps): Promise<OpponentHudStore> {
  const store = new OpponentHudStore(d);
  store.setArmed(true);
  await vi.advanceTimersByTimeAsync(50);
  fires();
  return store;
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  enableBrainTelemetry();
  drainFires();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a HUD read is timed from when it is sent', () => {
  it('a cutover burst of every table gives up no read, sends each once and is ready inside the deadline', async () => {
    const { d, sent } = deps(() => after(DB_MS));
    const store = await armed(d);
    for (let table = 0; table < TABLES; table++) store.warm(seatsOf(table), 'nlh', 'sit');
    await vi.advanceTimersByTimeAsync(HUD_READY_DEADLINE_MS);
    const f = fires();
    expect(f.opponent_hud_load_timeout ?? 0).toBe(0);
    expect(f.opponent_hud_load_failed ?? 0).toBe(0);
    expect(f.opponent_hud_load_retry ?? 0).toBe(0);
    expect(sent).toHaveLength(TABLES);
    for (let table = 0; table < TABLES; table++)
      for (const u of seatsOf(table)) expect(store.ready(u, 'nlh')).toBe(true);
  });

  it('a player still waiting to be sent is not asked for a second time, however long he waits', async () => {
    const { d, sent } = deps(() => after(DB_MS));
    const store = await armed(d);
    for (let table = 0; table < TABLES; table++) store.warm(seatsOf(table), 'nlh', 'sit');
    const last = seatsOf(TABLES - 1);
    // past the point where a load in flight counts as lost (twice the limit)
    await vi.advanceTimersByTimeAsync(HUD_DB_TIMEOUT_MS * 2 + 500);
    expect(store.ready(last[0], 'nlh')).toBe(false);
    store.warm(last, 'nlh', 'hand');
    await vi.advanceTimersByTimeAsync(HUD_READY_DEADLINE_MS);
    expect(store.ready(last[0], 'nlh')).toBe(true);
    expect(sent.filter((users) => users.includes(last[0]))).toHaveLength(1);
  });

  it('a read the database really holds past the limit is still a failed load', async () => {
    const { d } = deps(
      (_users, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        )
    );
    const store = await armed(d);
    store.warm(seatsOf(0), 'nlh', 'sit');
    await vi.advanceTimersByTimeAsync(HUD_DB_TIMEOUT_MS - 1);
    expect(fires().opponent_hud_load_timeout ?? 0).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(fires().opponent_hud_load_timeout).toBe(1);
  });

  it('reads that never settle give their slots to the next table at the limit', async () => {
    let calls = 0;
    const { d } = deps(() => after(DB_MS));
    // no lane here: a hung read would hold the lane as well, and the slot is what is under test
    d.read = async (users) =>
      users.includes('*')
        ? []
        : ++calls <= HUD_SEAT_LOADS_IN_FLIGHT
          ? new Promise(() => undefined)
          : after(DB_MS);
    const store = await armed(d);
    for (let table = 0; table <= HUD_SEAT_LOADS_IN_FLIGHT; table++)
      store.warm(seatsOf(table), 'nlh', 'sit');
    const next = seatsOf(HUD_SEAT_LOADS_IN_FLIGHT)[0];
    await vi.advanceTimersByTimeAsync(HUD_DB_TIMEOUT_MS - 1);
    expect(store.ready(next, 'nlh')).toBe(false);
    await vi.advanceTimersByTimeAsync(DB_MS + 10);
    expect(store.ready(next, 'nlh')).toBe(true);
  });

  it('switched off while loads wait: none of the waiting reads is sent, and switching on again loads them', async () => {
    const { d, sent } = deps(() => after(DB_MS));
    const store = await armed(d);
    for (let table = 0; table < 20; table++) store.warm(seatsOf(table), 'nlh', 'sit');
    store.setArmed(false);
    await vi.advanceTimersByTimeAsync(HUD_READY_DEADLINE_MS);
    expect(sent).toHaveLength(HUD_SEAT_LOADS_IN_FLIGHT);
    store.setArmed(true);
    await vi.advanceTimersByTimeAsync(50);
    for (let table = 0; table < 20; table++) store.warm(seatsOf(table), 'nlh', 'sit');
    await vi.advanceTimersByTimeAsync(HUD_READY_DEADLINE_MS);
    for (let table = 0; table < 20; table++)
      expect(store.ready(seatsOf(table)[0], 'nlh')).toBe(true);
  });
});
