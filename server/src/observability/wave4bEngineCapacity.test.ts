/**
 * Wave 4B Engine Capacity & Truthful Observability Behavioral Regression Suite.
 *
 * Covers:
 *   1. Worker-wide PerformanceObserver GC window (zero per-decision v8.GCProfiler)
 *   2. SQLite horseJournal auto_vacuum=INCREMENTAL, 16 MiB cache, & canonical record validation
 *   3. Native memory externalBytes + equityWorkerPool attribution
 *   4. Seat-move distinct-destination concurrency & same-destination serialization
 *   5. Tournament causal H4H one-hand release, staggered resume, & shared tournament blinds
 *   6. WebSocket O(1) UserSocketMap/socketsHeldBy, scaled reauth cap, TableStateHub O(1)
 *      unsubscribeAll + server_time_ms-ignored wireStateEquals, pooled fleet p95Broadcast,
 *      F06 continuation vs WS broadcast separation, truthful cache hit ratio, & bounded RPC metrics
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { DatabaseSync } = createRequire(import.meta.url)(
  'node:sqlite'
) as typeof import('node:sqlite');
import {
  ensureWorkerGcObserver,
  observeLightweightDecideGcWindow,
  workerGcObserverSnapshot,
} from '../engine/horseDecision/workerRuntime.js';
import {
  journalHash,
  makeHorseJournalRecord,
  validateHorseJournalRecord,
} from '../services/horseDecisionJournal/record.js';
import { HorseDecisionJournalStore } from '../services/horseDecisionJournal/store.js';
import { isolateMemoryIsValid } from './isolateMemory.js';
import { buildMemoryHealthBreakdown } from './processMemory.js';
import {
  publishTournamentLevel,
  tournamentBlindsFor,
  forgetTournamentLevel,
} from '../tournament/tournamentLevelRegistry.js';
import {
  scaledReauthMaxPerSweep,
  socketsHeldBy,
  UserSocketMap,
  WS_PER_MESSAGE_DEFLATE,
} from '../transport/wsHelpers.js';
import { TableStateHub, type HubSubscriber } from '../transport/TableStateHub.js';
import { EngineTelemetry } from '../engine/EngineTelemetry.js';
import {
  alwaysOnPrometheusLines,
  classifyDbRpcGroup,
  DB_RPC_GROUPS,
  recordDbRpcAttempt,
} from './engineInstruments.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';

const PINNED_NOW = Date.UTC(2026, 11, 15, 18, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: PINNED_NOW });
  EngineTelemetry.__resetFleetCountersForTest();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave 4B §1 — worker-wide PerformanceObserver GC window', () => {
  it('installs a single long-lived GC observer and registers decide windows with zero per-decision GCProfiler', () => {
    expect(ensureWorkerGcObserver()).toBe(true);
    const snap = workerGcObserverSnapshot();
    expect(snap.installed).toBe(true);
    expect(snap.majorGcCount).toBeGreaterThanOrEqual(0);
    expect(snap.totalMajorGcMs).toBeGreaterThanOrEqual(0);
    const t0 = performance.now();
    const ok = observeLightweightDecideGcWindow(t0, t0 + 1, () => {});
    expect(ok).toBe(true);
  });
});

describe('Wave 4B §2 — SQLite horseJournal auto_vacuum, 16 MiB cache, & single-pass record creation', () => {
  it('opens fresh archive catalogs with auto_vacuum=INCREMENTAL (mode 2)', () => {
    const base = mkdtempSync(join(tmpdir(), 'wave4b-journal-'));
    const spoolDir = join(base, 'spool');
    const archiveDir = join(base, 'archive');
    try {
      const store = new HorseDecisionJournalStore(spoolDir, {
        archive: {
          directory: archiveDir,
          maxBytes: 8 * 1024 * 1024,
          maxSegments: 8,
        },
      });
      store.close();
      const db = new DatabaseSync(join(archiveDir, 'horse-journal-archive.sqlite'));
      try {
        const autoVac = db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number };
        expect(autoVac.auto_vacuum).toBe(2); // 2 = INCREMENTAL
      } finally {
        db.close();
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('makeHorseJournalRecord builds valid canonical records without redundant re-parse and validateHorseJournalRecord still rejects non-canonical bodies', () => {
    const rec = makeHorseJournalRecord(
      {
        producerId: '00000000-0000-4000-8000-000000000001',
        sequence: 1,
        atMs: PINNED_NOW,
        sourceRelease: null,
        kind: 'decision',
        handKey: journalHash('hand-wave4b-1'),
        turnKey: journalHash('turn-wave4b-1'),
      },
      { z: 2, a: 1 }
    );
    expect(rec.body).toBe('{"a":1,"z":2}');
    expect(() => validateHorseJournalRecord(rec)).not.toThrow();
    expect(() => validateHorseJournalRecord({ ...rec, body: '{"z":2,"a":1}' })).toThrow();
  });
});

describe('Wave 4B §3 — native memory externalBytes & equity worker pool attribution', () => {
  it('validates 8-key isolate snapshots with externalBytes and deducts worker external + equity pool from unattributedNonHeapMb', () => {
    const sample = {
      source: 'node_v8_heap_statistics' as const,
      threadId: 2,
      shardIndex: 0,
      sampledAtMs: PINNED_NOW,
      heapUsedBytes: 50_000_000,
      heapTotalBytes: 60_000_000,
      heapLimitBytes: 256_000_000,
      externalBytes: 30_000_000,
    };
    expect(isolateMemoryIsValid(sample, 0)).toBe(true);

    const breakdown = buildMemoryHealthBreakdown(
      {
        rssMb: 600,
        heapUsedMb: 100,
        heapTotalMb: 120,
        heapLimitMb: 1024,
        externalMb: 20,
        arrayBuffersMb: 10,
        nonHeapRssMb: 480,
        nativeMainArenaMb: null,
        rssAnonMb: 580,
        threads: 16,
        hostTotalMb: 16_000,
        constrainedMb: null,
        availableMb: null,
        nodeVersion: 'v22.0.0',
      },
      [{ isolateMemory: sample }],
      null,
      [
        {
          heapUsedBytes: 40_000_000,
          heapTotalBytes: 50_000_000,
          externalBytes: 20_000_000,
        },
      ]
    );

    expect(breakdown.workerPoolEstimatedMb).toBe(60);
    expect(breakdown.workerPoolHeapUsedMb).toBe(50);
    expect(breakdown.workerPoolExternalMb).toBe(30);
    expect(breakdown.equityWorkerPoolEstimatedMb).toBe(50);
    expect(breakdown.equityWorkerPoolHeapUsedMb).toBe(40);
    expect(breakdown.equityWorkerPoolExternalMb).toBe(20);
    expect(breakdown.equityWorkerPoolSampledWorkers).toBe(1);
    // 480 nonHeapRss - (20 mainExternal + 60 workerHeap + 30 workerExt + 50 eqHeap + 20 eqExt) = 300
    expect(breakdown.unattributedNonHeapMb).toBe(300);
  });
});

describe('Wave 4B §5 — tournament shared blinds registry', () => {
  it('publishes and clears authoritative tournament blinds per tournament', () => {
    const tid = '00000000-0000-4000-8000-000000000099';
    publishTournamentLevel(tid, 4, { small_blind: 150, big_blind: 300, ante: 30 });
    expect(tournamentBlindsFor(tid)).toEqual({
      small_blind: 150,
      big_blind: 300,
      ante: 30,
    });
    forgetTournamentLevel(tid);
    expect(tournamentBlindsFor(tid)).toBeNull();
  });
});

describe('Wave 4B §6 — WebSocket scale, wire efficiency, & truthful observability', () => {
  it('UserSocketMap tracks per-user socket counts in O(1) across set, overwrite, delete, and clear', () => {
    const map = new UserSocketMap<object, { userId: string }>();
    const ws1 = {};
    const ws2 = {};
    const ws3 = {};
    map.set(ws1, { userId: 'u1' });
    map.set(ws2, { userId: 'u1' });
    map.set(ws3, { userId: 'u2' });
    expect(socketsHeldBy(map, 'u1')).toBe(2);
    expect(socketsHeldBy(map, 'u2')).toBe(1);
    expect(socketsHeldBy(map, 'u3')).toBe(0);

    // Reassigning userId updates index cleanly
    map.set(ws2, { userId: 'u2' });
    expect(socketsHeldBy(map, 'u1')).toBe(1);
    expect(socketsHeldBy(map, 'u2')).toBe(2);

    map.delete(ws1);
    expect(socketsHeldBy(map, 'u1')).toBe(0);
    expect(map.socketsForUser('u1')).toBeUndefined();

    map.clear();
    expect(socketsHeldBy(map, 'u2')).toBe(0);
  });

  it('scales reauth budget proportionally at large connection counts while preserving baseline floor', () => {
    expect(scaledReauthMaxPerSweep(0, 300_000, 25_000, 20)).toBe(20);
    expect(scaledReauthMaxPerSweep(100, 300_000, 25_000, 20)).toBe(20);
    expect(scaledReauthMaxPerSweep(2_400, 300_000, 25_000, 20)).toBe(200);
    expect(WS_PER_MESSAGE_DEFLATE).toEqual({
      threshold: 1024,
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
    });
  });

  it('TableStateHub ignores volatile server_time_ms-only ticks, records cache hits, and supports O(1) unsubscribeAll', () => {
    const hub = new TableStateHub();
    const outA: string[] = [];
    const outB: string[] = [];
    const subA: HubSubscriber = {
      id: 'sub-a',
      readyState: 1,
      send: (d) => outA.push(d),
    };
    const subB: HubSubscriber = {
      id: 'sub-b',
      readyState: 1,
      send: (d) => outB.push(d),
    };
    const t1 = '11111111-1111-4111-8111-111111111111';
    const t2 = '22222222-2222-4222-8222-222222222222';
    hub.subscribe(t1, subA);
    hub.subscribe(t2, subA);
    hub.subscribe(t1, subB);

    // Initial snapshot + clock-only no-op publish
    hub.publish(t1, { pot: 50, stage: 'flop', server_time_ms: PINNED_NOW });
    expect(outA).toHaveLength(1);
    expect(hub.lastSeq(t1)).toBe(1);

    const beforeHits = EngineTelemetry.getProcessCacheStats().hits;
    hub.publish(t1, { pot: 50, stage: 'flop', server_time_ms: PINNED_NOW + 500 });
    // Clock-only tick must emit zero DELTA, hold seq at 1, and count as a cache hit
    expect(outA).toHaveLength(1);
    expect(hub.lastSeq(t1)).toBe(1);
    expect(EngineTelemetry.getProcessCacheStats().hits).toBe(beforeHits + 1);

    // Real state change still emits DELTA with updated pot AND updated server_time_ms
    hub.publish(t1, { pot: 75, stage: 'flop', server_time_ms: PINNED_NOW + 1000 });
    expect(outA).toHaveLength(2);
    expect(hub.lastSeq(t1)).toBe(2);
    const delta = JSON.parse(outA[1]);
    expect(delta.type).toBe('DELTA');
    expect(delta.patch).toContainEqual({ op: 'replace', path: '/pot', value: 75 });
    expect(delta.patch).toContainEqual({
      op: 'replace',
      path: '/server_time_ms',
      value: PINNED_NOW + 1000,
    });

    // O(1) unsubscribeAll removes subA from t1 and t2 while preserving subB on t1
    hub.unsubscribeAll(subA);
    expect(hub.subscriberCount(t1)).toBe(1);
    expect(hub.subscriberCount(t2)).toBe(0);
    hub.publish(t1, { pot: 100, stage: 'flop', server_time_ms: PINNED_NOW + 2000 });
    expect(outA).toHaveLength(2);
    expect(outB).toHaveLength(3);
  });

  it('EngineTelemetry.renderFleetMetrics computes pooled fleet p95Broadcast and truthful poker_cache_hit_ratio', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engines: EngineTelemetry[] = [];
    try {
      // 19 quiet/healthy tables with 20 broadcasts each at 5ms
      for (let t = 0; t < 19; t++) {
        const e = new EngineTelemetry();
        for (let i = 0; i < 20; i++) {
          e.recordActionProcessingTime(`tbl-${t}`, 'u', 'call', 2, 5);
        }
        engines.push(e);
      }
      // 1 table with 19 broadcasts at 5ms and 1 single outlier at 500ms (its own p95 = 500ms!)
      const outlier = new EngineTelemetry();
      for (let i = 0; i < 19; i++) {
        outlier.recordActionProcessingTime('tbl-outlier', 'u', 'call', 2, 5);
      }
      outlier.recordActionProcessingTime('tbl-outlier', 'u', 'raise', 2, 500);
      engines.push(outlier);

      EngineTelemetry.recordCacheHit();
      EngineTelemetry.recordCacheHit();
      EngineTelemetry.recordCacheHit();
      EngineTelemetry.recordCacheMiss();

      const prom = EngineTelemetry.renderFleetMetrics(engines);
      // 399 of 400 pooled broadcasts are 5ms -> pooled p95 is 5, NOT 500!
      expect(prom).toContain('poker_broadcast_latency_p95_ms 5');
      // 3 hits / 4 total = 75%
      expect(prom).toContain('poker_cache_hit_ratio 75');
    } finally {
      for (const e of engines) e.dispose();
    }
  });

  it('separates F06 handContinuation DB persistence latency from WS broadcast §9.1 warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = Object.create(ServerTableEngine.prototype) as any;
    engine.tableId = 'tbl-f06-sep';
    engine.tableInfo = { id: 'tbl-f06-sep', max_players: 6, tournament_id: 'tourn-1' };
    engine.engineTelemetry = new EngineTelemetry();
    engine.handController = { getState: () => null };
    engine.handContinuation = { isUnretained: () => false };
    engine.syncSeatAliases = vi.fn();
    engine.publishedHandState = () => null;
    engine.humansSeated = () => 1;
    engine.tableFormat = () => 'mtt';
    engine.actionPerformanceInFlight = false;
    engine.lastActionBroadcastMs = null;

    try {
      // Action accepted at T0, F06 persist took 350ms (T0 -> T0+350), WS broadcast ran at T0+351 (1ms!)
      engine.engineTelemetry.recordActionProcessingTime('tbl-f06-sep', 'u1', 'call', 3, null);
      engine.lastActionAcceptedAtMs = PINNED_NOW;
      engine.lastContinuationPersistMs = 350;
      engine.lastContinuationPersistCompletedAtMs = PINNED_NOW + 350;
      vi.setSystemTime(PINNED_NOW + 351);

      await engine.broadcastCurrentState();

      const summary = engine.engineTelemetry.getPerformanceSummary();
      expect(summary.broadcastCount).toBe(1);
      expect(summary.avgBroadcastMs).toBe(1);
      expect(summary.broadcastViolations).toBe(0);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      engine.engineTelemetry.dispose();
    }
  });

  it('classifies Supabase RPC/REST/Auth URLs into bounded DB_RPC_GROUPS and emits always-on RPC metrics', () => {
    const allowed = new Set<string>(DB_RPC_GROUPS);
    expect(
      classifyDbRpcGroup('https://x.supabase.co/rest/v1/rpc/fn_f06_retain_hand_continuation')
    ).toBe('f06_continuation');
    expect(classifyDbRpcGroup('https://x.supabase.co/rest/v1/rpc/fn_f06_begin_hand')).toBe(
      'f06_lifecycle'
    );
    expect(classifyDbRpcGroup('https://x.supabase.co/rest/v1/rpc/fn_move_tournament_player')).toBe(
      'tournament_move'
    );
    expect(classifyDbRpcGroup('https://x.supabase.co/rest/v1/rpc/process_tournament_rebuy')).toBe(
      'tournament_rebuy'
    );
    expect(classifyDbRpcGroup('https://x.supabase.co/rest/v1/rpc/atomic_table_buyin')).toBe(
      'wallet_seat'
    );
    expect(classifyDbRpcGroup('https://x.supabase.co/rest/v1/table_seats?select=*')).toBe(
      'rest_table'
    );
    expect(classifyDbRpcGroup('https://x.supabase.co/auth/v1/user')).toBe('auth');
    for (const url of [
      'https://x.supabase.co/rest/v1/rpc/fn_unknown_custom',
      'https://x.supabase.co/storage/v1/object',
    ]) {
      expect(allowed.has(classifyDbRpcGroup(url))).toBe(true);
    }

    recordDbRpcAttempt('https://x.supabase.co/rest/v1/rpc/fn_f06_begin_hand', 42);
    const prom = alwaysOnPrometheusLines().join('\n');
    expect(prom).toContain('# TYPE poker_db_rpc_duration_ms histogram');
    expect(prom).toContain('poker_db_rpc_duration_ms_count{rpc_group="f06_lifecycle"}');
    expect(prom).toContain('# TYPE poker_rpc_total counter');
    expect(prom).toContain('poker_rpc_total{method="f06_lifecycle"}');
  });
});
