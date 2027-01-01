/**
 * Boot-warm race elimination, zero-drop SIGTERM shutdown flush hooks, and full-backfill
 * payload & record part cache hit-rate laws (Subagent A1, 2026-12-29).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  mode: 'ok' as 'ok' | 'error' | 'hang',
  sent: [] as unknown[],
  throttled: vi.fn(),
}));

vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: () => ({
      upsert: (row: unknown) => ({
        abortSignal: async (signal: AbortSignal) => {
          h.sent.push(row);
          if (h.mode === 'error') return { error: { message: 'db unavailable', code: '57P03' } };
          if (h.mode === 'hang')
            await new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(new Error('aborted')))
            );
          return { error: null };
        },
      }),
    }),
  },
}));
vi.mock('./errorReporter.js', () => ({ reportThrottled: h.throttled, reportError: vi.fn() }));

import {
  OpponentHudStore,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from './OpponentHudStore.js';
import {
  flushHorseDecisionRecordsBeforeShutdown,
  horseDecisionRecordsTally,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from './HorseDecisionRecords.js';
import {
  HUD_FAMILIES,
  applyHudHand,
  emptyHudProfile,
  storeHandRecordFromRow,
  type HudFamily,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { recordSizeOf } from '../engine/opponentRecord/OpponentRecordSections.js';
import type { PendingHorseDecisionRecord } from '../engine/HorseDecisionRecord.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;

function makeHandRow(
  id: number,
  variant: HudFamily,
  hero: number,
  villain: number,
  at = T0 + id * 1000
) {
  return {
    id: H(id),
    created_at: new Date(at).toISOString(),
    game_variant: variant,
    tournament_id: null,
    big_blind: 2,
    button_seat: 1,
    players: [
      { seat: 1, userId: U(hero), stack: 400 },
      { seat: 2, userId: U(villain), stack: 400 },
    ],
    actions: [
      { seat: 1, userId: U(hero), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(villain), stage: 'preflop', action: 'bb', amount: 2 },
      { seat: 1, userId: U(hero), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 2, userId: U(villain), stage: 'preflop', action: 'call', amount: 4 },
      { seat: 2, userId: U(villain), stage: 'flop', action: 'check', amount: 0 },
      { seat: 1, userId: U(hero), stage: 'flop', action: 'bet', amount: 8 },
      { seat: 2, userId: U(villain), stage: 'flop', action: 'fold', amount: 0 },
    ],
    community_cards: ['Ah', 'Kd', '7c'],
    showdown: [],
    winners: [{ userId: U(hero), amount: 12 }],
  };
}

function makeDeps(
  stored: Map<string, HudStoredRow>,
  opts: { readDelayMs?: number; hangRead?: boolean; hangUpsert?: boolean } = {}
) {
  let now = T0;
  let readCalls = 0;
  const upserts: object[][] = [];
  const deps: OpponentHudStoreDeps & {
    readCalls: () => number;
    upserts: object[][];
    tick: (ms: number) => void;
  } = {
    handsPage: undefined,
    async read(ids, family) {
      readCalls += 1;
      if (opts.hangRead) return new Promise(() => {});
      if (opts.readDelayMs) await new Promise((r) => setTimeout(r, opts.readDelayMs));
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert(rows) {
      if (opts.hangUpsert) return new Promise(() => {});
      upserts.push(rows);
      for (const r of rows as {
        user_id: string;
        family: string;
        hands: number;
        profile: unknown;
      }[]) {
        stored.set(`${r.family}|${r.user_id}`, {
          user_id: r.user_id,
          family: r.family as HudFamily,
          version: 1,
          hands: r.hands,
          wm_ms: now,
          profile: r.profile,
          rev: 1,
        });
      }
      return [];
    },
    now: () => now,
    readCalls: () => readCalls,
    upserts,
    tick: (ms: number) => {
      now += ms;
    },
  };
  return deps;
}

function makePopulatedRow(user: string, family: HudFamily, hands = 40): HudStoredRow {
  const profile = emptyHudProfile(user, family);
  for (let i = 1; i <= hands; i += 1) {
    const rec = storeHandRecordFromRow(
      makeHandRow(
        i * 10 + (family === 'nlh' ? 1 : family === 'plo4' ? 2 : 3),
        family,
        99,
        Number(user.slice(-4)),
        T0 + i * 1_000
      )
    );
    if (typeof rec !== 'string') applyHudHand(profile, rec);
  }
  return {
    user_id: user,
    family,
    version: profile.v,
    hands: profile.hands,
    wm_ms: Math.round(profile.wm),
    profile,
    rev: 1,
  };
}

describe('OpponentHudStore boot-warm & SIGTERM flush hardening', () => {
  it('warmAndAwait eliminates post-restart boot-warm blind race before first decision', async () => {
    const stored = new Map<string, HudStoredRow>();
    const seated = [U(1), U(2), U(3)];
    for (const u of seated) stored.set(`plo5|${u}`, makePopulatedRow(u, 'plo5', 25));

    const deps = makeDeps(stored, { readDelayMs: 15 });
    const store = new OpponentHudStore(deps);
    store.setRecordReason(true);
    store.setArmed(true);

    const res = await store.warmAndAwait('plo5', seated, 150);
    expect(res).toEqual({ ready: 3, pending: 0, timedOut: false });

    const packet = store.recordPacketFor({
      family: 'plo5',
      mode: 'cash',
      size: recordSizeOf(6),
      speed: 'table',
      heroId: U(99),
      opponentIds: seated,
    });
    expect(packet.opponentRecord).toBeDefined();
    for (const u of seated) {
      expect(packet.opponentRecord!.opponents[u]).not.toBeNull();
    }

    // Already-ready players return immediately with zero additional DB reads
    const beforeReads = deps.readCalls();
    const second = await store.warmAndAwait('plo5', seated, 150);
    expect(second).toEqual({ ready: 3, pending: 0, timedOut: false });
    expect(deps.readCalls()).toBe(beforeReads);
  });

  it('warmAndAwait respects the bounded timeout cap when DB hangs', async () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const stored = new Map<string, HudStoredRow>();
      const deps = makeDeps(stored, { hangRead: true });
      const store = new OpponentHudStore(deps);
      store.setRecordReason(true);
      store.setArmed(true);

      let settled = false;
      const pending = store.warmAndAwait('plo5', [U(10), U(11)], 40).then((r) => {
        settled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(39);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const res = await pending;
      expect(res.timedOut).toBe(true);
      expect(res.ready).toBe(0);
      expect(res.pending).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushBeforeShutdown persists dirty profiles cleanly and bounds hanging upserts', async () => {
    const stored = new Map<string, HudStoredRow>();
    stored.set(`plo5|${U(20)}`, makePopulatedRow(U(20), 'plo5', 5));
    const deps = makeDeps(stored);
    const store = new OpponentHudStore(deps);
    store.setRecordReason(true);
    store.setArmed(true);

    await store.warmAndAwait('plo5', [U(20)], 150);
    store.onAcceptedHand(makeHandRow(999, 'plo5', 99, 20, T0 + 100_000));

    const flushed = await store.flushBeforeShutdown(2_000);
    expect(flushed).toEqual({ flushed: true, timedOut: false });
    expect(deps.upserts.length).toBeGreaterThan(0);

    // Hanging upsert is strictly bounded by timeoutMs
    const hangDeps = makeDeps(new Map([[`plo5|${U(21)}`, makePopulatedRow(U(21), 'plo5', 5)]]), {
      hangUpsert: true,
    });
    const hangStore = new OpponentHudStore(hangDeps);
    hangStore.setRecordReason(true);
    hangStore.setArmed(true);
    await hangStore.warmAndAwait('plo5', [U(21)], 150);
    hangStore.onAcceptedHand(makeHandRow(1000, 'plo5', 99, 21, T0 + 200_000));

    vi.useFakeTimers({ now: T0 });
    try {
      let settled = false;
      const pending = hangStore.flushBeforeShutdown(40).then((r) => {
        settled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(39);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const timed = await pending;
      expect(timed).toEqual({ flushed: false, timedOut: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('HorseDecisionRecords zero-drop SIGTERM shutdown flush', () => {
  let spillDir: string;
  const META = {
    playedAt: '2026-12-29T01:58:00.000Z',
    hasHuman: false,
    tournament: false,
    gameVariant: 'plo5',
    bigBlind: 2,
  };
  const ROSTER = [
    { userId: 'h1', isHorse: true },
    { userId: 'p1', isHorse: false },
  ];
  const RECORDS: PendingHorseDecisionRecord[] = [
    { userId: 'h1', entry: { o: 4, s: 1, a: 'call', r: 'reference' } },
  ];

  beforeEach(() => {
    spillDir = mkdtempSync(join(tmpdir(), 'hdr-shutdown-test-'));
    h.mode = 'ok';
    h.sent = [];
    h.throttled.mockReset();
  });

  afterEach(() => {
    resetHorseDecisionRecordsWriterForTest();
    rmSync(spillDir, { recursive: true, force: true });
  });

  it('bypasses prime-time coalescing to flush queued in-memory rows before exit', async () => {
    // Enable prime-time pacing at a surge boundary where coalesceMs=200ms holds 0-15 rows in memory
    vi.useFakeTimers({ now: Date.parse('2026-12-29T01:58:00.000Z') });
    try {
      resetHorseDecisionRecordsWriterForTest(spillDir, { primeTimePacing: true });
      const pendingWrites: Promise<number>[] = [];
      for (let i = 1; i <= 8; i += 1) {
        pendingWrites.push(writeHorseDecisionRecords(H(i), META, RECORDS, ROSTER));
      }
      await Promise.all(pendingWrites);
      expect(horseDecisionRecordsTally().heldInMemory).toBe(8);

      const res = await flushHorseDecisionRecordsBeforeShutdown(2_000);
      expect(res.flushed).toBe(true);
      expect(res.remainingInMemory).toBe(0);
      expect(res.spilled).toBe(0);
      expect(horseDecisionRecordsTally().handsWritten).toBe(8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('spills unsent in-memory rows to disk when DB is unavailable so zero rows are dropped', async () => {
    resetHorseDecisionRecordsWriterForTest(spillDir, { primeTimePacing: false });
    h.mode = 'error';
    for (let i = 1; i <= 5; i += 1) {
      await writeHorseDecisionRecords(H(100 + i), META, RECORDS, ROSTER);
    }
    expect(horseDecisionRecordsTally().heldInMemory).toBe(5);
    expect(horseDecisionRecordsTally().resting).toBe(true);

    const res = await flushHorseDecisionRecordsBeforeShutdown(200);
    expect(res.spilled).toBe(5);
    expect(res.remainingInMemory).toBe(0);
    expect(horseDecisionRecordsTally().heldOnDisk).toBe(5);
  });

  it('server/src/index.ts invokes both OpponentHud and HorseDecisionRecords shutdown flushes', () => {
    const indexSrc = readFileSync(fileURLToPath(new URL('../index.ts', import.meta.url)), 'utf8');
    const persistAt = indexSrc.indexOf('await persistOpponentHudBeforeExit();');
    const flushRecordsAt = indexSrc.indexOf('await flushHorseDecisionRecordsBeforeShutdown(');
    expect(persistAt).toBeGreaterThan(-1);
    expect(flushRecordsAt).toBeGreaterThan(persistAt);
  });
});

describe('Full-backfill payload ceiling & record part cache hit-rate law', () => {
  it('stays under a sane serialized byte ceiling and maintains high cache hit rate across repeated decisions', async () => {
    const stored = new Map<string, HudStoredRow>();
    const opponents = Array.from({ length: 7 }, (_, i) => U(50 + i));
    for (const u of opponents) {
      for (const fam of HUD_FAMILIES) {
        stored.set(`${fam}|${u}`, makePopulatedRow(u, fam, 50));
      }
    }

    const deps = makeDeps(stored);
    const store = new OpponentHudStore(deps);
    store.setRecordReason(true);
    store.setArmed(true);
    for (const fam of HUD_FAMILIES) {
      const w = await store.warmAndAwait(fam, opponents, 150);
      expect(w.ready).toBe(opponents.length);
    }

    const input = {
      family: 'plo5' as const,
      mode: 'cash' as const,
      size: recordSizeOf(8),
      speed: 'table' as const,
      heroId: U(99),
      opponentIds: opponents,
    };

    const first = store.recordPacketFor(input);
    expect(first.opponentRecord).toBeDefined();
    const serializedBytes = Buffer.byteLength(JSON.stringify(first.opponentRecord), 'utf8');
    // 7 fully backfilled multi-family opponents must remain compact (< 64 KiB serialized)
    expect(serializedBytes).toBeGreaterThan(500);
    expect(serializedBytes).toBeLessThan(64 * 1024);

    // Across 20 repeated decisions (140 opponent lookups), all subsequent 19 decisions (133/140 = 95%)
    // must hit record part cache and return identical cached OpponentRecordRead references
    let hits = 0;
    const totalLookups = 20 * opponents.length;
    for (let decision = 0; decision < 20; decision += 1) {
      const next = store.recordPacketFor(input);
      for (const u of opponents) {
        const prevRead = first.opponentRecord!.opponents[u];
        const curRead = next.opponentRecord!.opponents[u];
        expect(curRead).not.toBeNull();
        if (decision > 0 && curRead === prevRead) hits += 1;
      }
    }
    const hitRate = hits / totalLookups;
    expect(hitRate).toBeGreaterThanOrEqual(0.95);
  });
});
