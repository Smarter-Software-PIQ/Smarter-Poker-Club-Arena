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
});
