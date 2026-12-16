import { basename } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { HorseDecisionJournalStore, horseJournalCapacityReason } from './store.js';
import { horseJournalFailureKind } from './failure.js';
import { startHorseJournalKeep } from './keep.js';
import {
  journalPressureRetentionSegments,
  journalPressureTrimEnabled,
  memoryGovernorThresholds,
  memoryPressureLevel,
} from '../../observability/memoryGovernor.js';
import { sampleIsolateMemory } from '../../observability/isolateMemory.js';

if (isMainThread || !parentPort) throw Error('Horse journal requires its private worker');
const port = parentPort;
try {
  const store = new HorseDecisionJournalStore(workerData.directory, {
    archive: workerData.archive,
  });
  // THE KEEP COPY (keep.ts): null while its setting is off, which is the
  // default. It is only ever handed records this thread has already appended
  // and acknowledged, and nothing it does can reach the code around it.
  const keep = startHorseJournalKeep(workerData);
  const thresholds = memoryGovernorThresholds(process.env);
  // Only an enforcing governor (MEMORY_GOVERNOR_MODE=enforce) may bound the
  // ring; observe mode leaves the configured allocation alone.
  const pressureTrimEnabled = journalPressureTrimEnabled(process.env);
  const archiveBase =
    typeof workerData?.archive?.directory === 'string'
      ? basename(workerData.archive.directory)
      : '';
  const shardMatch = /^archive-shard-([1-9][0-9]*)$/.exec(archiveBase);
  const shardIndex = shardMatch ? Number(shardMatch[1]) : 0;
  port.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'STOP') {
      try {
        keep?.stop();
      } catch {
        /* the keep copy can never change how the writer stops */
      }
      store.close();
      port.postMessage({ type: 'STOPPED' });
      port.close();
      return;
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === 'STATS') {
      // Aggregate-only diagnostics for /health. A failed read answers null and
      // never reclassifies the writer: a probe must not stop capture.
      let stats: ReturnType<typeof store.storageStats> | null = null;
      try {
        stats = store.storageStats();
      } catch {
        stats = null;
      }
      const isolateMemory = sampleIsolateMemory(shardIndex);
      port.postMessage({ type: 'STATS', stats, isolateMemory });
      return;
    }
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      message.type === 'MIGRATE_AUTO_VACUUM'
    ) {
      const rawMinFreelist = (message as { minFreelistBytes?: unknown }).minFreelistBytes;
      const minFreelistBytes = typeof rawMinFreelist === 'number' ? rawMinFreelist : undefined;
      let result: ReturnType<typeof store.migrateLegacyAutoVacuumIfNeeded>;
      try {
        result = store.migrateLegacyAutoVacuumIfNeeded(
          minFreelistBytes !== undefined ? { minFreelistBytes } : undefined
        );
      } catch {
        result = {
          migrated: false,
          reason: 'failed',
          autoVacuumMode: 0,
          freelistBytesBefore: 0,
          freelistBytesAfter: 0,
        };
      }
      let stats: ReturnType<typeof store.storageStats> | null = null;
      try {
        stats = store.storageStats();
      } catch {
        stats = null;
      }
      const isolateMemory = sampleIsolateMemory(shardIndex);
      port.postMessage({ type: 'VACUUM_DONE', ...result, stats, isolateMemory });
      return;
    }
    if (message && typeof message === 'object' && 'type' in message && message.type === 'PROBE') {
      // A paused publisher asks whether a quota has room for its next batch.
      // Read-only: nothing is reserved, written or deleted. A probe that cannot
      // be answered says no room, and never reclassifies or stops the writer.
      let reason: ReturnType<typeof store.capacityRefusal> | undefined;
      try {
        reason = store.capacityRefusal((message as { records?: unknown }).records as never);
      } catch {
        reason = undefined;
      }
      port.postMessage(
        reason === null
          ? { type: 'CAPACITY', room: true }
          : reason === undefined
            ? { type: 'CAPACITY', room: false }
            : { type: 'CAPACITY', room: false, reason }
      );
      return;
    }
    try {
      const batch = message as { type?: string; records?: unknown[] };
      if (batch?.type !== 'APPEND' || !Array.isArray(batch.records) || batch.records.length > 16)
        throw Error('Invalid batch');
      // appendBatch validates every record before it writes anything (the
      // legacy spool and the archive both do), so this thread does not walk
      // each record's body a second time on its way in.
      const records = batch.records as import('./record.js').HorseJournalRecord[];
      // MEMORY GOVERNOR (Phase 6): whole-process RSS is readable from this
      // thread, so the writer bounds its own ring while the process is over
      // the soft ceiling, with no message from the main thread to lose.
      if (workerData.archive && pressureTrimEnabled) {
        let rssMb = Number.NaN;
        try {
          rssMb = process.memoryUsage.rss() / 1e6;
        } catch {
          rssMb = Number.NaN;
        }
        store.setPressureRetention(
          journalPressureRetentionSegments(
            memoryPressureLevel(rssMb, thresholds),
            workerData.archive.maxSegments,
            store.heldSegmentCount()
          )
        );
      }
      const statuses = store.appendBatch(records);
      port.postMessage({
        type: 'ACK',
        receipts: records.map((record, i) => ({
          eventId: record.eventId,
          sha256: record.sha256,
          status: statuses[i],
        })),
      });
      try {
        keep?.offer(records);
      } catch {
        /* the keep copy can never fail an append that is already acknowledged */
      }
    } catch (error) {
      // No paths, cards, identities or SQL errors in runtime/public messages.
      port.postMessage({
        type: horseJournalFailureKind(error),
        reason: horseJournalCapacityReason(error),
      });
    }
  });
  port.postMessage({ type: 'READY' });
} catch (error) {
  port.postMessage({
    type: horseJournalFailureKind(error),
    reason: horseJournalCapacityReason(error),
  });
  port.close();
}
