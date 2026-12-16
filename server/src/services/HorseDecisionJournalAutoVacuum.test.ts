import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { HorseDecisionJournalStore } from './horseDecisionJournal/store.js';
import type { HorseJournalRecord } from './horseDecisionJournal/record.js';
import {
  HorseDecisionJournalPublisher,
  horseDecisionJournalWorkerMemories,
  orchestrateSequentialJournalAutoVacuum,
  relayHorseDecisionJournalHealth,
  HORSE_JOURNAL_VACUUM_WATCHDOG_MS,
  type HorseJournalWorker,
} from './HorseDecisionJournal.js';

const { DatabaseSync } = createRequire(import.meta.url)(
  'node:sqlite'
) as typeof import('node:sqlite');

const folders: string[] = [];
const stores: HorseDecisionJournalStore[] = [];

const folder = () => {
  const p = mkdtempSync(join(tmpdir(), 'horse-journal-autovacuum-test-'));
  folders.push(p);
  return p;
};

const store = (
  dir: string,
  limits?: ConstructorParameters<typeof HorseDecisionJournalStore>[1]
) => {
  const s = new HorseDecisionJournalStore(dir, limits);
  stores.push(s);
  return s;
};

class FakeWorker implements HorseJournalWorker {
  sent: Array<Parameters<HorseJournalWorker['postMessage']>[0]> = [];
  listeners = new Map<string, (v: any) => void>();
  terminate = vi.fn(async () => 0);
  postMessage(message: Parameters<HorseJournalWorker['postMessage']>[0]) {
    this.sent.push(message);
  }
  on(event: string, callback: (value: any) => void) {
    this.listeners.set(event, callback);
  }
  emit(message: any) {
    this.listeners.get('message')?.(message);
  }
}

const STATS_ARCHIVE = {
  compressedBytes: 10,
  segments: 1,
  records: 3,
  pendingSegments: 0,
  publishedSegments: 1,
  retiredSegments: 4,
  retiredRecords: 12,
  catalogBytes: 40960,
  maxRowid: 3,
  maxBytes: 1024,
  maxSegments: 100,
  maxRecords: 1600,
  maxCatalogBytes: 6 * 1024 * 1024 * 1024,
  appliedMaxCatalogBytes: 6 * 1024 * 1024 * 1024,
};

afterEach(() => {
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      /* already closed by the test */
    }
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
  vi.useRealTimers();
});

describe('HorseDecisionJournal Wave 5B legacy auto_vacuum migration and workerMemory', () => {
  it('migrates legacy auto_vacuum=NONE catalogs to INCREMENTAL, buffers records in vacuuming state, runs strictly 1 shard at a time, and exposes workerMemory (Wave 5B)', async () => {
    // 1. Store-level legacy auto_vacuum=0 -> auto_vacuum=2 conversion + freelist reclamation.
    const dir = folder();
    const archiveOpts = {
      directory: join(dir, 'archive'),
      maxBytes: 1024 * 1024,
      maxSegments: 100,
    };
    const s = store(dir, { archive: archiveOpts });
    // Downgrade catalog to legacy auto_vacuum=0 and create real freelist pages.
    s.close();
    const rawDb = new DatabaseSync(join(dir, 'archive', 'horse-journal-archive.sqlite'));
    try {
      rawDb.exec('PRAGMA auto_vacuum=NONE; VACUUM;');
      rawDb.exec('CREATE TABLE _wave5_pad(id INTEGER PRIMARY KEY, blob BLOB);');
      const pad = Buffer.alloc(16_384, 0x41);
      for (let i = 0; i < 16; i++) {
        rawDb.prepare('INSERT INTO _wave5_pad VALUES(?,?)').run(i, pad);
      }
      rawDb.exec('DROP TABLE _wave5_pad;');
      expect(
        (rawDb.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum
      ).toBe(0);
      expect(
        (rawDb.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count
      ).toBeGreaterThan(0);
    } finally {
      rawDb.close();
    }

    const reopened = store(dir, { archive: archiveOpts });
    expect(reopened.storageStats().archive?.autoVacuumMode).toBe(0);
    expect(reopened.storageStats().archive?.freelistBytes).toBeGreaterThan(0);

    // Below threshold: no-op.
    const skipped = reopened.migrateLegacyAutoVacuumIfNeeded({
      minFreelistBytes: 1024 * 1024 * 1024,
    });
    expect(skipped).toMatchObject({
      migrated: false,
      reason: 'below_freelist_threshold',
      autoVacuumMode: 0,
    });

    // Meets threshold + disk headroom: converts to auto_vacuum=2 (INCREMENTAL) and reclaims freelist.
    const migrated = reopened.migrateLegacyAutoVacuumIfNeeded({ minFreelistBytes: 4096 });
    expect(migrated.migrated).toBe(true);
    expect(migrated.reason).toBe('migrated');
    expect(migrated.autoVacuumMode).toBe(2);
    expect(migrated.freelistBytesBefore).toBeGreaterThan(0);
    expect(migrated.freelistBytesAfter).toBe(0);
    expect(reopened.storageStats().archive?.autoVacuumMode).toBe(2);

    // Second call sees already_incremental and skips immediately.
    const second = reopened.migrateLegacyAutoVacuumIfNeeded({ minFreelistBytes: 4096 });
    expect(second).toMatchObject({
      migrated: false,
      reason: 'already_incremental',
      autoVacuumMode: 2,
    });

    // 2. Publisher vacuuming state: drains inFlight===0, pauses APPEND while buffering new records,
    //    uses 180s vacuum watchdog instead of 5s ACK watchdog, and resumes dispatch() on VACUUM_DONE.
    let clock = 1_000;
    const w = new FakeWorker();
    const p = new HorseDecisionJournalPublisher(w, () => {}, { now: () => clock });
    w.emit({ type: 'READY' });
    p.record('decision', 'hand-a', 'turn-1', { n: 1 });
    expect(w.sent.filter((m) => m.type === 'APPEND')).toHaveLength(1);

    // Request migration while APPEND #1 is still in flight -> waits for ACK before MIGRATE_AUTO_VACUUM.
    const migPromise = p.requestAutoVacuumMigration({ minFreelistBytes: 4096 });
    expect(w.sent.some((m) => m.type === 'MIGRATE_AUTO_VACUUM')).toBe(false);

    // Drain inFlight to 0 via ACK -> immediately transitions to vacuuming and sends MIGRATE_AUTO_VACUUM.
    const firstBatch = (
      w.sent.find((m) => m.type === 'APPEND') as { records: HorseJournalRecord[] }
    ).records;
    w.emit({
      type: 'ACK',
      receipts: firstBatch.map((r) => ({
        eventId: r.eventId,
        sha256: r.sha256,
        status: 'recorded',
      })),
    });
    expect(p.health().mode).toBe('vacuuming');
    expect(w.sent.filter((m) => m.type === 'MIGRATE_AUTO_VACUUM')).toHaveLength(1);

    // Incoming records buffer cleanly in queue without dispatching APPEND during vacuuming.
    p.record('decision', 'hand-b', 'turn-2', { n: 2 });
    expect(p.health().queued).toBe(1);
    expect(w.sent.filter((m) => m.type === 'APPEND')).toHaveLength(1);

    // Vacuum watchdog constant is 180,000 ms (not the 5s ACK watchdog).
    expect(HORSE_JOURNAL_VACUUM_WATCHDOG_MS).toBe(180_000);
    clock += 30_000;
    expect(p.health().mode).toBe('vacuuming');

    // VACUUM_DONE updates autoVacuumMode + workerMemory, returns to ready, and flushes buffered record.
    const sampleMem = {
      source: 'node_v8_heap_statistics' as const,
      threadId: 9,
      shardIndex: 0,
      sampledAtMs: Date.UTC(2026, 11, 16, 4, 0, 0),
      heapUsedBytes: 24_000_000,
      heapTotalBytes: 40_000_000,
      heapLimitBytes: 256_000_000,
      externalBytes: 8_000_000,
    };
    w.emit({
      type: 'VACUUM_DONE',
      migrated: true,
      reason: 'migrated',
      autoVacuumMode: 2,
      freelistBytesBefore: 65_536,
      freelistBytesAfter: 0,
      stats: { archive: { ...STATS_ARCHIVE, freelistBytes: 0, autoVacuumMode: 2 } },
      isolateMemory: sampleMem,
    });
    const migResult = await migPromise;
    expect(migResult.migrated).toBe(true);
    expect(p.health().mode).toBe('ready');
    expect(p.health().autoVacuumMode).toBe(2);
    expect(p.health().workerMemory).toEqual(sampleMem);
    // Buffered record #2 is immediately dispatched on resume.
    expect(w.sent.filter((m) => m.type === 'APPEND')).toHaveLength(2);
    const secondBatch = (
      w.sent.filter((m) => m.type === 'APPEND')[1] as {
        records: HorseJournalRecord[];
      }
    ).records;
    w.emit({
      type: 'ACK',
      receipts: secondBatch.map((r) => ({
        eventId: r.eventId,
        sha256: r.sha256,
        status: 'recorded',
      })),
    });
    const stopP = p.stop();
    w.emit({ type: 'STOPPED' });
    await stopP;

    // 3. Sequential orchestrator runs strictly one shard at a time (never overlaps).
    let activeVacuums = 0;
    let maxConcurrentVacuums = 0;
    const order: number[] = [];
    const makeTarget = (idx: number) => ({
      async requestAutoVacuumMigration() {
        activeVacuums++;
        maxConcurrentVacuums = Math.max(maxConcurrentVacuums, activeVacuums);
        order.push(idx);
        await Promise.resolve();
        activeVacuums--;
        return {
          migrated: true,
          reason: 'migrated' as const,
          autoVacuumMode: 2,
          freelistBytesBefore: 100,
          freelistBytesAfter: 0,
        };
      },
    });
    const seqResults = await orchestrateSequentialJournalAutoVacuum([
      makeTarget(0),
      makeTarget(1),
      makeTarget(2),
    ]);
    expect(seqResults).toHaveLength(3);
    expect(maxConcurrentVacuums).toBe(1);
    expect(order).toEqual([0, 1, 2]);

    // 4. Relayed workerMemory is collected by horseDecisionJournalWorkerMemories().
    relayHorseDecisionJournalHealth(
      {
        mode: 'ready',
        lastFailureReason: null,
        pausedReason: null,
        pausedSince: null,
        failedSince: null,
        queued: 0,
        ...STATS_ARCHIVE,
        autoVacuumMode: 2,
        workerMemory: sampleMem,
        statsAgeMs: 10,
        reportAgeMs: null,
      },
      'shard-mem-0'
    );
    expect(horseDecisionJournalWorkerMemories()).toContainEqual(sampleMem);
  });

  it('cancels queued auto-vacuum on stop() and never launches MIGRATE_AUTO_VACUUM during shutdown (Wave 6B)', async () => {
    const w = new FakeWorker();
    const p = new HorseDecisionJournalPublisher(w, () => {}, { now: () => 1_000 });
    w.emit({ type: 'READY' });
    p.record('decision', 'hand-stop', 'turn-1', { n: 1 });
    expect(w.sent.filter((m) => m.type === 'APPEND')).toHaveLength(1);

    // Queue vacuum while APPEND is in flight.
    const migPromise = p.requestAutoVacuumMigration({ minFreelistBytes: 4096 });
    expect(w.sent.some((m) => m.type === 'MIGRATE_AUTO_VACUUM')).toBe(false);

    // Shutdown starts before APPEND ACKs -> vacuum request settles immediately as failed.
    const stopPromise = p.stop();
    const migResult = await migPromise;
    expect(migResult).toMatchObject({ migrated: false, reason: 'failed' });

    // APPEND ACK arrives during shutdown -> must send STOP, NEVER MIGRATE_AUTO_VACUUM.
    const batch = (w.sent.find((m) => m.type === 'APPEND') as { records: HorseJournalRecord[] })
      .records;
    w.emit({
      type: 'ACK',
      receipts: batch.map((r) => ({
        eventId: r.eventId,
        sha256: r.sha256,
        status: 'recorded',
      })),
    });
    expect(w.sent.some((m) => m.type === 'MIGRATE_AUTO_VACUUM')).toBe(false);
    expect(w.sent.some((m) => m.type === 'STOP')).toBe(true);

    w.emit({ type: 'STOPPED' });
    await stopPromise;
  });

  it('cancels queued auto-vacuum on capacity pause() and does not launch an uncoordinated VACUUM upon unpause (Wave 6B)', async () => {
    const w = new FakeWorker();
    const p = new HorseDecisionJournalPublisher(w, () => {}, { now: () => 1_000 });
    w.emit({ type: 'READY' });
    p.record('decision', 'hand-cap', 'turn-1', { n: 1 });

    // Queue vacuum while APPEND is in flight.
    const migPromise = p.requestAutoVacuumMigration({ minFreelistBytes: 4096 });

    // Writer answers UNAVAILABLE with a capacity quota reason -> enters paused and cancels vacuum.
    w.emit({ type: 'UNAVAILABLE', reason: 'archive_bytes' });
    const migResult = await migPromise;
    expect(migResult).toMatchObject({ migrated: false, reason: 'failed' });
    expect(p.health().mode).toBe('paused');

    // Capacity clears later -> resumes APPEND dispatch without launching MIGRATE_AUTO_VACUUM.
    w.emit({ type: 'CAPACITY', room: true });
    expect(p.health().mode).toBe('ready');
    expect(w.sent.some((m) => m.type === 'MIGRATE_AUTO_VACUUM')).toBe(false);
    expect(w.sent.filter((m) => m.type === 'APPEND')).toHaveLength(2);

    const stopPromise = p.stop();
    const retryBatch = (
      w.sent.filter((m) => m.type === 'APPEND')[1] as { records: HorseJournalRecord[] }
    ).records;
    w.emit({
      type: 'ACK',
      receipts: retryBatch.map((r) => ({
        eventId: r.eventId,
        sha256: r.sha256,
        status: 'recorded',
      })),
    });
    w.emit({ type: 'STOPPED' });
    await stopPromise;
  });

  it('awaits retired worker termination on 180s vacuum watchdog trip before settling vacuumRequest (Wave 6B)', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });

    let clock = 1_000;
    let resolveTerminate!: (code: number) => void;
    const w = new FakeWorker();
    w.terminate = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          resolveTerminate = resolve;
        })
    );
    const replacement = new FakeWorker();
    const p = new HorseDecisionJournalPublisher(w, () => {}, {
      now: () => clock,
      restart: () => replacement,
    });
    w.emit({ type: 'READY' });

    let settled = false;
    const migPromise = p.requestAutoVacuumMigration({ minFreelistBytes: 4096 }).then((res) => {
      settled = true;
      return res;
    });
    expect(p.health().mode).toBe('vacuuming');

    // Advance past 180s vacuum watchdog so it trips on the 1s watchdog interval.
    clock += HORSE_JOURNAL_VACUUM_WATCHDOG_MS + 1_000;
    await vi.advanceTimersByTimeAsync(1_000);

    // Worker termination has been requested, but terminate() has NOT finished yet:
    // migPromise MUST remain pending so shard j+1 cannot start a concurrent VACUUM!
    expect(w.terminate).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    // Once the C++ VACUUM worker thread actually exits, migPromise settles cleanly.
    resolveTerminate(0);
    const result = await migPromise;
    expect(settled).toBe(true);
    expect(result).toMatchObject({ migrated: false, reason: 'failed' });

    const stopP = p.stop();
    await vi.advanceTimersByTimeAsync(1_500);
    replacement.emit({ type: 'READY' });
    replacement.emit({ type: 'STOPPED' });
    await stopP;
  });

  it('enforces PRAGMA journal_mode=DELETE rollback headroom (>= max(catalogBytes, 2*live) + diskFloorBytes) in archive.directory (Wave 6B)', () => {
    const dir = folder();
    const archiveOpts = {
      directory: join(dir, 'archive'),
      maxBytes: 1024 * 1024,
      maxSegments: 100,
      diskFloorBytes: 64 * 1024,
    };
    const s = store(dir, { archive: archiveOpts });
    s.close();

    // Build a legacy auto_vacuum=0 catalog with heavy fragmentation so catalogBytes >> 2 * liveCatalogBytes.
    const rawDb = new DatabaseSync(join(dir, 'archive', 'horse-journal-archive.sqlite'));
    try {
      rawDb.exec('PRAGMA auto_vacuum=NONE; VACUUM;');
      rawDb.exec('CREATE TABLE _wave6_pad(id INTEGER PRIMARY KEY, blob BLOB);');
      const pad = Buffer.alloc(32_768, 0x42);
      for (let i = 0; i < 32; i++) {
        rawDb.prepare('INSERT INTO _wave6_pad VALUES(?,?)').run(i, pad);
      }
      rawDb.exec('DROP TABLE _wave6_pad;');
    } finally {
      rawDb.close();
    }

    const reopened = store(dir, { archive: archiveOpts });
    const stats = reopened.storageStats().archive!;
    const catalogBytes = stats.catalogBytes;
    const freelistBytes = stats.freelistBytes;
    const liveCatalogBytes = Math.max(0, catalogBytes - freelistBytes);
    expect(catalogBytes).toBeGreaterThan(liveCatalogBytes * 2);

    // Supply free space ABOVE (2 * liveCatalogBytes + diskFloorBytes) yet BELOW (catalogBytes + diskFloorBytes).
    const insufficientArchiveFree = liveCatalogBytes * 2 + archiveOpts.diskFloorBytes + 4096;
    expect(insufficientArchiveFree).toBeLessThan(catalogBytes + archiveOpts.diskFloorBytes);

    const refused = reopened.migrateLegacyAutoVacuumIfNeeded({
      minFreelistBytes: 4096,
      freeBytesAt: (pathChecked) =>
        pathChecked === archiveOpts.directory ? insufficientArchiveFree : 1024 * 1024 * 1024,
    });
    expect(refused).toMatchObject({
      migrated: false,
      reason: 'insufficient_disk_headroom',
      autoVacuumMode: 0,
    });
    expect(reopened.storageStats().archive?.autoVacuumMode).toBe(0);

    // Once archive.directory meets max(catalogBytes, 2 * liveCatalogBytes) + diskFloorBytes, migration succeeds.
    const sufficientArchiveFree =
      Math.max(catalogBytes, liveCatalogBytes * 2) + archiveOpts.diskFloorBytes;
    const migrated = reopened.migrateLegacyAutoVacuumIfNeeded({
      minFreelistBytes: 4096,
      freeBytesAt: (pathChecked) =>
        pathChecked === archiveOpts.directory ? sufficientArchiveFree : 1024 * 1024 * 1024,
    });
    expect(migrated).toMatchObject({
      migrated: true,
      reason: 'migrated',
      autoVacuumMode: 2,
      freelistBytesAfter: 0,
    });
  });

  it('resolves replaced shard clients dynamically via resolveTarget instead of skipping a restarting shard (Wave 6B)', async () => {
    const migratedShards: string[] = [];
    const makeClient = (label: string) => ({
      label,
      async requestAutoVacuumMigration() {
        migratedShards.push(label);
        return {
          migrated: true,
          reason: 'migrated' as const,
          autoVacuumMode: 2,
          freelistBytesBefore: 8192,
          freelistBytesAfter: 0,
        };
      },
    });

    const replacement1 = makeClient('shard-1-replacement');
    const clients = [
      {
        label: 'shard-0',
        async requestAutoVacuumMigration() {
          migratedShards.push('shard-0');
          // Simulate shard 1 crashing and being replaced while shard 0 is vacuuming.
          clients[1] = replacement1;
          return {
            migrated: true,
            reason: 'migrated' as const,
            autoVacuumMode: 2,
            freelistBytesBefore: 8192,
            freelistBytesAfter: 0,
          };
        },
      },
      makeClient('shard-1-original'),
    ];

    const results = await orchestrateSequentialJournalAutoVacuum(clients, {
      resolveTarget: async (idx) => {
        await Promise.resolve();
        return clients[idx];
      },
    });
    expect(results).toHaveLength(2);
    expect(migratedShards).toEqual(['shard-0', 'shard-1-replacement']);
  });

  it('HorseDecisionWorkerRuntime answers JOURNAL_MIGRATE_AUTO_VACUUM cleanly with no_archive instead of crashing the shard (Wave 6B)', async () => {
    const { HorseDecisionWorkerRuntime } = await import('../engine/horseDecision/workerRuntime.js');
    const sent: unknown[] = [];
    const runtime = new HorseDecisionWorkerRuntime((msg) => sent.push(msg));
    runtime.receive({
      type: 'JOURNAL_MIGRATE_AUTO_VACUUM',
      requestId: 'jvac-unit-1',
    } as never);
    expect(sent).toEqual([
      {
        type: 'JOURNAL_MIGRATE_AUTO_VACUUM_ACK',
        requestId: 'jvac-unit-1',
        result: {
          migrated: false,
          reason: 'no_archive',
          autoVacuumMode: 0,
          freelistBytesBefore: 0,
          freelistBytesAfter: 0,
        },
      },
    ]);
  });
});
