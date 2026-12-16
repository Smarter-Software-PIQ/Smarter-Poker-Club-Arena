/**
 * LAW: Wave 5B Engine Pre-Deal Drain Candidate, Background DB Bulkhead,
 * Keep-Alive Cold-Start, Event-Loop Lag Telemetry, HorseJournal Legacy
 * auto_vacuum=INCREMENTAL Migration + Worker Memory Attribution, and
 * Multi-Tournament Storm Soak.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 5B engine pre-deal, bulkhead, keep-alive, telemetry, journal vacuum & soak laws', () => {
  it('1. eliminates serial fn_cash_hourly_table_close on non-candidate horse-only cash hands via coalesced 10s cache + pre-deal overlap', () => {
    const hourly = read('server/src/services/supabase/cashHourlyTables.ts');
    expect(hourly).toContain('export const HOURLY_DRAIN_CANDIDATE_CACHE_TTL_MS = 10_000;');
    expect(hourly).toContain('export function hourlyCashFloorPolicyEnabledHere(): boolean');
    expect(hourly).toContain('export function invalidateHourlyDrainCandidateCache(): void');
    expect(hourly).toContain('export async function readCachedHourlyDrainCandidate(');
    expect(hourly).toContain("supabase.rpc('fn_cash_hourly_table_drain_candidate')");

    const bulkhead = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    expect(bulkhead).toContain("'fn_cash_hourly_table_drain_candidate'");
    expect(bulkhead).toContain("'fn_nit_enforce'");

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain('void readCachedHourlyDrainCandidate().catch(() => {});');
    expect(dealing).toContain('const drainCandidate = await readCachedHourlyDrainCandidate();');
    expect(dealing).toContain(
      'if (drainCandidate.ok && drainCandidate.candidateId !== this.tableId) return false;'
    );

    const fleet = read('server/src/services/HorseFleetManager.ts');
    expect(fleet).toContain('invalidateHourlyDrainCandidateCache()');
  });

  it('2. elevates processLeavePending & adoptMovedPresence to high bulkhead priority, stamps sit_out_eviction only on DB work, and coalesces cluster top-up misses', () => {
    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain(
      "runWithEventDbPriority('high', () => {\n          rawSweep = processLeavePending("
    );

    const base = read('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain("runWithEventDbPriority('high', () =>\n        readCashMoveArrivals(");
    expect(base).toContain("this.setLoopPhase('sit_out_eviction');");

    const wallets = read('server/src/services/supabase/wallets.ts');
    expect(wallets).toContain('inFlightClusterTopUpScans');
    expect(wallets).toContain('function scanClusterHorseTopUp(');
  });

  it('3. fixes keep-alive cold-start race synchronously before await, exports keep-alive stats, and isolates non-tournament background sweeps in BackgroundDatabaseBulkhead', () => {
    const client = read('server/src/services/supabase/client.ts');
    const reqIdx = client.indexOf('const req = fetch(attemptInput,');
    const postInitIdx = client.indexOf('const postInit = createSupabaseKeepAliveDispatcher();');
    const awaitReqIdx = client.indexOf('const response = await req;');
    expect(reqIdx).toBeGreaterThan(-1);
    expect(postInitIdx).toBeGreaterThan(reqIdx);
    expect(awaitReqIdx).toBeGreaterThan(postInitIdx);
    expect(client).toContain('export function getSupabaseKeepAliveStats(');
    expect(client).toContain('bounded && eventKey === null && isInBackgroundDbLane()');
    expect(client).toContain('backgroundDatabaseBulkhead.acquire(');
    expect(client).toContain('backgroundDatabaseBulkhead.release(');

    const bg = read('server/src/services/supabase/backgroundDatabaseBulkhead.ts');
    expect(bg).toContain('export const BACKGROUND_DB_MAX_IN_FLIGHT = 4;');
    expect(bg).toContain('export const BACKGROUND_DB_MAX_PARKED = 256;');
    expect(bg).toContain('export class BackgroundDatabaseBulkhead');
    expect(bg).toContain('export function runInBackgroundDbLane<T>(');
    expect(bg).toContain('export function isInBackgroundDbLane(): boolean');
    expect(bg).toContain('openForShutdown(): void');

    const indexSrc = read('server/src/index.ts');
    expect(indexSrc).toContain('backgroundDatabaseBulkhead.openForShutdown();');

    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('backgroundDbBulkhead: backgroundDatabaseBulkhead.snapshot()');
    expect(gs).toContain('supabaseKeepAlive: getSupabaseKeepAliveStats()');

    for (const [file, source] of [
      ['server/src/services/HorseLifecycleManager.ts', 'HorseLifecycleManager'],
      ['server/src/services/HorseDiamondSpinsDriver.ts', 'HorseDiamondSpinsDriver'],
      ['server/src/services/HorseFleetManager.ts', 'HorseFleetManager'],
      ['server/src/services/HorseSessionRotator.ts', 'HorseSessionRotator'],
      ['server/src/services/TournamentBrainContext.ts', 'TournamentBrainContext'],
      ['server/src/observability/StatsHealthMonitor.ts', 'StatsHealthMonitor'],
      ['server/src/services/HorseDailyAudit.ts', 'HorseDailyAudit'],
      ['server/src/services/HorseDataLedgerSync.ts', 'HorseDataLedgerSync'],
      ['server/src/services/BrainTelemetryFlush.ts', 'BrainTelemetryFlush'],
    ] as const) {
      expect(read(file), file).toContain(`runInBackgroundDbLane('${source}'`);
    }
  });

  it('4. exposes live event-loop delay on /health (eventLoopDelay + eventLoop) and always-on recent window gauges on /metrics', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('const eventLoopDelay = snapshotEventLoopDelay();');
    expect(gs).toContain('eventLoop: eventLoopDelay,');
    expect(gs).toContain('eventLoopDelayRecentP95.set(');
    expect(gs).toContain('eventLoopDelayRecentP99.set(');
    expect(gs).toContain('eventLoopDelayRecentMax.set(');
    expect(gs).toContain('eventLoopLag.observe(');

    const inst = read('server/src/observability/engineInstruments.ts');
    expect(inst).toContain("'poker_event_loop_delay_recent_p95_ms'");
    expect(inst).toContain("'poker_event_loop_delay_recent_p99_ms'");
    expect(inst).toContain("'poker_event_loop_delay_recent_max_ms'");
    expect(inst).toContain('eventLoopDelayRecentP95.set(0);');
    expect(inst).toContain('eventLoopDelayRecentP99.set(0);');
    expect(inst).toContain('eventLoopDelayRecentMax.set(0);');
  });

  it('5. migrates legacy horseJournal shards to auto_vacuum=INCREMENTAL strictly one shard at a time and attributes writer worker isolate memory', () => {
    const store = read('server/src/services/horseDecisionJournal/store.ts');
    expect(store).toContain('PRAGMA mmap_size=0;');
    expect(store).toContain('PRAGMA shrink_memory;');
    expect(store).toContain('autoVacuumMode:');
    expect(store).toContain('migrateLegacyAutoVacuumIfNeeded(');
    expect(store).toContain('PRAGMA auto_vacuum=INCREMENTAL; VACUUM; PRAGMA shrink_memory;');

    const jWorker = read('server/src/services/horseDecisionJournal/worker.ts');
    expect(jWorker).toContain('sampleIsolateMemory(shardIndex)');
    expect(jWorker).toContain("message.type === 'MIGRATE_AUTO_VACUUM'");
    expect(jWorker).toContain("type: 'VACUUM_DONE'");

    const journal = read('server/src/services/HorseDecisionJournal.ts');
    expect(journal).toContain('export const HORSE_JOURNAL_VACUUM_WATCHDOG_MS = 180_000;');
    expect(journal).toContain("'vacuuming'");
    expect(journal).toContain('requestAutoVacuumMigration(');
    expect(journal).toContain('export async function orchestrateSequentialJournalAutoVacuum');
    expect(journal).toContain('export function horseDecisionJournalWorkerMemories(');

    const lane = read('server/src/engine/horseDecision/lane.ts');
    expect(lane).toContain('orchestrateSequentialJournalAutoVacuum(this.clients');

    const procMem = read('server/src/observability/processMemory.ts');
    expect(procMem).toContain('journalWorkerPoolEstimatedMb');
    expect(procMem).toContain('journalWorkerPoolSampledWorkers');

    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('horseDecisionJournalWorkerMemories()');
  });

  it('6. pins the deterministic MultiTournamentStormSoak regression suite, cross-event bulkhead anti-starvation, and shared rebuy sweep wait budget', () => {
    const soak = read('server/src/tournament/MultiTournamentStormSoak.test.ts');
    expect(soak).toContain('vi.useFakeTimers({ now:');
    expect(soak).toContain('ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT');
    expect(soak).toContain('ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT');
    expect(soak).toContain('parkedByPriority.high');
    expect(soak).toContain('tryTournamentRebuys');

    const bulkhead = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    expect(bulkhead).toContain('globalConsecutiveMidhandServed');
    expect(bulkhead).toContain('fairInFlight');

    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain('sweepWaitStartedAtMs');
  });
});
