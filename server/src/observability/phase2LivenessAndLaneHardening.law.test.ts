/**
 * LAW: Phase 2 table-liveness, F06 lane priority/rollback, PostgREST ECONNRESET resilience,
 * §9.1 synchronous boundary, HorseDecisionJournal 72h inode envelope, and Spin reveal startup
 * hardening (2026-12-29).
 *
 * Permanently guards all eight root-cause & sibling fixes uncovered on live `ca-engine`:
 *   1a. `reconcileTableSeatCount` minimal counter-only patch + `F06_RETRY_CANONICAL_LANE` retry/deference.
 *   1b. `F06Lane` `SQLSTATE`/`SQLERRM` normalization (`55000` preserved; `55P03`/`40001` retried on non-continuation ops).
 *   2.  `SUPABASE_KEEP_ALIVE_TIMEOUT_MS = 45_000` / `55_000` (< Cloudflare 60s idle RST) + 1-shot `ECONNRESET` retry on safe reads only.
 *   3.  `readOperatorFloor` transient retry + preserved `operator_floor_state_unknown.cause` + excluded `operator_floor_hold`/`hourly_cash_close`.
 *   4.  `F06Lane` 7/10 mid-hand cap reserving 3 fast-path sockets for `deal_retain_start` + pre-encoded `seq-0`.
 *   5.  `LIGHTNING_LANE_WAITERS_MAX = 24` waiter queue + `HorseDecisionRecords` off-peak `maxInFlight <= 4` batching.
 *   6.  `§9.1` synchronous `actionProcessingMs` separation from async F06 `awaitActionPersistence` + mid-persist broadcast guard.
 *   7 & 8. `HorseDecisionJournal` 72h per-shard unheld segment envelope + 64-page freelist vacuum hysteresis + Spin pre-reveal overlap.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconcileTableSeatCount } from '../services/supabase/tables.js';
import {
  SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
  SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
  supabase,
} from '../services/supabase/client.js';
import * as errorReporter from '../services/errorReporter.js';
import * as laneMod from '../services/lightningLaneSession.js';
import {
  F06_LANE_POOL_MAX,
  F06_LANE_SQL,
  LIGHTNING_LANE_POOL_MAX,
  LIGHTNING_LANE_SQL,
  createF06LaneSession,
  createLightningLaneSession,
  type LightningLaneClient,
} from '../services/lightningLaneSession.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { ServerTableEngineBase } from '../engine/ServerTableEngineBase.js';
import { ServerTableEngineDealing } from '../engine/ServerTableEngineDealing.js';
import { handleAction } from '../handlers/action.js';
import * as authMod from '../http/auth.js';
import {
  HORSE_JOURNAL_BATCH_COALESCE_MS,
  HORSE_JOURNAL_MIN_RETENTION_HOURS,
  HORSE_JOURNAL_WRITER_ADDITIONAL_TARGET_SEGMENTS,
  HORSE_JOURNAL_WRITER_TARGET_SEGMENTS,
  runtimeHorseJournalBatchCoalesceMs,
  runtimeHorseJournalWriterArchiveOptions,
} from '../services/horseDecisionJournal/config.js';
import {
  horseDecisionRecordsFlushProfile,
  resetHorseDecisionRecordsWriterForTest,
  writeHorseDecisionRecords,
} from '../services/HorseDecisionRecords.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 8, 25, 0) });
  vi.spyOn(Math, 'random').mockReturnValue(0.25);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHorseDecisionRecordsWriterForTest();
});

describe('LAW: Phase 2 table-liveness, F06 lane, ECONNRESET, §9.1, journal, and Spin startup hardening (2026-12-29)', () => {
  it('1a. reconcileTableSeatCount sends counter-only patch when status is unchanged and retries/defers F06_RETRY_CANONICAL_LANE without false table_unlock_update_failed alerts', async () => {
    const reportSpy = vi.spyOn(errorReporter, 'reportError').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const patches: Array<Record<string, unknown>> = [];
    let updateCalls = 0;
    let mode: 'count_only' | 'retry_then_succeed' | 'exhaust_lane_lock' = 'count_only';

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      expect(table).toBe('tables');
      return {
        select: () => ({
          eq: () => ({
            is: () => ({
              maybeSingle: async () => ({
                data:
                  mode === 'count_only'
                    ? {
                        current_players: 4,
                        status: 'running',
                        seats: [{ user_id: 'u1' }, { user_id: 'u2' }, { user_id: 'u3' }],
                      }
                    : {
                        current_players: 2,
                        status: 'running',
                        seats: [{ user_id: 'u1' }],
                      },
                error: null,
              }),
            }),
          }),
        }),
        update: (patch: Record<string, unknown>) => {
          patches.push(patch);
          return {
            eq: () => ({
              neq: () => ({
                or: async () => {
                  updateCalls++;
                  if (mode === 'retry_then_succeed' && updateCalls < 3) {
                    return {
                      error: { code: '55P03', message: 'F06_RETRY_CANONICAL_LANE' },
                    };
                  }
                  if (mode === 'exhaust_lane_lock' && 'status' in patch) {
                    return {
                      error: { code: '55P03', message: 'F06_RETRY_CANONICAL_LANE' },
                    };
                  }
                  return { error: null };
                },
              }),
            }),
          };
        },
      } as any;
    }) as any);

    // Case 1: status already 'running', only current_players changed (4 -> 3) => counter-only patch!
    expect(await reconcileTableSeatCount('tbl-1')).toBe(3);
    expect(patches).toEqual([{ current_players: 3 }]);
    expect(reportSpy).not.toHaveBeenCalled();

    // Case 2: status changes ('running' -> 'waiting') and hits F06_RETRY_CANONICAL_LANE twice before succeeding
    patches.length = 0;
    updateCalls = 0;
    mode = 'retry_then_succeed';
    const case2 = reconcileTableSeatCount('tbl-2');
    await vi.runAllTimersAsync();
    expect(await case2).toBe(1);
    expect(updateCalls).toBe(3);
    expect(reportSpy).not.toHaveBeenCalled();

    // Case 3: multi-second tournament break holds lock across retries => falls back to counter-only patch with warn, 0 reportError!
    patches.length = 0;
    updateCalls = 0;
    mode = 'exhaust_lane_lock';
    const case3 = reconcileTableSeatCount('tbl-3');
    await vi.runAllTimersAsync();
    expect(await case3).toBe(1);
    expect(patches.at(-1)).toEqual({ current_players: 1 });
    expect(warnSpy).toHaveBeenCalled();
    expect(reportSpy).not.toHaveBeenCalled();
  });

  it('1b. F06Lane normalizes SQLSTATE/SQLERRM on confirmed ROLLBACK (preserving 55000 refusals and retrying non-continuation F06_RETRY_CANONICAL_LANE)', async () => {
    const normalizeF06LaneResult = (laneMod as Record<string, any>).normalizeF06LaneResult;
    const f06LaneCallNormalizedWithRetry = (laneMod as Record<string, any>)
      .f06LaneCallNormalizedWithRetry;
    expect(typeof normalizeF06LaneResult).toBe('function');
    expect(typeof f06LaneCallNormalizedWithRetry).toBe('function');

    const det55000 = normalizeF06LaneResult({
      data: null,
      error: {
        code: 'F06_LANE_ROLLED_BACK',
        message: 'f06_lane_rolled_back',
        sqlState: '55000',
        sqlMessage: 'f06_hand_already_committed',
        details: null,
        hint: null,
      },
    });
    expect(det55000.error).toMatchObject({
      code: '55000',
      message: 'f06_hand_already_committed',
      laneCode: 'F06_LANE_ROLLED_BACK',
      sqlState: '55000',
    });

    // Continuation op does NOT retry 55000 inside f06LaneCallNormalizedWithRetry
    let contCalls = 0;
    const contRes = await f06LaneCallNormalizedWithRetry(
      'fn_f06_begin_and_retain_hand',
      {},
      async () => {
        contCalls++;
        return {
          data: null,
          error: {
            code: 'F06_LANE_ROLLED_BACK',
            message: 'f06_lane_rolled_back',
            sqlState: '55000',
            sqlMessage: 'f06_hand_already_committed',
          },
        };
      }
    );
    expect(contCalls).toBe(1);
    expect(contRes?.error?.code).toBe('55000');

    // Non-continuation op DOES retry confirmed-rolled-back 55P03 F06_RETRY_CANONICAL_LANE
    let allocCalls = 0;
    const allocPromise = f06LaneCallNormalizedWithRetry(
      'fn_f06_allocate_hand_numbers_batch',
      {},
      async () => {
        allocCalls++;
        if (allocCalls < 3) {
          return {
            data: null,
            error: {
              code: 'F06_LANE_ROLLED_BACK',
              message: 'f06_lane_rolled_back',
              sqlState: '55P03',
              sqlMessage: 'F06_RETRY_CANONICAL_LANE',
            },
          };
        }
        return { data: { hand_numbers: [101, 102] }, error: null };
      }
    );
    await vi.runAllTimersAsync();
    const allocRes = await allocPromise;
    expect(allocCalls).toBe(3);
    expect(allocRes).toEqual({ data: { hand_numbers: [101, 102] }, error: null });
  });

  it('2. Keeps PostgREST keep-alive below Cloudflare 60s idle RST (45s/55s) and retries 1-shot ECONNRESET only on idempotent reads/RPCs', async () => {
    expect(SUPABASE_KEEP_ALIVE_TIMEOUT_MS).toBe(45_000);
    expect(SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS).toBe(55_000);
    expect(SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS).toBeLessThan(60_000);

    const callsByPath = new Map<string, number>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url).pathname;
      const n = (callsByPath.get(pathname) ?? 0) + 1;
      callsByPath.set(pathname, n);
      if (n === 1) {
        const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        throw Object.assign(new TypeError('fetch failed'), { cause });
      }
      const payload =
        pathname === '/rest/v1/tables'
          ? [{ dealing_halted_at: null }]
          : { hold: null, close: null };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      // Safe read-only RPC retries once on stale-socket ECONNRESET and succeeds
      const floor = await supabase.rpc('fn_ca_operator_floor_state', { p_table_id: 'tbl-1' });
      expect(floor.error).toBeNull();
      expect(floor.data).toEqual({ hold: null, close: null });
      expect(callsByPath.get('/rest/v1/rpc/fn_ca_operator_floor_state')).toBe(2);

      // Safe GET retries once on stale-socket ECONNRESET and succeeds
      const getRes = await supabase.from('tables').select('dealing_halted_at').eq('id', 'tbl-1');
      expect(getRes.error).toBeNull();
      expect(callsByPath.get('/rest/v1/tables')).toBe(2);

      // Unlisted mutating RPC NEVER retries on ECONNRESET (called strictly once!)
      const mutRes = await supabase.rpc('fn_unlisted_non_idempotent_mutation', { p_amount: 100 });
      expect(mutRes.error).toBeTruthy();
      expect(callsByPath.get('/rest/v1/rpc/fn_unlisted_non_idempotent_mutation')).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('3. readOperatorFloor retries transient DB blips once, preserves operator_floor_state_unknown.cause as transient, and excludes intentional floor/hourly holds from CashNextHandStart breaches', async () => {
    const engine = new ServerTableEngine('11111111-2222-4333-8444-555555555555', {
      scope: 'cash',
      verified: true,
      generation: '99999999-8888-4777-8666-555555555555',
      proofDeadlineMonotonicMs: performance.now() + 60_000,
    }) as any;

    try {
      let rpcAttempts = 0;
      vi.spyOn(supabase, 'rpc').mockImplementation((async () => {
        rpcAttempts++;
        if (rpcAttempts === 1) {
          return { data: null, error: { message: 'TypeError: fetch failed (ECONNRESET)' } };
        }
        return { data: { hold: null, close: null }, error: null };
      }) as any);

      await engine.refreshOperatorFloor();
      expect(rpcAttempts).toBe(2);
      expect(engine.operatorFloorPaused).toBe(false);

      // When both attempts fail transiently, thrown 'operator_floor_state_unknown' preserves .cause and classifies as transient!
      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: null,
        error: { code: '55P03', message: 'canceling statement due to lock timeout' },
      } as any);

      let caught: unknown;
      try {
        await engine.refreshOperatorFloor();
      } catch (err) {
        caught = err;
      }
      expect((caught as Error)?.message).toBe('operator_floor_state_unknown');
      expect((ServerTableEngineBase as any).isTransientDbError(caught)).toBe(true);

      const idlePhases = (ServerTableEngineDealing as any).IDLE_LOOP_PHASES as Set<string>;
      expect(idlePhases.has('operator_floor_hold')).toBe(true);
      expect(idlePhases.has('hourly_cash_close')).toBe(true);
      expect(idlePhases.has('operator_floor_boundary')).toBe(false);
      expect(idlePhases.has('deal_error_backoff')).toBe(false);
    } finally {
      await engine.stop().catch(() => {});
    }
  });

  it('4. F06Lane caps mid-hand continuation saves at 7/10 sockets so deal_retain_start (begin_and_retain_hand) commits immediately on reserved fast-path sockets, and holdFusedSeq0InMemory pre-encodes seq-0', async () => {
    expect(F06_LANE_POOL_MAX).toBe(10);
    expect((laneMod as Record<string, any>).F06_LANE_MIDHAND_MAX_ACTIVE).toBe(7);

    const midhandGates: Array<() => void> = [];
    const free: LightningLaneClient[] = [];
    const waiters: Array<(c: LightningLaneClient) => void> = [];
    let created = 0;
    const makeClient = (): LightningLaneClient => {
      const c: LightningLaneClient = {
        release: () => {
          const next = waiters.shift();
          if (next) next(c);
          else free.push(c);
        },
        query: async (sql, values) => {
          if (sql.includes('to_regprocedure')) return { rows: [{ ok: true }] };
          if (sql === F06_LANE_SQL) {
            if (values?.[0] === 'retain_hand_continuation') {
              await new Promise<void>((r) => midhandGates.push(r));
            }
            return { rows: [{ result: { ok: true } }] };
          }
          return { rows: [], command: sql === 'COMMIT' ? 'COMMIT' : 'SET' };
        },
      };
      return c;
    };

    const session = createF06LaneSession({
      readUrl: async () => 'postgres://engine_lightning_lane:secret@db.example.test:5432/postgres',
      openPool: () => ({
        on: () => undefined,
        end: async () => undefined,
        connect: async () => {
          if (free.length > 0) return free.pop()!;
          if (created < F06_LANE_POOL_MAX) {
            created++;
            return makeClient();
          }
          return new Promise<LightningLaneClient>((resolve) => waiters.push(resolve));
        },
      }),
    });
    await session.start();

    // Launch 9 concurrent mid-hand saves (7 take sockets, 2 park in midhandWaiters leaving 3 sockets free!)
    const midhands = Array.from({ length: 9 }, (_, i) =>
      (session.call as any)(
        'fn_f06_retain_hand_continuation',
        { seq: i + 2 },
        { priority: 'midhand' }
      )
    );
    await flushMicrotasks();
    expect(midhandGates.length).toBe(7);

    // Three concurrent 'high'-priority deal_retain_start calls complete IMMEDIATELY while all 9 mid-hand calls are still pending!
    const highDeals = await Promise.all([
      (session.call as any)('fn_f06_begin_and_retain_hand', { hand: 1 }, { priority: 'high' }),
      (session.call as any)('fn_f06_begin_and_retain_hand', { hand: 2 }, { priority: 'high' }),
      (session.call as any)('fn_f06_begin_and_retain_hand', { hand: 3 }, { priority: 'high' }),
    ]);
    for (const d of highDeals) expect(d).toEqual({ data: { ok: true }, error: null });

    // Drain all 9 mid-hand saves cleanly
    while (midhandGates.length > 0) {
      while (midhandGates.length > 0) midhandGates.shift()!();
      await flushMicrotasks();
    }
    for (const m of await Promise.all(midhands))
      expect(m).toEqual({ data: { ok: true }, error: null });
    await session.stop();

    // Verify holdFusedSeq0InMemory pre-encodes seq-0 before rest sleep
    const baseSrc = readRepo('server/src/engine/ServerTableEngineBase.ts');
    expect(baseSrc).toContain(
      'const encoded = encodePrivateHandContinuation({ version: 1, original, seats, batch });'
    );
  });

  it('5. LightningLane queues burst waiters (LIGHTNING_LANE_WAITERS_MAX=24) and HorseDecisionRecords caps off-peak live inFlight at profile.maxInFlight (4, never 32)', async () => {
    expect((laneMod as Record<string, any>).LIGHTNING_LANE_WAITERS_MAX).toBe(24);

    const gates: Array<() => void> = [];
    const free: LightningLaneClient[] = [];
    const q: Array<(c: LightningLaneClient) => void> = [];
    let created = 0;
    const makeClient = (): LightningLaneClient => {
      const c: LightningLaneClient = {
        release: () => {
          const next = q.shift();
          if (next) next(c);
          else free.push(c);
        },
        query: async (sql) => {
          if (sql.includes('has_function_privilege')) return { rows: [{ ok: true }] };
          if (sql === LIGHTNING_LANE_SQL) {
            await new Promise<void>((r) => gates.push(r));
            return { rows: [{ result: { ok: true } }] };
          }
          return { rows: [], command: sql === 'COMMIT' ? 'COMMIT' : 'SET' };
        },
      };
      return c;
    };
    const lSession = createLightningLaneSession({
      readUrl: async () => 'postgres://engine_lightning_lane:secret@db.example.test:5432/postgres',
      openPool: () => ({
        on: () => undefined,
        end: async () => undefined,
        connect: async () => {
          if (free.length > 0) return free.pop()!;
          if (created < LIGHTNING_LANE_POOL_MAX) {
            created++;
            return makeClient();
          }
          return new Promise<LightningLaneClient>((resolve) => q.push(resolve));
        },
      }),
    });
    await lSession.start();
    const six = Array.from({ length: LIGHTNING_LANE_POOL_MAX }, () =>
      lSession.call('fn_lightning_settle_hand', {})
    );
    await flushMicrotasks();
    const seventh = lSession.call('fn_lightning_settle_hand', {});
    await flushMicrotasks();
    while (gates.length > 0) gates.shift()!();
    await flushMicrotasks();
    while (gates.length > 0) gates.shift()!();
    const results = await Promise.all([...six, seventh]);
    for (const r of results) expect(r?.error).toBeNull();
    expect((lSession as any).snapshot?.().waited).toBe(1);
    await lSession.stop();

    // HorseDecisionRecords off-peak pacing: 12 single-row writes coalesce & never exceed maxInFlight=4!
    // 2026-12-29 08:25Z = 02:25 CST (:25 is strictly off-peak)
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 29, 8, 25, 0) });
    resetHorseDecisionRecordsWriterForTest(undefined, { primeTimePacing: true });
    const offPeak = horseDecisionRecordsFlushProfile(Date.now(), 0);
    expect(offPeak.window).toBe('off_peak');
    expect(offPeak.maxInFlight).toBe(4);

    let activeSends = 0;
    let peakSends = 0;
    const sendGates: Array<() => void> = [];
    vi.spyOn(supabase, 'from').mockImplementation((() => ({
      upsert: () => ({
        abortSignal: async () => {
          activeSends++;
          peakSends = Math.max(peakSends, activeSends);
          await new Promise<void>((r) => sendGates.push(r));
          activeSends--;
          return { error: null };
        },
      }),
    })) as any);

    const meta = {
      playedAt: '2026-12-29T08:25:00.000Z',
      hasHuman: false,
      tournament: false,
      gameVariant: 'plo4',
      bigBlind: 2,
    };
    const records = [{ userId: 'h1', entry: { o: 4, s: 1, a: 'call', r: 'reference' } }] as any;
    const roster = [{ userId: 'h1', isHorse: true }];
    for (let i = 0; i < 12; i++) {
      void writeHorseDecisionRecords(
        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        meta,
        records,
        roster
      );
    }
    await vi.advanceTimersByTimeAsync(250);
    expect(peakSends).toBeGreaterThan(0);
    expect(peakSends).toBeLessThanOrEqual(4);
    while (sendGates.length > 0) {
      while (sendGates.length > 0) sendGates.shift()!();
      await vi.advanceTimersByTimeAsync(100);
    }
  });

  it('6. Separates synchronous §9.1 actionProcessingMs from async F06 awaitActionPersistence and shields lastActionAcceptedAtMs from mid-persist side-channel broadcasts', async () => {
    vi.spyOn(authMod, 'authenticateRequest').mockResolvedValue({ userId: 'u-human-1' } as any);

    let releasePersistence!: () => void;
    let recordedProcessingMs = -1;
    const fakeEngine = {
      getLastActionTimingSeq: (() => {
        let s = 40;
        return () => ++s;
      })(),
      handlePlayerAction: () => ({ success: true }),
      awaitActionPersistence: async () => {
        await new Promise<void>((r) => {
          releasePersistence = r;
        });
      },
      recordActionPerformance: (_u: string, _a: string, ms: number) => {
        recordedProcessingMs = ms;
      },
    };
    const fakeGameServer = {
      getTableEngine: () => fakeEngine,
    } as any;

    const sock = new Socket();
    const req = new IncomingMessage(sock);
    req.method = 'POST';
    req.url = '/action';
    req.headers = { 'content-type': 'application/json', authorization: 'Bearer test' };
    const res = new ServerResponse(req);
    const bodyPromise = handleAction(req, res, { gameServer: fakeGameServer });
    req.push(
      JSON.stringify({
        tableId: '11111111-2222-4333-8444-555555555555',
        action: 'call',
      })
    );
    req.push(null);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(140);
    releasePersistence();
    await bodyPromise;

    expect(recordedProcessingMs).toBeGreaterThanOrEqual(0);
    expect(recordedProcessingMs).toBeLessThan(50);

    // Mid-persist side-channel broadcast must NOT consume lastActionAcceptedAtMs while handContinuation.isUnretained() is true!
    const protoEngine = Object.create(ServerTableEngine.prototype) as any;
    const attachedBroadcastMs: number[] = [];
    protoEngine.tableId = '22222222-3333-4444-8555-666666666666';
    protoEngine.tableInfo = { id: protoEngine.tableId };
    protoEngine.syncSeatAliases = () => {};
    protoEngine.handController = {};
    protoEngine.handContinuation = { isUnretained: () => true };
    protoEngine.lastActionAcceptedAtMs = Date.now() - 215;
    protoEngine.lastContinuationPersistCompletedAtMs = protoEngine.lastActionAcceptedAtMs - 500;
    protoEngine.actionPerformanceInFlight = false;
    protoEngine.attachActionBroadcastLatency = (ms: number) => attachedBroadcastMs.push(ms);
    protoEngine.publishedHandState = () => null;
    protoEngine.humansSeated = () => 1;
    protoEngine.tableFormat = () => 'tournament';

    await protoEngine.broadcastCurrentState();
    expect(attachedBroadcastMs).toEqual([]);
    expect(protoEngine.lastActionAcceptedAtMs).toBeGreaterThan(0);

    // Once persist completes, the real post-persist broadcast measures sub-10ms WS latency and clears lastActionAcceptedAtMs!
    protoEngine.handContinuation = { isUnretained: () => false };
    protoEngine.lastContinuationPersistCompletedAtMs = Date.now() - 1;
    await protoEngine.broadcastCurrentState();
    expect(attachedBroadcastMs).toHaveLength(1);
    expect(attachedBroadcastMs[0]!).toBeLessThan(50);
    expect(protoEngine.lastActionAcceptedAtMs).toBe(0);
  });

  it('7 & 8. Guarantees >=2.5x 72h unheld segment headroom on every HorseDecisionJournal shard (including Shard 0 held segments), 64-page freelist vacuum hysteresis, and parallel high-priority Spin pre-reveal startup', () => {
    expect(HORSE_JOURNAL_BATCH_COALESCE_MS).toBe(1_000);
    expect(HORSE_JOURNAL_WRITER_TARGET_SEGMENTS).toBe(900_000);
    expect(HORSE_JOURNAL_WRITER_ADDITIONAL_TARGET_SEGMENTS).toBe(700_000);

    const maxSubBurstSegmentsIn72h =
      (HORSE_JOURNAL_MIN_RETENTION_HOURS * 3_600_000) / runtimeHorseJournalBatchCoalesceMs({});
    const SHARD_0_PHASE_6_HELD_SEGMENTS = 237_613;

    for (let shardIdx = 0; shardIdx < 8; shardIdx++) {
      const opts = runtimeHorseJournalWriterArchiveOptions('/journal', {}, { index: shardIdx });
      const unheldTarget =
        (opts.targetMaxSegments ?? 0) - (shardIdx === 0 ? SHARD_0_PHASE_6_HELD_SEGMENTS : 0);
      expect(unheldTarget).toBeGreaterThanOrEqual(Math.ceil(maxSubBurstSegmentsIn72h * 2.5));
      expect(unheldTarget).toBeGreaterThan(500_000);
    }

    const storeSrc = readRepo('server/src/services/horseDecisionJournal/store.ts');
    expect(storeSrc).toContain('if (freePages >= 64) {');

    const tmBaseSrc = readRepo('server/src/tournament/TournamentManagerBase.ts');
    expect(tmBaseSrc).toContain('TOURNAMENT_CLUB_UNIT_CACHE_TTL_MS = 300_000');
    expect(tmBaseSrc).toContain('const preloadedSpinRosterPromise = spinPaidGateWillRun');
    expect(
      tmBaseSrc.indexOf('const preloadedSpinRosterPromise = spinPaidGateWillRun')
    ).toBeLessThan(
      tmBaseSrc.indexOf('await this.readTournamentClub(tournament.club_id, lifecycle);')
    );
  });
});
