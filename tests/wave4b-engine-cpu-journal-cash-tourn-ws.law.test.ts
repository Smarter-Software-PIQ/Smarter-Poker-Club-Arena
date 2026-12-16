/**
 * LAW: Wave 4B Engine CPU, SQLite HorseJournal, Native Memory, Cash, Tournament &
 * WebSocket Capacity + Truthful Observability Hardening.
 *
 * Pins every permanent root-cause contract implemented across the 6 Wave 4B
 * engine workstreams so none can silently regress:
 *   1. Worker-wide PerformanceObserver GC window (zero per-decision v8.GCProfiler on fast path)
 *   2. SQLite horseJournal shard /health summation, cached queue byte ACK, single-pass record
 *      creation, auto_vacuum=INCREMENTAL, 16 MiB cache, and zero redundant write-path gunzips
 *   3. Dockerfile MALLOC_ARENA_MAX=4 + worker externalBytes + equityWorkerPool memory attribution
 *   4. Cash 60s cluster-TTL top-up cache, batched busted-horse wallet reads, redundant pre-deal
 *      leave/halt sweep skip, seat_move_defer_backoff attribution, distinct-destination seat move
 *      parallelism, chunked HorseLifecycleManager scans / 30m stale-seat cadence / SNG log dedup,
 *      and HorseDiamondSpinsDriver refusal-aware throw backoff
 *   5. Tournament staggered multi-table resume, causal H4H one-hand release without 500ms timer race,
 *      stale move.toSeat elimination + 2 fresh door chair retries, F06 save_hand_state_snapshot skip,
 *      and shared tournament blind cache / in-flight coalescing
 *   6. WebSocket O(1) UserSocketMap & TableStateHub subscriberRooms, proportional reauth cap,
 *      TOKEN_CACHE_MAX=20_000, HUB_MAX_RETAINED_TABLES=2_048, bounded perMessageDeflate,
 *      slow/error-only mux subscription console.info, server_time_ms-ignored wireStateEquals,
 *      pooled fleet p95Broadcast, F06 persist vs WS broadcast separation, truthful cache hit ratio,
 *      bounded poker_db_rpc_duration_ms + poker_rpc_total, and NextHandGap MAX_SAMPLES=10_000
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 4B engine capacity, journal, memory, cash, tournament, WS & observability laws', () => {
  it('1. replaces per-decision v8.GCProfiler on normal fast decisions with a long-lived PerformanceObserver', () => {
    const wr = read('server/src/engine/horseDecision/workerRuntime.ts');
    expect(wr).toContain("entryTypes: ['gc']");
    expect(wr).toContain('export function ensureWorkerGcObserver()');
    expect(wr).toContain('export function observeLightweightDecideGcWindow(');
    expect(wr).toContain('this.deps.gcProfile === liveGcProfile');
  });

  it('2. sums horseJournal /health shard budgets, caches publisher queue bytes, skips redundant canonicalization/re-gunzip, and enables SQLite incremental auto_vacuum + 16 MiB cache', () => {
    const journal = read('server/src/services/HorseDecisionJournal.ts');
    expect(journal).toContain('totalMaxCatalogBytes');
    expect(journal).toContain('totalAppliedMaxCatalogBytes');
    expect(journal).toContain('maxCatalogBytes: totalMaxCatalogBytes');
    expect(journal).toContain('appliedMaxCatalogBytes: totalAppliedMaxCatalogBytes');
    expect(journal).toContain('this.queue.push({ record, bytes });');
    expect(journal).toContain('this.queuedBytes = Math.max(0, this.queuedBytes - head.bytes);');

    const record = read('server/src/services/horseDecisionJournal/record.ts');
    expect(record).toContain('function validateHorseJournalRecordEnvelope(');
    expect(record).toContain('validateHorseJournalRecordEnvelope(record);');

    const store = read('server/src/services/horseDecisionJournal/store.ts');
    expect(store).toContain('PRAGMA cache_size=-16384;');
    expect(store).toContain('PRAGMA auto_vacuum=INCREMENTAL;');
    expect(store).toContain('PRAGMA incremental_vacuum(64);');
    expect(store).toContain('committedSegments');
  });

  it('3. pins MALLOC_ARENA_MAX=4 in server/Dockerfile and attributes worker externalBytes + equity worker pool in memory health', () => {
    const dockerfile = read('server/Dockerfile');
    expect(dockerfile).toContain('ENV MALLOC_ARENA_MAX=4');

    const isolate = read('server/src/observability/isolateMemory.ts');
    expect(isolate).toContain('externalBytes?: number');
    expect(isolate).toContain('heap.external_memory');

    const procMem = read('server/src/observability/processMemory.ts');
    expect(procMem).toContain('workerPoolExternalMb');
    expect(procMem).toContain('equityWorkerPoolEstimatedMb');
    expect(procMem).toContain('equityWorkerPoolSampledWorkers');

    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('equityWorkers.workerMemory');
  });

  it('4. enforces cash 60s cluster-TTL top-up fast path, batched busted-horse wallets, redundant leave/halt sweep skips, seat-move backoff phase & distinct-dest parallelism, chunked lifecycle sweeps, and spin refusal backoff', () => {
    const wallets = read('server/src/services/supabase/wallets.ts');
    expect(wallets).toContain('export const HORSE_TOP_UP_CLUSTER_TTL_MS = 60_000;');
    expect(wallets).toContain('export function invalidateHorseTopUpClusterCache(');

    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settlement).toContain('readSeatWalletBalances(this.tableId');
    expect(settlement).toContain('this.markPostHandLeaveSweepClean(');

    const base = read('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain('invalidateHorseTopUpClusterCache');
    expect(base).toContain('protected noteExternalLeaveSignal(');
    expect(base).toContain('protected canSkipRedundantPreDealLeaveSweep(');
    expect(base).toContain('lastRakeHaltRefreshAtMs');

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain("this.setLoopPhase('seat_move_defer_backoff')");
    expect(dealing).toContain('canSkipRedundantPreDealLeaveSweep()');

    const seatMoves = read('server/src/services/supabase/seatMoves.ts');
    expect(seatMoves).toContain('groupsByDestination');
    expect(seatMoves).toContain('Promise.allSettled(');

    const lifecycle = read('server/src/services/HorseLifecycleManager.ts');
    expect(lifecycle).toContain('STALE_SEATS_INTERVAL_MS = 30 * 60_000');
    expect(lifecycle).toContain('selectInChunks');
    expect(lifecycle).toContain('lastStaleSngSignature');
    expect(lifecycle).toContain('STALE_SNG_LOG_REPEAT_MS');

    const spins = read('server/src/services/HorseDiamondSpinsDriver.ts');
    expect(spins).toContain('backoffForRefusal(errMessage)');
  });

  it('5. enforces staggered multi-table tournament resumes, causal H4H one-hand release, no stale move.toSeat fallback + 2 door retries, F06 snapshot skip, and shared tournament blinds', () => {
    const tmBase = read('server/src/tournament/TournamentManagerBase.ts');
    expect(tmBase).toContain('RESUME_STAGGER_STEP_MS = 25');
    expect(tmBase).toContain('RESUME_STAGGER_MAX_MS = 1_200');
    expect(tmBase).toContain('resumeTableEnginesStaggered(');
    expect(tmBase).toContain('resumeDealingForOneHand(');
    expect(tmBase).not.toContain('this.handForHandRePauseTimer = this.setLifecycleTimeout(');

    const base = read('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain('protected armPauseOnNextHandStart: boolean = false;');
    expect(base).toContain('resumeDealingForOneHand(): void');

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain('if (this.armPauseOnNextHandStart)');
    expect(dealing).toContain('if (!this.handContinuation)');
    expect(dealing).toContain('tournamentBlindsFor(table.tournament_id)');

    const tm = read('server/src/tournament/TournamentManager.ts');
    expect(tm).toContain('for (let doorAttempt = 0; doorAttempt < 3; doorAttempt++)');
    expect(tm).toContain('if (!tables) return move.toSeat;');

    const bulkhead = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    expect(bulkhead).toContain('export const ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT =');
    expect(bulkhead).toContain('export const EVENT_DB_NON_HIGH_FRACTION = 0.75;');
    expect(bulkhead).toContain('private canAdmitNonHigh(state: EventState): boolean');

    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain('static readonly HORSE_REBUY_SWEEP_WAIT_MS = 1_000;');
    expect(elim).toContain('static readonly HORSE_REBUY_SWEEP_WAIT_PARKED_MS = 350;');
    expect(elim).toContain('private async awaitHorseRebuyPurchaseWithinSweepBudget(');

    const imgArchive = read('server/scripts/engine-image-archive.py');
    expect(imgArchive).toContain("'MALLOC_ARENA_MAX'");
    const opImage = read('scripts/ci/read-scoped-operator-image.py');
    expect(opImage).toContain("'MALLOC_ARENA_MAX'");

    const reg = read('server/src/tournament/tournamentLevelRegistry.ts');
    expect(reg).toContain('export function tournamentBlindsFor(');

    const tables = read('server/src/services/supabase/tables.ts');
    expect(tables).toContain('inFlightTournamentBlinds');
  });

  it('6. enforces WebSocket O(1) indexes, proportional reauth, raised caps, bounded perMessageDeflate, slow-only mux log, server_time_ms-ignored equality, pooled fleet p95Broadcast, F06 persist separation, cache hit ratio, DB RPC histogram, and NextHandGap MAX_SAMPLES=10_000', () => {
    const helpers = read('server/src/transport/wsHelpers.ts');
    expect(helpers).toContain('export class UserSocketMap');
    expect(helpers).toContain('export const WS_PER_MESSAGE_DEFLATE =');
    expect(helpers).toContain('export function scaledReauthMaxPerSweep(');

    const ews = read('server/src/transport/EngineWebSocketServer.ts');
    expect(ews).toContain('const TOKEN_CACHE_MAX = 20_000;');
    expect(ews).toContain('export const MUX_SLOW_SUBSCRIBE_LOG_MS = 500;');
    expect(ews).toContain('perMessageDeflate: WS_PER_MESSAGE_DEFLATE');
    expect(ews).toContain('scaledReauthMaxPerSweep(');
    expect(ews).toContain('new UserSocketMap()');
    expect(ews).toContain('EngineTelemetry.recordCacheHit()');
    expect(ews).toContain('EngineTelemetry.recordCacheMiss()');

    const cws = read('server/src/transport/ChannelWebSocketServer.ts');
    expect(cws).toContain('perMessageDeflate: WS_PER_MESSAGE_DEFLATE');
    expect(cws).toContain('scaledReauthMaxPerSweep(');
    expect(cws).toContain('new UserSocketMap()');

    const hub = read('server/src/transport/TableStateHub.ts');
    expect(hub).toContain('const HUB_MAX_RETAINED_TABLES = 2_048;');
    expect(hub).toContain('private subscriberRooms: Map<HubSubscriber, Set<string>> = new Map();');
    expect(hub).toContain('ignoreRootServerTime');
    expect(hub).toContain('EngineTelemetry.recordCacheHit()');

    const tel = read('server/src/engine/EngineTelemetry.ts');
    expect(tel).toContain('collectRecentBroadcastSamples(');
    expect(tel).not.toContain('p95Broadcast = Math.max(p95Broadcast, p.p95BroadcastMs)');
    expect(tel).toContain('static recordCacheHit()');
    expect(tel).toContain('static recordCacheMiss()');

    const eng = read('server/src/engine/ServerTableEngine.ts');
    expect(eng).toContain('continuationPersistedSinceAction');

    const inst = read('server/src/observability/engineInstruments.ts');
    expect(inst).toContain("'poker_db_rpc_duration_ms'");
    expect(inst).toContain("'poker_hand_continuation_persist_ms'");
    expect(inst).toContain('export function recordDbRpcAttempt(');

    const client = read('server/src/services/supabase/client.ts');
    expect(client).toContain('recordDbRpcAttempt(attemptInput, attemptDurationMs)');

    const gap = read('server/src/engine/NextHandGap.ts');
    expect(gap).toContain('const MAX_SAMPLES = 10_000;');
  });
});
