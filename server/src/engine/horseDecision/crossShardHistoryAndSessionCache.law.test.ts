/**
 * LAW: Cross-shard own-public-history coalescing, completed-hand cache invalidation,
 * off-heap raw-read compression/mid-flight commit integrity, and Realtime-backed
 * fail-closed PlayerSessionAccess verdict coalescing.
 *
 * Registry: docs/laws.d/server-src-engine-horseDecision-crossShardHistoryAndSessionCache.md
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, availableParallelism: () => 16 };
});

const supaMock = vi.hoisted(() => ({
  rpc: vi.fn(),
  abort: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  inIds: vi.fn(),
  limit: vi.fn(),
  categoryAbort: vi.fn(),
  realtimeStatusCb: null as null | ((status: string) => void),
  realtimeRowCb: null as null | ((payload: unknown) => void),
  removeChannel: vi.fn(),
}));

vi.mock('../../services/supabase/client.js', () => ({
  supabase: {
    rpc: supaMock.rpc,
    from: supaMock.from,
    channel: (name: string) => {
      const ch = {
        name,
        on: (_kind: string, _filter: unknown, cb: (payload: unknown) => void) => {
          if (name === 'engine-player-session-revocations') {
            supaMock.realtimeRowCb = cb;
          }
          return ch;
        },
        subscribe: (cb: (status: string) => void) => {
          if (name === 'engine-player-session-revocations') {
            supaMock.realtimeStatusCb = cb;
          }
          return ch;
        },
      };
      return ch;
    },
    removeChannel: supaMock.removeChannel,
  },
}));

import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { horseObserverReadContextFromRequest } from '../HorseObserverReadContext.js';
import { setOwnPublicHistoryAsOfReadForTest } from './ownPublicHistoryAsOfReadSwitch.js';
import {
  buildHorseDecisionKey,
  type CompletedHandObservation,
  type HorseDecisionWorkerRequest,
} from './protocol.js';
import { LiveHorseDecisionWorkerClient, type WorkerLike } from './client.js';
import { LiveHorseDecisionWorkerPool, horseDecisionShard } from './lane.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES,
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  getHorseOwnPublicHistoryReadCacheStats,
  noteHorseOwnHandCommitted,
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
} from '../../services/HorseOwnPublicHistory.js';
import {
  playerSessionVerdict,
  subscribePlayerSessionRevocations,
} from '../../services/PlayerSessionAccess.js';
import {
  heroId,
  lease,
  opponentId,
  requestAt,
  workerHarness,
} from '../../testing/horseRegression/plan/fixture.js';

const BASE_NOW = Date.UTC(2026, 11, 19, 15, 0, 0);

function findTablesForShards(shardCount: number): string[] {
  const found = new Array<string | undefined>(shardCount);
  let remaining = shardCount;
  for (let i = 1; remaining > 0 && i < 10_000; i++) {
    const hex = i.toString(16).padStart(12, '0');
    const candidate = `33333333-3333-4333-8333-${hex}`;
    const s = horseDecisionShard(`${candidate}:1`, shardCount);
    if (found[s] === undefined) {
      found[s] = candidate;
      remaining--;
    }
  }
  if (remaining > 0) throw new Error('Failed to map tables across all shards');
  return found as string[];
}

class RealDecisionLocalWorker extends EventEmitter implements WorkerLike {
  readonly sent: HorseDecisionWorkerRequest[] = [];
  readonly mindReads: Array<{ hands: number; folds: number }> = [];
  readonly h = workerHarness(
    {
      decide: (...args) => {
        const decision = HorseLogic.decide(...args);
        this.mindReads.push({
          hands: HorseMind.getStats(opponentId)?.hands ?? 0,
          folds: HorseMind.getStats(opponentId)?.folds ?? 0,
        });
        return decision;
      },
    },
    (m) => queueMicrotask(() => this.emit('message', structuredClone(m)))
  );

  postMessage(m: HorseDecisionWorkerRequest) {
    this.sent.push(structuredClone(m));
    this.h.runtime.receive(structuredClone(m));
  }

  crashWithProtocolFault() {
    this.emit('message', { type: 'UNEXPECTED_CORRUPT_ENVELOPE' });
  }

  async terminate() {
    await this.h.close();
    return 0;
  }
}

function makeAnchoredRequest(
  requestId: number,
  tId: string,
  handNumber: number,
  actionStartMs: number,
  decisionTimeMs: number
) {
  const req = requestAt(requestId, tId, handNumber);
  req.gameState.actionHistory!.forEach((a, i) => {
    a.timestamp = actionStartMs + i;
  });
  req.handJournalContext = captureHorseHandJournalContext(req.gameState.actionHistory!);
  req.decisionTimeMs = decisionTimeMs;
  req.decisionKey = buildHorseDecisionKey(req);
  return req;
}

function buildHistoricHands(tId: string, baseTs: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    handId: `66666666-6666-4666-8666-${String(i + 1).padStart(12, '0')}`,
    tableId: tId,
    handNumber: 1_000_050 + i,
    observerId: heroId,
    observerSeat: 1,
    position: 'BTN',
    playersDealt: 2,
    variant: 'nlh',
    format: 'cash',
    playedAtMs: baseTs - 2_000 + i * 10,
    bigBlind: 2,
    actions: [
      {
        seat: 1,
        userId: heroId,
        action: 'raise' as const,
        amount: 6,
        stage: 'preflop' as const,
        timestamp: baseTs - 2_005 + i * 10,
        isFullRaise: true,
      },
      {
        seat: 2,
        userId: opponentId,
        action: (i < 16 ? 'fold' : 'call') as 'fold' | 'call',
        amount: i < 16 ? 0 : 6,
        stage: 'preflop' as const,
        timestamp: baseTs - 2_004 + i * 10,
      },
    ],
    results: [
      { user_id: heroId, net: 2 },
      { user_id: opponentId, net: -2 },
    ],
  }));
}

describe('LAW — Cross-shard Horse ownPublicHistory coalescing, invalidation & PlayerSessionAccess cache', () => {
  let nowMs = BASE_NOW;

  beforeEach(() => {
    nowMs = BASE_NOW;
    resetHorseOwnPublicHistoryReadCache();
    setOwnPublicHistoryAsOfReadForTest(false);
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    supaMock.rpc.mockReset();
    supaMock.abort.mockReset();
    supaMock.from.mockReset().mockReturnValue({ select: supaMock.select });
    supaMock.select.mockReset().mockReturnValue({ in: supaMock.inIds });
    supaMock.inIds.mockReset().mockReturnValue({ limit: supaMock.limit });
    supaMock.limit.mockReset().mockReturnValue({ abortSignal: supaMock.categoryAbort });
    supaMock.categoryAbort.mockReset().mockResolvedValue({ data: [], error: null });
    supaMock.realtimeStatusCb = null;
    supaMock.realtimeRowCb = null;
    supaMock.removeChannel.mockReset();
  });

  afterEach(() => {
    setOwnPublicHistoryAsOfReadForTest(false);
    HorseMind.reset();
    vi.restoreAllMocks();
  });

  it('coalesces 4-shard concurrent loads of the same Horse into 1 reader call, isolates per-worker ACKs, produces byte-identical HorseLogic.decide results, and re-seeds a restarted worker shard cleanly', async () => {
    const tables = findTablesForShards(4);
    const workers: RealDecisionLocalWorker[] = [];
    let readerCalls = 0;
    let releaseFirstLoad!: () => void;
    const firstLoadGate = new Promise<void>((resolve) => {
      releaseFirstLoad = resolve;
    });

    const baseHistory = buildHistoricHands(tables[0]!, nowMs, 32);
    const pool = new LiveHorseDecisionWorkerPool({
      workers: 4,
      shardReplacementNow: () => nowMs,
      styleSwitchRead: false,
      optionTrialRead: false,
      optionRegistryPublish: false,
      runtimeSettings: false,
      jobTimeoutMs: 5_000,
      workerFactory: () => {
        const w = new RealDecisionLocalWorker();
        workers.push(w);
        void w.h.runtime.start();
        return w;
      },
      ownPublicHistory: async (ctx) => {
        readerCalls += 1;
        await firstLoadGate;
        return {
          version: 1,
          source: 'original_dealt_public_v1',
          context: structuredClone(ctx),
          capped: false,
          hands: structuredClone(baseHistory),
        };
      },
    });

    try {
      await pool.ready();
      expect(pool.workerCount).toBe(4);
      expect(workers).toHaveLength(4);

      // Wave 1: same Horse acts concurrently across all 4 shards while load is in-flight.
      const wave1 = await Promise.all(
        tables.map((t, idx) =>
          pool.decideFast(makeAnchoredRequest(10 + idx, t, 1_000_100, nowMs - 500, nowMs + 10))
        )
      );
      expect(wave1).toHaveLength(4);
      // Must coalesce into 1 underlying reader execution across all 4 shards (never 4!).
      expect(readerCalls).toBe(1);

      // Release the single shared load so all 4 per-shard caches populate.
      releaseFirstLoad();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      // Wave 2: next decision on all 4 shards delivers the full initial packet to every shard.
      nowMs += 100;
      const wave2 = await Promise.all(
        tables.map((t, idx) =>
          pool.decideFast(makeAnchoredRequest(20 + idx, t, 1_000_101, nowMs - 400, nowMs + 10))
        )
      );
      expect(readerCalls).toBe(1);

      // Build an isolated uncoalesced reference client per table to prove 100% byte-identical
      // ownPublicHistory packets, digests, and HorseLogic.decide outputs for every shard's table.
      const runIsolatedBaselineForTable = async (
        t: string,
        handsToRun: Array<{ id: number; hand: number; startOffset: number; timeMs: number }>
      ) => {
        const savedNow = nowMs;
        const refWorker = new RealDecisionLocalWorker();
        void refWorker.h.runtime.start();
        const refClient = new LiveHorseDecisionWorkerClient({
          workerFactory: () => refWorker,
          jobTimeoutMs: 5_000,
          ownPublicHistory: async (ctx) => ({
            version: 1,
            source: 'original_dealt_public_v1',
            context: structuredClone(ctx),
            capped: false,
            hands: structuredClone(baseHistory),
          }),
        });
        try {
          await refClient.ready();
          let lastRes: Awaited<ReturnType<typeof refClient.decideFast>> | null = null;
          for (const step of handsToRun) {
            nowMs = step.timeMs;
            lastRes = await refClient.decideFast(
              makeAnchoredRequest(
                step.id,
                t,
                step.hand,
                step.timeMs + step.startOffset,
                step.timeMs + 10
              )
            );
            for (let i = 0; i < 8; i++) await Promise.resolve();
          }
          const initialPacket = refWorker.sent
            .filter((m) => m.type === 'DECIDE_FAST')
            .map((m) => m.ownPublicHistory)
            .find((p) => p !== undefined);
          return { result: lastRes!, initialPacket };
        } finally {
          nowMs = savedNow;
          await refClient.stop();
          await refWorker.h.close();
        }
      };

      const stripProfilerElapsed = (
        d: Awaited<ReturnType<typeof pool.decideFast>>['decision']
      ): unknown =>
        JSON.parse(
          JSON.stringify(d, (k, v) =>
            k === 'elapsedMs' || k === 'latencyMs' || k === 'epoch' ? undefined : v
          )
        );

      const wave1Now = BASE_NOW;
      const wave2Now = BASE_NOW + 100;
      for (let s = 0; s < 4; s++) {
        const decideMsgs = workers[s]!.sent.filter((m) => m.type === 'DECIDE_FAST');
        expect(decideMsgs).toHaveLength(2);
        expect(decideMsgs[0]!.ownPublicHistory).toBeUndefined();
        expect(decideMsgs[1]!.ownPublicHistory?.hands).toHaveLength(32);
        expect(decideMsgs[1]!.ownPublicHistory?.digest).toBe(
          workers[0]!.sent.filter((m) => m.type === 'DECIDE_FAST')[1]!.ownPublicHistory?.digest
        );
        expect(wave2[s]!.observerHistoryAckDigest).toBe(decideMsgs[1]!.ownPublicHistory?.digest);
        // Hydrated 32 historic hands + 1 live hand = 33 hands, 16 folds on every shard.
        expect(workers[s]!.mindReads.at(-1)).toEqual({ hands: 33, folds: 16 });

        const baseline = await runIsolatedBaselineForTable(tables[s]!, [
          { id: 10 + s, hand: 1_000_100, startOffset: -500, timeMs: wave1Now },
          { id: 20 + s, hand: 1_000_101, startOffset: -400, timeMs: wave2Now },
        ]);
        // Byte-identical packet, digest, and gameplay/policy-graph decision vs isolated uncoalesced client!
        expect(decideMsgs[1]!.ownPublicHistory).toEqual(baseline.initialPacket);
        expect(wave2[s]!.observerHistoryAckDigest).toBe(baseline.result.observerHistoryAckDigest);
        expect(stripProfilerElapsed(wave2[s]!.decision)).toEqual(
          stripProfilerElapsed(baseline.result.decision)
        );
      }

      // Wave 3: every shard has acknowledged its digest, so zero shards resend the 32-hand packet.
      nowMs += 100;
      await Promise.all(
        tables.map((t, idx) =>
          pool.decideFast(makeAnchoredRequest(30 + idx, t, 1_000_102, nowMs - 300, nowMs + 10))
        )
      );
      expect(readerCalls).toBe(1);
      for (let s = 0; s < 4; s++) {
        const lastMsg = workers[s]!.sent.filter((m) => m.type === 'DECIDE_FAST').at(-1)!;
        expect(lastMsg.ownPublicHistory).toBeUndefined();
      }

      // Simulate Shard 2 crashing and being replaced alone by the pool.
      const crashedWorker = workers[2]!;
      crashedWorker.crashWithProtocolFault();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(workers).toHaveLength(5);
      const replacementWorker = workers[4]!;
      // Wait for replacement worker READY handshake to finish.
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(pool.status().workers[2]!.phase).toBe('ready');

      // Replacement Shard 2 has fresh empty ACK state: turn 1 triggers load from pool cache (0 extra DB calls),
      // turn 2 delivers full initial 32-hand packet to replacement worker while Shard 0 stays ACKed!
      nowMs += 100;
      const reseedTurn1Now = nowMs;
      await pool.decideFast(
        makeAnchoredRequest(40, tables[2]!, 1_000_103, nowMs - 200, nowMs + 10)
      );
      for (let i = 0; i < 8; i++) await Promise.resolve();
      nowMs += 100;
      const reseedTurn2Now = nowMs;
      const [reseededShard2, steadyShard0] = await Promise.all([
        pool.decideFast(makeAnchoredRequest(41, tables[2]!, 1_000_104, nowMs - 100, nowMs + 10)),
        pool.decideFast(makeAnchoredRequest(42, tables[0]!, 1_000_104, nowMs - 100, nowMs + 10)),
      ]);

      expect(readerCalls).toBe(1);
      const replacementMsgs = replacementWorker.sent.filter((m) => m.type === 'DECIDE_FAST');
      expect(replacementMsgs).toHaveLength(2);
      expect(replacementMsgs[1]!.ownPublicHistory?.hands).toHaveLength(32);
      expect(replacementWorker.mindReads.at(-1)).toEqual({ hands: 33, folds: 16 });
      expect(
        workers[0]!.sent.filter((m) => m.type === 'DECIDE_FAST').at(-1)!.ownPublicHistory
      ).toBeUndefined();
      expect(steadyShard0.observerHistoryAckDigest).toBeDefined();

      const reseedBaseline = await runIsolatedBaselineForTable(tables[2]!, [
        { id: 40, hand: 1_000_103, startOffset: -200, timeMs: reseedTurn1Now },
        { id: 41, hand: 1_000_104, startOffset: -100, timeMs: reseedTurn2Now },
      ]);
      expect(replacementMsgs[1]!.ownPublicHistory).toEqual(reseedBaseline.initialPacket);
      expect(stripProfilerElapsed(reseededShard2.decision)).toEqual(
        stripProfilerElapsed(reseedBaseline.result.decision)
      );
    } finally {
      await pool.stop();
      await Promise.all(workers.map((w) => w.h.close()));
    }
  });

  it('invalidates cached own-public-history across shards when a hand completes on Shard 1 so cold Shard 3 never loads stale pre-completion history', async () => {
    setOwnPublicHistoryAsOfReadForTest(true);
    const tables = findTablesForShards(4);
    const workers: RealDecisionLocalWorker[] = [];
    const currentHands = buildHistoricHands(tables[1]!, nowMs, 32);
    let readerCalls = 0;

    const pool = new LiveHorseDecisionWorkerPool({
      workers: 4,
      shardReplacementNow: () => nowMs,
      styleSwitchRead: false,
      optionTrialRead: false,
      optionRegistryPublish: false,
      runtimeSettings: false,
      jobTimeoutMs: 5_000,
      workerFactory: () => {
        const w = new RealDecisionLocalWorker();
        workers.push(w);
        void w.h.runtime.start();
        return w;
      },
      ownPublicHistory: async (ctx) => {
        readerCalls += 1;
        return {
          version: 1,
          source: 'original_dealt_public_v1',
          context: structuredClone(ctx),
          capped: false,
          hands: structuredClone(currentHands),
        };
      },
    });

    try {
      await pool.ready();

      // Shard 1 seats the Horse and hydrates the 32-hand initial window (readerCalls = 1).
      const shard1Turn1 = makeAnchoredRequest(1, tables[1]!, 1_000_200, nowMs - 500, nowMs + 10);
      await pool.decideFast(shard1Turn1);
      for (let i = 0; i < 8; i++) await Promise.resolve();
      nowMs += 50;
      await pool.decideFast(makeAnchoredRequest(2, tables[1]!, 1_000_201, nowMs - 400, nowMs + 10));
      expect(readerCalls).toBe(1);

      // Before any hand finishes, Shard 2 seating the same Horse reuses the pool cache (0 extra reads).
      nowMs += 20;
      await pool.decideFast(
        makeAnchoredRequest(21, tables[2]!, 1_000_250, nowMs - 300, nowMs + 10)
      );
      for (let i = 0; i < 8; i++) await Promise.resolve();
      nowMs += 20;
      await pool.decideFast(
        makeAnchoredRequest(22, tables[2]!, 1_000_251, nowMs - 250, nowMs + 10)
      );
      expect(readerCalls).toBe(1);

      // Hand 1_000_200 finishes on Shard 1 and is persisted to DB (33 historic hands now).
      const committedHandId = '77777777-7777-4777-8777-777777777777';
      const completedActions = [
        ...shard1Turn1.gameState.actionHistory!,
        {
          seat: 1,
          userId: heroId,
          action: 'bet' as const,
          amount: 4,
          stage: 'flop' as const,
          timestamp: nowMs - 10,
        },
        {
          seat: 2,
          userId: opponentId,
          action: 'fold' as const,
          amount: 0,
          stage: 'flop' as const,
          timestamp: nowMs - 5,
        },
      ];
      currentHands.push({
        handId: committedHandId,
        tableId: tables[1]!,
        handNumber: 1_000_200,
        observerId: heroId,
        observerSeat: 1,
        position: 'BTN',
        playersDealt: 2,
        variant: 'nlh',
        format: 'cash',
        playedAtMs: nowMs - 5,
        bigBlind: 2,
        actions: completedActions as any,
        results: [
          { user_id: heroId, net: 2 },
          { user_id: opponentId, net: -2 },
        ],
      });

      const obs: CompletedHandObservation = {
        generation: 1_000_200,
        fence: `${tables[1]!}:1000200:${lease}:observe`,
        handKey: `${tables[1]!}:1000200`,
        committedHandId,
        bigBlind: 2,
        scope: 'holdem:hu',
        showdown: null,
        actions: completedActions,
        results: [
          { user_id: heroId, net: 2 },
          { user_id: opponentId, net: -2 },
        ],
      };
      await pool.observeCompletedHand(obs);

      // Cold Shard 3 seats the Horse AFTER Shard 1's hand completed: must NOT see stale 32-hand cache!
      nowMs += 100;
      await pool.decideFast(makeAnchoredRequest(3, tables[3]!, 1_000_300, nowMs - 50, nowMs + 10));
      for (let i = 0; i < 8; i++) await Promise.resolve();
      nowMs += 100;
      await pool.decideFast(makeAnchoredRequest(4, tables[3]!, 1_000_301, nowMs - 30, nowMs + 10));

      expect(readerCalls).toBe(2);
      const shard3Packet = workers[3]!.sent
        .filter((m) => m.type === 'DECIDE_FAST')
        .map((m) => m.ownPublicHistory)
        .find((p) => p !== undefined);
      expect(shard3Packet?.hands).toHaveLength(33);
      expect(shard3Packet?.hands.some((h) => h.handId === committedHandId)).toBe(true);
    } finally {
      await pool.stop();
      await Promise.all(workers.map((w) => w.h.close()));
    }
  });

  it('compresses non-empty raw-read windows off-heap in HorseOwnPublicHistory and preserves mid-flight own-hand commit invalidation', async () => {
    const firstReq = makeAnchoredRequest(
      1,
      '33333333-3333-4333-8333-333333333333',
      1_000_100,
      nowMs - 500,
      nowMs
    );
    const ctx = horseObserverReadContextFromRequest(firstReq)!;
    const hands = buildHistoricHands('33333333-3333-4333-8333-333333333333', nowMs, 48);
    const uncompressedBytes = Buffer.byteLength(
      JSON.stringify({
        version: 1,
        source: 'original_dealt_public_v1',
        context: ctx,
        capped: false,
        hands,
      }),
      'utf8'
    );

    let releaseRpc!: () => void;
    const rpcGate = new Promise<void>((resolve) => {
      releaseRpc = resolve;
    });

    supaMock.rpc.mockReturnValue({ abortSignal: supaMock.abort });
    supaMock.abort.mockImplementationOnce(async () => {
      await rpcGate;
      return {
        data: {
          definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
          window: {
            version: 1,
            source: 'original_dealt_public_v1',
            context: ctx,
            capped: false,
            hands,
          },
        },
        error: null,
      };
    });

    // Start read and commit an own hand WHILE the 527ms RPC is still in flight.
    const inFlightRead = readHorseOwnPublicHistory(ctx);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    noteHorseOwnHandCommitted(ctx);
    releaseRpc();
    const firstWindow: any = await inFlightRead;
    expect(firstWindow?.hands).toHaveLength(48);

    const stats = getHorseOwnPublicHistoryReadCacheStats();
    expect(stats.entries).toBe(1);
    // Compressed payload must be < 40% of raw JSON size so 4,000 windows fit easily inside 64 MiB.
    expect(stats.bytes).toBeLessThan(uncompressedBytes * 0.4);
    expect(stats.bytes * 4_000).toBeLessThan(HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES);

    // Mid-flight commit count must NOT be clobbered to 0 when storeRawReadEntry finishes!
    let servedMeta: any = null;
    nowMs += 1_000;
    const cachedWindow: any = await readHorseOwnPublicHistory(ctx, undefined, (s) => {
      servedMeta = s;
    });
    expect(cachedWindow).toEqual(firstWindow);
    expect(servedMeta).toMatchObject({ source: 'shared_cache', ownHandsSinceRead: 1 });
  });

  it('coalesces concurrent PlayerSessionAccess checks, caches alive verdicts only while Realtime is SUBSCRIBED, invalidates immediately on revocation before onRevoke runs, and fails closed on Realtime disconnect', async () => {
    const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const session1 = '11111111-1111-4111-8111-111111111111';
    const session2 = '22222222-2222-4222-8222-222222222222';
    const token1 = `hdr.${Buffer.from(JSON.stringify({ session_id: session1 })).toString('base64url')}.sig`;
    const token2 = `hdr.${Buffer.from(JSON.stringify({ session_id: session2 })).toString('base64url')}.sig`;

    // 1. Before Realtime is SUBSCRIBED: concurrent calls coalesce into 1 RPC, but sequential calls fail closed (no TTL cache).
    let releaseRpc1!: () => void;
    const gate1 = new Promise<void>((resolve) => {
      releaseRpc1 = resolve;
    });
    supaMock.rpc.mockImplementationOnce(async () => {
      await gate1;
      return { data: true, error: null };
    });

    const concurrent = [
      playerSessionVerdict(userA, token1),
      playerSessionVerdict(userA, token1),
      playerSessionVerdict(userA, token1),
      playerSessionVerdict(userA, token1),
    ];
    releaseRpc1();
    expect(await Promise.all(concurrent)).toEqual(['alive', 'alive', 'alive', 'alive']);
    expect(supaMock.rpc).toHaveBeenCalledTimes(1);

    // Sequential call while Realtime is NOT subscribed MUST hit DB (fail-closed).
    supaMock.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await playerSessionVerdict(userA, token1)).toBe('alive');
    expect(supaMock.rpc).toHaveBeenCalledTimes(2);

    // 2. Subscribe Realtime and mark SUBSCRIBED -> short-TTL cache activates for 'alive' verdicts.
    let verdictInsideOnRevoke: string | null = null;
    const dispose = subscribePlayerSessionRevocations((revokedUserId) => {
      if (revokedUserId === userA) {
        void playerSessionVerdict(userA, token1).then((v) => {
          verdictInsideOnRevoke = v;
        });
      }
    });

    try {
      supaMock.realtimeStatusCb!('SUBSCRIBED');
      supaMock.rpc.mockResolvedValueOnce({ data: true, error: null });
      expect(await playerSessionVerdict(userA, token1)).toBe('alive');
      expect(supaMock.rpc).toHaveBeenCalledTimes(3);

      // Repeated checks within TTL hit cache (0 additional RPCs).
      nowMs += 2_000;
      expect(await playerSessionVerdict(userA, token1)).toBe('alive');
      expect(await playerSessionVerdict(userA, token1)).toBe('alive');
      expect(supaMock.rpc).toHaveBeenCalledTimes(3);

      // Different session_id for the same user is isolated and queries DB independently.
      supaMock.rpc.mockResolvedValueOnce({ data: false, error: null });
      expect(await playerSessionVerdict(userA, token2)).toBe('revoked');
      expect(supaMock.rpc).toHaveBeenCalledTimes(4);
      // 'revoked' is never cached.
      supaMock.rpc.mockResolvedValueOnce({ data: false, error: null });
      expect(await playerSessionVerdict(userA, token2)).toBe('revoked');
      expect(supaMock.rpc).toHaveBeenCalledTimes(5);

      // 3. Realtime revocation row arrives -> cache invalidated BEFORE onRevoke callback runs!
      supaMock.rpc.mockResolvedValueOnce({ data: false, error: null });
      supaMock.realtimeRowCb!({ new: { user_id: userA } });
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(verdictInsideOnRevoke).toBe('revoked');
      expect(supaMock.rpc).toHaveBeenCalledTimes(6);

      // 4. Re-cache alive, then drop Realtime ('CHANNEL_ERROR') -> immediately fails closed to direct DB lookup!
      supaMock.rpc.mockResolvedValueOnce({ data: true, error: null });
      expect(await playerSessionVerdict(userA, token1)).toBe('alive');
      expect(supaMock.rpc).toHaveBeenCalledTimes(7);

      supaMock.realtimeStatusCb!('CHANNEL_ERROR');
      supaMock.rpc.mockResolvedValueOnce({ data: false, error: null });
      expect(await playerSessionVerdict(userA, token1)).toBe('revoked');
      expect(supaMock.rpc).toHaveBeenCalledTimes(8);
    } finally {
      dispose();
    }
  });

  it('coalesces 4-shard live-service fn_horse_own_public_history_read_v3 calls across distinct version-2 publicMemoryDomains into 1 SQL RPC while preserving strict per-domain filtering', async () => {
    const tables = findTablesForShards(4);
    const workers: RealDecisionLocalWorker[] = [];
    const domainTableNone = { version: 1 as const, speed: 'table' as const, ante: 'none' as const };
    const domainLightning = {
      version: 1 as const,
      speed: 'lightning' as const,
      ante: 'none' as const,
    };
    const domainBbAnte = {
      version: 1 as const,
      speed: 'table' as const,
      ante: 'big_blind' as const,
    };
    const shardDomains = [domainTableNone, domainTableNone, domainLightning, domainBbAnte] as const;

    const rawHands = buildHistoricHands(tables[0]!, nowMs, 6);
    supaMock.categoryAbort.mockResolvedValue({
      data: rawHands.map((h, idx) => ({
        id: h.handId,
        action_log: [],
        community_cards: ['Qc', '9s', '4d'],
        public_memory_domain: idx < 3 ? domainTableNone : idx < 5 ? domainLightning : domainBbAnte,
      })),
      error: null,
    });

    let releaseSqlRpc!: () => void;
    const sqlGate = new Promise<void>((resolve) => {
      releaseSqlRpc = resolve;
    });
    supaMock.rpc.mockReturnValue({ abortSignal: supaMock.abort });
    supaMock.abort.mockImplementation(async () => {
      await sqlGate;
      return {
        data: {
          definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
          window: {
            version: 1,
            source: 'original_dealt_public_v1',
            context: {
              version: 1,
              observerId: heroId,
              variant: 'nlh',
              format: 'cash',
              dealtCount: 2,
            },
            capped: false,
            hands: structuredClone(rawHands),
          },
        },
        error: null,
      };
    });

    // Wire the live readHorseOwnPublicHistory service across all 4 shards.
    const pool = new LiveHorseDecisionWorkerPool({
      workers: 4,
      shardReplacementNow: () => nowMs,
      styleSwitchRead: false,
      optionTrialRead: false,
      optionRegistryPublish: false,
      runtimeSettings: false,
      jobTimeoutMs: 5_000,
      ownPublicHistory: readHorseOwnPublicHistory,
      workerFactory: () => {
        const w = new RealDecisionLocalWorker();
        workers.push(w);
        void w.h.runtime.start();
        return w;
      },
    });

    const makeDomainRequest = (
      id: number,
      t: string,
      handNum: number,
      startMs: number,
      timeMs: number,
      domain: (typeof shardDomains)[number]
    ) => {
      const req = makeAnchoredRequest(id, t, handNum, startMs, timeMs);
      req.gameState.publicMemoryDomain = domain;
      req.decisionKey = buildHorseDecisionKey(req);
      return req;
    };

    try {
      await pool.ready();

      // All 4 shards request history simultaneously across 3 different cash publicMemoryDomains.
      await Promise.all(
        tables.map((t, idx) =>
          pool.decideFast(
            makeDomainRequest(100 + idx, t, 1_000_500, nowMs - 500, nowMs + 10, shardDomains[idx]!)
          )
        )
      );
      for (let i = 0; i < 6; i++) await Promise.resolve();
      const historyRpcCalls = () =>
        supaMock.rpc.mock.calls.filter(([fn]) => fn === 'fn_horse_own_public_history_read_v3')
          .length;
      expect(historyRpcCalls()).toBe(1);

      releaseSqlRpc();
      for (let i = 0; i < 12; i++) await Promise.resolve();

      nowMs += 100;
      await Promise.all(
        tables.map((t, idx) =>
          pool.decideFast(
            makeDomainRequest(110 + idx, t, 1_000_501, nowMs - 400, nowMs + 10, shardDomains[idx]!)
          )
        )
      );
      // Still strictly 1 SQL RPC across all 4 shards and 3 domains!
      expect(historyRpcCalls()).toBe(1);

      const expectedCounts = [3, 3, 2, 1];
      for (let s = 0; s < 4; s++) {
        const packet = workers[s]!.sent.filter((m) => m.type === 'DECIDE_FAST')
          .map((m) => m.ownPublicHistory)
          .find((p) => p !== undefined);
        expect(packet?.hands).toHaveLength(expectedCounts[s]!);
        expect(packet?.context).toEqual({
          version: 2,
          observerId: heroId,
          variant: 'nlh',
          format: 'cash',
          dealtCount: 2,
          publicMemoryDomain: shardDomains[s],
        });
      }
    } finally {
      await pool.stop();
      await Promise.all(workers.map((w) => w.h.close()));
    }
  });
});
