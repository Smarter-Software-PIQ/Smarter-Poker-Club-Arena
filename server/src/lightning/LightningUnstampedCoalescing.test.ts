/**
 * CLUSTER-LEVEL COALESCING OF `lightningUnstampedPoolSessions` + STAMPED-ID TRACKING (2026-12-13).
 *
 * Proves:
 *   1. Three parked anchor tables on the same Cluster sweeping concurrently or within the
 *      15-second coalesce window make AT MOST 1 `lightningUnstampedPoolSessions` DB read
 *      instead of 3, while still reporting every absent player accurately;
 *   2. Newly stamped `player_id`s returned by `fn_lightning_presence_report` (`disconnected` array)
 *      are recorded in `LightningRegistry`'s cluster-scoped stamped set and skip redundant DB
 *      lookups on subsequent sweeps;
 *   3. Reconnect (room socket `connect`, `fn_lightning_presence_report` `reconnected` array,
 *      `authorize`, or `engineInputDeviceLive`) clears the player from the stamped set and
 *      invalidates the cluster cache immediately;
 *   4. Transient DB read errors are NEVER cached — the next sweep retries cleanly;
 *   5. `GameServer.ts` wires `unstampedPoolSessions` on `setLightningAnchorAbsenceSink`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  frozen: vi.fn(() => false),
  directUnstamped: vi.fn(),
}));

vi.mock('../services/supabase/lightningAnchor.js', async (original) => ({
  ...(await original<typeof import('../services/supabase/lightningAnchor.js')>()),
  lightningUnstampedPoolSessions: (...args: unknown[]) => mocks.directUnstamped(...args),
}));
vi.mock('../maintenance/freezeState.js', async (original) => ({
  ...(await original<typeof import('../maintenance/freezeState.js')>()),
  isMaintenanceFrozen: () => mocks.frozen(),
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));

const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { ServerTableEngineDealing } = await import('../engine/ServerTableEngineDealing.js');
const { deadlineScheduler } = await import('../engine/DeadlineScheduler.js');
const {
  LightningRegistry,
  LIGHTNING_UNSTAMPED_COALESCE_TTL_MS,
  LIGHTNING_STAMPED_REMEMBER_TTL_MS,
} = await import('./LightningRegistry.js');
const { LightningPresenceReporter } = await import('./LightningPresenceReporter.js');
const { setLightningAnchorAbsenceSink } = await import('./LightningEngineInputDevice.js');

const CLUSTER = '705270cd-03c2-40d9-8749-038f741a295c';
const T1 = '70000000-0000-4000-8000-0000000000a1';
const T2 = '70000000-0000-4000-8000-0000000000a2';
const T3 = '70000000-0000-4000-8000-0000000000a3';
const P1 = 'eb0897c6-837b-438f-99ff-6ec6c1ad8301';
const P2 = 'eb0897c6-837b-438f-99ff-6ec6c1ad8302';
const P3 = 'eb0897c6-837b-438f-99ff-6ec6c1ad8303';
const S1 = 'b38abaca-0fb5-4b5a-8edb-25d327108101';
const S2 = 'b38abaca-0fb5-4b5a-8edb-25d327108102';
const S3 = 'b38abaca-0fb5-4b5a-8edb-25d327108103';
const OCC1 = '25df32fe-ada2-4b2c-bb1b-d622ceb2b801';
const OCC2 = '25df32fe-ada2-4b2c-bb1b-d622ceb2b802';
const OCC3 = '25df32fe-ada2-4b2c-bb1b-d622ceb2b803';
const HALT = '2026-12-13T07:00:00.000Z';
const CHECK = ServerTableEngineDealing.ENGINE_PRESENCE_CHECK_MS;
const FIXED_START = Date.UTC(2026, 11, 13, 7, 0, 0);

const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined };

let clock = FIXED_START;

beforeEach(() => {
  clock = FIXED_START;
  vi.useFakeTimers({ now: FIXED_START });
  vi.clearAllMocks();
  mocks.frozen.mockReturnValue(false);
});

afterEach(() => {
  for (const tid of [T1, T2, T3]) deadlineScheduler.cancelAll(tid);
  setLightningAnchorAbsenceSink(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function parkedAnchor(tableId: string, playerId: string, occId: string) {
  const e = new ServerTableEngine(tableId) as any;
  e.tableInfo = {
    id: tableId,
    club_id: 'club-1',
    big_blind: 0.5,
    cluster_id: CLUSTER,
    dealing_halted_reason: 'lightning',
  };
  e.dealingHaltedAt = HALT;
  e.dealingHaltObservedFor = HALT;
  e.dealingHaltLock = true;
  e.dealingHaltReason = 'lightning';
  e.clusterLightningEnabled = true;
  e.seatedPlayers = [
    {
      user_id: playerId,
      username: `p-${playerId.slice(-2)}`,
      stack: 50,
      seat_number: 1,
      occupancy_id: occId,
      is_horse: false,
      is_sitting_out: false,
      leave_pending: false,
    },
  ];
  e.isTournamentTable = () => false;
  e.lifecycleCanMutate = () => true;
  e.disconnectEngine.registerPlayer(tableId, playerId);
  e.disconnectEngine.markDisconnected(tableId, playerId);
  return e;
}

function wireFullSink(registry: InstanceType<typeof LightningRegistry>) {
  setLightningAnchorAbsenceSink({
    isConnectedAnywhere: (c, p) => registry.isPlayerConnectedAnywhere(c, p),
    reportAbsent: (c, p) => registry.engineAnchorPlayerAbsent(c, p),
    unstampedPoolSessions: (c, ids) => registry.unstampedPoolSessions(c, ids),
  });
}

describe('LightningRegistry unstamped pool session coalescing and stamped-ID tracking', () => {
  it('GameServer wires unstampedPoolSessions into setLightningAnchorAbsenceSink', () => {
    const gs = readFileSync(join(process.cwd(), 'src', 'GameServer.ts'), 'utf8');
    expect(gs).toContain(
      'unstampedPoolSessions: (clusterId, playerIds) =>\n          this.lightningRooms.unstampedPoolSessions(clusterId, playerIds)'
    );
  });

  it('3 parked anchor tables on the same Cluster coalesce concurrent and in-window sweeps to 1 DB read', async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: {
        ok: true,
        disconnected: (args.p_disconnected as string[]).map((pid, idx) => ({
          player_id: pid,
          pool_session_id: [S1, S2, S3][idx] ?? S1,
        })),
        reconnected: [],
      },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => clock,
      debounceMs: 60_000,
    });

    let releaseRead!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const readUnstamped = vi.fn(async (_clusterId: string) => {
      await gate;
      return new Map<string, string>([
        [P1, S1],
        [P2, S2],
        [P3, S3],
      ]);
    });

    const a1 = parkedAnchor(T1, P1, OCC1);
    const a2 = parkedAnchor(T2, P2, OCC2);
    const a3 = parkedAnchor(T3, P3, OCC3);
    const registry = new LightningRegistry({
      presenceReport: reporter,
      readUnstampedSessions: readUnstamped,
      anchorPresence: () => [
        a1.lightningPresenceReport(),
        a2.lightningPresenceReport(),
        a3.lightningPresenceReport(),
      ],
      now: () => clock,
    });
    wireFullSink(registry);

    // Fire all 3 anchor sweeps concurrently (in-flight dedupe).
    const p1 = a1.reportAbsentLightningPlayersWithoutSocket();
    const p2 = a2.reportAbsentLightningPlayersWithoutSocket();
    const p3 = a3.reportAbsentLightningPlayersWithoutSocket();
    releaseRead();
    await Promise.all([p1, p2, p3]);

    // Exactly ONE DB read for all 3 anchor tables; direct reader untouched.
    expect(readUnstamped).toHaveBeenCalledTimes(1);
    expect(readUnstamped).toHaveBeenCalledWith(CLUSTER);
    expect(mocks.directUnstamped).not.toHaveBeenCalled();

    // All 3 players were queued and flushed in a single fn_lightning_presence_report call.
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [P1, P2, P3],
      p_reconnected: [],
      p_now: new Date(clock).toISOString(),
    });

    // Advance past the 15s sweep/coalesce TTL: because fn_lightning_presence_report returned
    // P1, P2, P3 in `disconnected`, all 3 are in the stamped set -> ZERO DB reads!
    clock += CHECK;
    vi.setSystemTime(clock);
    await Promise.all([
      a1.reportAbsentLightningPlayersWithoutSocket(),
      a2.reportAbsentLightningPlayersWithoutSocket(),
      a3.reportAbsentLightningPlayersWithoutSocket(),
    ]);
    expect(readUnstamped).toHaveBeenCalledTimes(1);
    expect(reporter.pendingCount()).toBe(0);

    await reporter.stop();
  });

  it('sequential sweeps from separate anchors within the coalesce TTL reuse the warm cluster snapshot', async () => {
    const readUnstamped = vi.fn(
      async () =>
        new Map<string, string>([
          [P1, S1],
          [P2, S2],
          [P3, S3],
        ])
    );
    const registry = new LightningRegistry({
      readUnstampedSessions: readUnstamped,
      now: () => clock,
    }) as any;

    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    clock += 4_000;
    expect(await registry.unstampedPoolSessions(CLUSTER, [P2])).toEqual(new Map([[P2, S2]]));
    clock += 4_000;
    expect(await registry.unstampedPoolSessions(CLUSTER, [P3])).toEqual(new Map([[P3, S3]]));
    expect(readUnstamped).toHaveBeenCalledTimes(1);

    // At exactly TTL expiry, a fresh DB read runs.
    clock = FIXED_START + LIGHTNING_UNSTAMPED_COALESCE_TTL_MS;
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    expect(readUnstamped).toHaveBeenCalledTimes(2);
  });

  it('reconnect clears the stamped set and invalidates the cluster cache immediately', async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: {
        ok: true,
        disconnected: (args.p_disconnected as string[]).map((pid) => ({
          player_id: pid,
          pool_session_id: S1,
        })),
        reconnected: (args.p_reconnected as string[]).map((pid) => ({
          player_id: pid,
          pool_session_id: S1,
        })),
      },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => clock,
      debounceMs: 60_000,
    });
    const readUnstamped = vi.fn(async () => new Map<string, string>([[P1, S1]]));
    const registry = new LightningRegistry({
      presenceReport: reporter,
      readUnstampedSessions: readUnstamped,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: P1, clusterId: CLUSTER }),
      now: () => clock,
    });

    // Stamp P1 via reporter flush -> P1 enters stampedDisconnected -> 0 DB reads.
    reporter.disconnected(CLUSTER, P1);
    await reporter.flush(CLUSTER);
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map());
    expect(readUnstamped).toHaveBeenCalledTimes(0);

    // P1 reconnects on their room socket -> clears stamped set & invalidates cache.
    await registry.authorize(S1, P1);
    registry.connect(S1, P1);
    await reporter.flush(CLUSTER);

    // Now if P1 is checked again, DB is queried fresh.
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    expect(readUnstamped).toHaveBeenCalledTimes(1);

    // Also test RPC reconnected outcome alone (after room socket disconnects) clearing stamped set.
    registry.disconnect(S1, P1);
    await reporter.flush(CLUSTER);
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map());
    expect(readUnstamped).toHaveBeenCalledTimes(1);

    reporter.reconnected(CLUSTER, P1);
    await reporter.flush(CLUSTER);
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    expect(readUnstamped).toHaveBeenCalledTimes(2);

    await reporter.stop();
  });

  it('never caches RPC/DB read errors — subsequent sweep retries cleanly', async () => {
    const readUnstamped = vi
      .fn()
      .mockRejectedValueOnce(new Error('pool read timeout'))
      .mockResolvedValueOnce(new Map<string, string>([[P1, S1]]));
    const registry = new LightningRegistry({
      readUnstampedSessions: readUnstamped,
      now: () => clock,
    }) as any;

    await expect(registry.unstampedPoolSessions(CLUSTER, [P1])).rejects.toThrow(
      'pool read timeout'
    );
    // Same timestamp (within TTL): must NOT have cached the error.
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    expect(readUnstamped).toHaveBeenCalledTimes(2);
  });

  it('stamped-ID memory expires after LIGHTNING_STAMPED_REMEMBER_TTL_MS so a later re-entry without a room socket is never permanently skipped', async () => {
    const rpc = vi.fn(async () => ({
      data: {
        ok: true,
        disconnected: [{ player_id: P1, pool_session_id: S1 }],
        reconnected: [],
      },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => clock,
      debounceMs: 60_000,
    });
    const readUnstamped = vi.fn(async () => new Map<string, string>([[P1, S2]]));
    const registry = new LightningRegistry({
      presenceReport: reporter,
      readUnstampedSessions: readUnstamped,
      now: () => clock,
    });

    reporter.disconnected(CLUSTER, P1);
    await reporter.flush(CLUSTER);
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map());
    expect(readUnstamped).toHaveBeenCalledTimes(0);

    // Advance past LIGHTNING_STAMPED_REMEMBER_TTL_MS -> DB is queried again cleanly.
    clock += LIGHTNING_STAMPED_REMEMBER_TTL_MS;
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S2]]));
    expect(readUnstamped).toHaveBeenCalledTimes(1);

    await reporter.stop();
  });

  it('notePresenceReportOutcome skips adding a player to stampedDisconnected if they are already connected anywhere', async () => {
    const readUnstamped = vi.fn(async () => new Map<string, string>([[P1, S1]]));
    const registry = new LightningRegistry({
      readUnstampedSessions: readUnstamped,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: P1, clusterId: CLUSTER }),
      now: () => clock,
    });

    // P1 is currently connected on their Lightning room when a stale disconnected RPC outcome arrives.
    await registry.authorize(S1, P1);
    registry.connect(S1, P1);
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, P1)).toBe(true);

    registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [P1],
      reconnectedPlayerIds: [],
    });

    // P1 must NOT have been recorded in stampedDisconnected -> lookup still queries DB.
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1])).toEqual(new Map([[P1, S1]]));
    expect(readUnstamped).toHaveBeenCalledTimes(1);
  });

  it('cluster-wide lightningUnstampedPoolSessions orders by id and keyset-paginates past PostgREST 1,000-row cap', async () => {
    vi.resetModules();
    const cursors: Array<[string, string]> = [];
    const limits: number[] = [];
    const orders: Array<[string, unknown]> = [];
    const page0 = Array.from({ length: 1_000 }, (_, i) => ({
      id: `a0000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      player_id: `b0000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }));
    const page1 = [
      { id: S1, player_id: P1 },
      { id: S2, player_id: P2 },
    ];
    let callIdx = 0;
    const pages = [page0, page1];

    vi.doMock('../services/supabase/client.js', () => ({
      supabase: {
        from(table: string) {
          if (table === 'cash_games') {
            const chain: any = {
              select: () => chain,
              eq: () => chain,
              maybeSingle: async () => ({
                data: { cluster_mode: 'lightning', lightning_enabled: true },
                error: null,
              }),
            };
            return chain;
          }
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            is: () => chain,
            gt: (col: string, val: string) => {
              cursors.push([col, val]);
              return chain;
            },
            order: (col: string, opts?: unknown) => {
              orders.push([col, opts]);
              return chain;
            },
            limit: (n: number) => {
              limits.push(n);
              const rows = pages[callIdx++] ?? [];
              return Promise.resolve({ data: rows, error: null });
            },
          };
          return chain;
        },
      },
    }));

    const mod = await vi.importActual<typeof import('../services/supabase/lightningAnchor.js')>(
      '../services/supabase/lightningAnchor.js'
    );
    const result = await mod.lightningUnstampedPoolSessions(CLUSTER);
    expect(result.size).toBe(1_002);
    expect(result.get(P1)).toBe(S1);
    expect(result.get(P2)).toBe(S2);
    expect(orders).toEqual([
      ['id', { ascending: true }],
      ['id', { ascending: true }],
    ]);
    expect(limits).toEqual([1_000, 1_000]);
    expect(cursors).toEqual([['id', 'a0000000-0000-4000-8000-000000000999']]);
    vi.doUnmock('../services/supabase/client.js');
    vi.resetModules();
  });

  it('prunes expired stampedDisconnected entries on sweep and deletes cluster maps when cluster leaves Lightning', async () => {
    const readUnstamped = vi.fn(async () => new Map<string, string>([[P1, S1]]));
    const registry = new LightningRegistry({
      readUnstampedSessions: readUnstamped,
      now: () => clock,
    }) as any;

    registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [P1, P2],
      reconnectedPlayerIds: [],
    });
    expect(registry.stampedDisconnected.get(CLUSTER)?.size).toBe(2);

    // Advance past TTL and run sweepEndedRooms -> expired entries AND empty cluster map deleted!
    clock += LIGHTNING_STAMPED_REMEMBER_TTL_MS + 1;
    registry.sweepEndedRooms();
    expect(registry.stampedDisconnected.has(CLUSTER)).toBe(false);

    // Re-populate and close cluster via setClusterStatus(CLUSTER, null) -> cleans stampedDisconnected & unstampedInvalidationGen.
    registry.notePresenceReportOutcome({
      clusterId: CLUSTER,
      disconnectedPlayerIds: [P1],
      reconnectedPlayerIds: [],
    });
    registry.invalidateUnstampedCache(CLUSTER);
    expect(registry.stampedDisconnected.has(CLUSTER)).toBe(true);
    expect(registry.unstampedInvalidationGen.has(CLUSTER)).toBe(true);

    registry.setClusterStatus(CLUSTER, null);
    expect(registry.stampedDisconnected.has(CLUSTER)).toBe(false);
    expect(registry.unstampedInvalidationGen.has(CLUSTER)).toBe(false);
  });

  it('invalidateUnstampedCache deletes unstampedInFlight so callers after invalidation do not join a stale pre-invalidation fetch', async () => {
    let resolveFirst!: (v: Map<string, string>) => void;
    const firstFetch = new Promise<Map<string, string>>((resolve) => {
      resolveFirst = resolve;
    });
    let callCount = 0;
    const readUnstamped = vi.fn(async () => {
      callCount++;
      if (callCount === 1) return firstFetch;
      return new Map<string, string>([[P2, S2]]);
    });
    const registry = new LightningRegistry({
      readUnstampedSessions: readUnstamped,
      now: () => clock,
    }) as any;

    // Caller 1 starts a fetch (in-flight).
    const p1 = registry.unstampedPoolSessions(CLUSTER, [P1, P2]);
    // Cache is invalidated while Caller 1's fetch is still in flight (e.g., player reconnected or room updated).
    registry.invalidateUnstampedCache(CLUSTER);
    // Caller 2 arrives AFTER invalidation -> MUST start a fresh fetch instead of joining stale p1!
    const p2 = registry.unstampedPoolSessions(CLUSTER, [P1, P2]);
    expect(await p2).toEqual(new Map([[P2, S2]]));
    expect(readUnstamped).toHaveBeenCalledTimes(2);

    // Even when stale fetch 1 later resolves, it MUST NOT overwrite the newer cache!
    resolveFirst(new Map([[P1, S1]]));
    await p1;
    expect(await registry.unstampedPoolSessions(CLUSTER, [P1, P2])).toEqual(new Map([[P2, S2]]));
    expect(readUnstamped).toHaveBeenCalledTimes(2);
  });
});
