/**
 * Wave 6 Club Arena Engine Forensic Coherency & CPU Laws (CA-E1 .. CA-E8)
 * Registry: docs/laws.d/server-src-services-wave6EngineForensicCoherencyAndCpu.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import {
  backgroundDatabaseBulkhead,
  currentBackgroundDbLaneSource,
  runInBackgroundDbLane,
} from './supabase/backgroundDatabaseBulkhead.js';
import {
  currentTournamentDataAuthority,
  runWithTournamentDataAuthority,
} from './supabase/dataActorContext.js';
import { supabase, privateRecordTopicAllowed } from './supabase/client.js';
import { readExactHorseOpponentProfiles } from './HorseExactOpponentMemory.js';
import { invalidateExactHorseOpponentProfilesCache } from './horseExactOpponentProfilesCache.js';
import { createPoolOwnPublicHistorySource } from '../engine/horseDecision/poolOwnPublicHistorySource.js';
import { setOwnPublicHistoryAsOfReadForTest } from '../engine/horseDecision/ownPublicHistoryAsOfReadSwitch.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  getHorseOwnPublicHistoryReadCacheStats,
  noteHorseOwnHandCommitted,
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
} from './HorseOwnPublicHistory.js';
import type { HorseObserverReadContext } from '../engine/HorseObserverReadContext.js';
import { LiveHorseDecisionWorkerPool } from '../engine/horseDecision/lane.js';
import {
  ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
  ADAPTIVE_RETIREMENT_MAX_ZERO_PROGRESS_STREAK,
  COMMITMENT_AUDIT_SETTLED_DELAY_MS,
  runJournalLoop,
} from './horseAdaptiveJournal/loop.js';
import {
  LIGHTNING_UNDERPOPULATED_IDLE_PASS_MS,
  LightningClusterWorker,
} from '../lightning/LightningClusterWorker.js';
import { HorseFleetManager } from './HorseFleetManager.js';
import * as httpAuth from '../http/auth.js';
import * as wsHelpers from '../transport/wsHelpers.js';
import * as engineWsMod from '../transport/EngineWebSocketServer.js';
import { ChannelWebSocketServer } from '../transport/ChannelWebSocketServer.js';
import * as PlayerSessionAccess from './PlayerSessionAccess.js';
import { invalidateClubScopeIdsCache, readClubScopeIdsCoalesced } from './clubScopeIdsCache.js';
import { HorseSessionRotator } from './HorseSessionRotator.js';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const FIXED_UTC_MS = Date.UTC(2026, 11, 23, 18, 0, 0);
const TOURN_UUID = '11111111-2222-4333-8444-555555555555';
const LEASE_UUID = '22222222-3333-4444-8555-666666666666';
const OBS_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const OBS_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const OBS_C = 'cccccccc-3333-4333-8333-333333333333';

function makeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig-wave6`;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Wave 6 Club Arena Engine Forensic Coherency & CPU Laws (CA-E1 .. CA-E8)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_UTC_MS });
    resetHorseOwnPublicHistoryReadCache();
    setOwnPublicHistoryAsOfReadForTest(false);
    invalidateExactHorseOpponentProfilesCache();
    invalidateClubScopeIdsCache();
    PlayerSessionAccess.invalidatePlayerSessionVerdictCache();
    httpAuth.clearHttpAuthCacheForTests();
    if (
      'clearTokenCache' in wsHelpers &&
      typeof (wsHelpers as any).clearTokenCache === 'function'
    ) {
      (wsHelpers as any).clearTokenCache();
    }
  });

  afterEach(() => {
    resetHorseOwnPublicHistoryReadCache();
    setOwnPublicHistoryAsOfReadForTest(false);
    invalidateExactHorseOpponentProfilesCache();
    invalidateClubScopeIdsCache();
    PlayerSessionAccess.invalidatePlayerSessionVerdictCache();
    httpAuth.clearHttpAuthCacheForTests();
    if (
      'clearTokenCache' in wsHelpers &&
      typeof (wsHelpers as any).clearTokenCache === 'function'
    ) {
      (wsHelpers as any).clearTokenCache();
    }
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('CA-E1: preserves BackgroundDatabaseBulkhead lane across horseExactOpponentProfilesCache while stripping tournament lease actor, and routes LightningHandHost.observeForHorses through horse_completed_hand_observation', async () => {
    let exactRpcCalls = 0;
    let peakBgInFlightDuringExactRead = 0;
    let observedLaneDuringExactRead: string | null = null;
    const observedHeaders: Array<{ actor: string | null; tid: string | null }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined)
        );
        if (url.includes('/rest/v1/rpc/fn_horse_exact_profiles_read')) {
          exactRpcCalls += 1;
          observedLaneDuringExactRead = currentBackgroundDbLaneSource();
          peakBgInFlightDuringExactRead = Math.max(
            peakBgInFlightDuringExactRead,
            backgroundDatabaseBulkhead.snapshot().inFlight
          );
          observedHeaders.push({
            actor: headers.get('x-smarter-data-actor'),
            tid: headers.get('x-smarter-tournament-id'),
          });
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      })
    );

    await runWithTournamentDataAuthority(
      { tournamentId: TOURN_UUID, leaseGeneration: LEASE_UUID },
      async () => {
        await runInBackgroundDbLane('horse_completed_hand_observation', async () => {
          await readExactHorseOpponentProfiles([OBS_A], 'nlh', 'tournament', 'short', {
            version: 1,
            speed: 'table',
            ante: 'none',
          });
        });
      }
    );

    expect(exactRpcCalls).toBe(1);
    expect(observedLaneDuringExactRead).toBe('horse_completed_hand_observation');
    expect(peakBgInFlightDuringExactRead).toBeGreaterThan(0);
    expect(observedHeaders).toEqual([{ actor: 'service', tid: null }]);

    const cacheSrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/horseExactOpponentProfilesCache.ts'),
      'utf8'
    );
    expect(cacheSrc).toContain('bindToProcessRootPreservingBackgroundLane');
    expect(cacheSrc).not.toMatch(/\bbindToProcessRoot\(/);

    const lightningHostSrc = readFileSync(
      join(REPO_ROOT, 'server/src/lightning/LightningHandHost.ts'),
      'utf8'
    );
    const observeBlock = lightningHostSrc.slice(
      lightningHostSrc.indexOf('private observeForHorses('),
      lightningHostSrc.indexOf('private async settle(')
    );
    expect(observeBlock).toContain("runInBackgroundDbLane('horse_completed_hand_observation'");
  });

  it('CA-E2: prunes poolOwnPublicHistorySource secondary indexes on eviction/settlement, indexes observer baseKeys in O(1), and fences HorseOwnPublicHistory against superseded older flights', async () => {
    const nowMs = FIXED_UTC_MS;
    const ctxA2: HorseObserverReadContext = {
      version: 2,
      observerId: OBS_A,
      variant: 'nlh',
      format: 'cash',
      dealtCount: 6,
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    const ctxA1: HorseObserverReadContext = {
      version: 1,
      observerId: OBS_A,
      variant: 'nlh',
      format: 'cash',
      dealtCount: 6,
    };
    const ctxB1: HorseObserverReadContext = {
      version: 1,
      observerId: OBS_B,
      variant: 'plo4',
      format: 'cash',
      dealtCount: 6,
    };
    const ctxC1: HorseObserverReadContext = {
      version: 1,
      observerId: OBS_C,
      variant: 'flh',
      format: 'cash',
      dealtCount: 2,
    };

    let underlyingCalls = 0;
    const poolSource = createPoolOwnPublicHistorySource(
      async (ctx) => {
        underlyingCalls += 1;
        if (ctx.observerId === OBS_C) return null;
        return {
          version: 1,
          source: 'original_dealt_public_v1',
          context: {
            version: 1,
            observerId: ctx.observerId,
            variant: ctx.variant,
            format: ctx.format,
            dealtCount: ctx.dealtCount,
          },
          capped: false,
          hands: [],
        };
      },
      {
        now: () => nowMs,
        isLiveServiceReader: false,
        maxEntries: 1,
      }
    );

    // 1) v2 load returning unpartitioned v1 stores under `${baseKey}|v1` and untracks `scopedKey` in finally.
    expect(await poolSource.load(ctxA2)).not.toBeNull();
    // 2) null outcome untracks its key cleanly.
    expect(await poolSource.load(ctxC1)).toBeNull();
    // 3) Loading ctxB1 with maxEntries=1 evicts ctxA1 and prunes OBS_A from keysByBase & baseKeysByObserver.
    expect(await poolSource.load(ctxB1)).not.toBeNull();
    expect(underlyingCalls).toBe(3);

    // O(1) case-insensitive noteObserverHandCommitted increments ownHandsSinceRead on OBS_B.
    const servedReports: Array<{ ownHandsSinceRead: number; source: string }> = [];
    poolSource.noteObserverHandCommitted(`  ${OBS_B.toUpperCase()}  `);
    await poolSource.load(ctxB1, undefined, (s) => servedReports.push(s));
    expect(servedReports).toEqual([
      expect.objectContaining({ source: 'shared_cache', ownHandsSinceRead: 1 }),
    ]);
    poolSource.dispose();

    // 4) HorseOwnPublicHistory superseded-flight fence:
    setOwnPublicHistoryAsOfReadForTest(true);
    const flight1Gate = deferred<{ data: unknown; error: unknown }>();
    const flight2Gate = deferred<{ data: unknown; error: unknown }>();
    let rpcCall = 0;
    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
      if (fn !== 'fn_horse_own_public_history_read_v3') {
        throw new Error(`Unexpected rpc: ${fn}`);
      }
      rpcCall += 1;
      const gate = rpcCall === 1 ? flight1Gate : flight2Gate;
      return {
        abortSignal: () => gate.promise,
      } as any;
    }) as any);

    const p1 = readHorseOwnPublicHistory(ctxA1);
    // Commit a hand while flight1 is in flight -> flight1.ownHandsSinceStart === 1.
    noteHorseOwnHandCommitted(ctxA1);

    // Advance time by 1,000ms and launch flight2 (supersedes flight1 in inFlightRawReads).
    vi.advanceTimersByTime(1_000);
    const p2 = readHorseOwnPublicHistory(ctxA1);
    expect(rpcCall).toBe(2);

    // flight2 resolves FIRST and populates rawReadCache at t = FIXED_UTC_MS + 1_000.
    flight2Gate.resolve({
      data: {
        definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
        window: {
          version: 1,
          source: 'original_dealt_public_v1',
          context: ctxA1,
          capped: false,
          hands: [],
        },
      },
      error: null,
    });
    await p2;
    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);

    // Now superseded flight1 settles LATER with ownHandsSinceStart > 0:
    // MUST NOT evict or overwrite flight2's newer cached entry!
    flight1Gate.resolve({
      data: {
        definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
        window: {
          version: 1,
          source: 'original_dealt_public_v1',
          context: ctxA1,
          capped: true,
          hands: [],
        },
      },
      error: null,
    });
    await p1;

    expect(getHorseOwnPublicHistoryReadCacheStats().entries).toBe(1);
    vi.advanceTimersByTime(250);
    const servedFromCache: Array<{ source: string; readAtMs: number }> = [];
    const hitWindow = (await readHorseOwnPublicHistory(ctxA1, undefined, (info) => {
      servedFromCache.push({ source: info.source, readAtMs: info.readAtMs });
    })) as { capped: boolean };
    expect(rpcCall).toBe(2);
    expect(hitWindow.capped).toBe(false);
    expect(servedFromCache).toEqual([{ source: 'shared_cache', readAtMs: FIXED_UTC_MS + 1_000 }]);

    const poolSrc = readFileSync(
      join(REPO_ROOT, 'server/src/engine/horseDecision/poolOwnPublicHistorySource.ts'),
      'utf8'
    );
    expect(poolSrc).toContain('baseKeysByObserver = new Map<string, Set<string>>()');
    expect(poolSrc).toContain('untrackKeyForBase');
    expect(poolSrc).not.toContain('for (const baseKey of Array.from(keysByBase.keys()))');
  });

  it("CA-E3: trims and lowercases dealt Horse IDs and invalidates all Hold'em-family ('nlh', 'flh', 'pineapple') and 'sixplus:' ('short_deck') variants when exact variant is absent", () => {
    const laneSrc = readFileSync(
      join(REPO_ROOT, 'server/src/engine/horseDecision/lane.ts'),
      'utf8'
    );
    // Keep exact Wave 5 law compatibility substring:
    expect(laneSrc).toContain("observation.scope.startsWith('holdem:')");

    const committedContexts: HorseObserverReadContext[] = [];
    const committedObservers: string[] = [];
    const fakePool = Object.create(LiveHorseDecisionWorkerPool.prototype) as any;
    fakePool.ownHistorySource = {
      load: async () => null,
      noteHandCommitted: (ctx: HorseObserverReadContext) => committedContexts.push(ctx),
      noteObserverHandCommitted: (obs: string) => committedObservers.push(obs),
      dispose: () => {},
    };

    // 1) Zero-turn Hold'em-family walk hand (no riverCallContext, no decidedContexts, untrimmed uppercase ID):
    fakePool.notifyCommittedOwnHistory(
      {
        scope: 'holdem:short',
        styleMemoryMode: 'cash',
      },
      [`  ${OBS_A.toUpperCase()}  `],
      'cash',
      4,
      []
    );

    expect(committedObservers).toEqual([]);
    expect(committedContexts.map((c) => [c.observerId, c.variant, c.format, c.dealtCount])).toEqual(
      [
        [OBS_A, 'nlh', 'cash', 4],
        [OBS_A, 'flh', 'cash', 4],
        [OBS_A, 'pineapple', 'cash', 4],
      ]
    );

    // 2) Zero-turn Short Deck ('sixplus:') walk hand notifies exact 'short_deck':
    committedContexts.length = 0;
    fakePool.notifyCommittedOwnHistory(
      {
        scope: 'sixplus:hu',
        styleMemoryMode: 'cash',
      },
      [`  ${OBS_B.toUpperCase()}  `],
      'cash',
      2,
      []
    );
    expect(committedContexts.map((c) => [c.observerId, c.variant, c.format, c.dealtCount])).toEqual(
      [[OBS_B, 'short_deck', 'cash', 2]]
    );

    // 3) Known exact Hold'em-family variant (e.g. 'flh' on riverCallContext) notifies ONLY 'flh':
    committedContexts.length = 0;
    fakePool.notifyCommittedOwnHistory(
      {
        scope: 'holdem:hu',
        riverCallContext: { variant: 'flh', boardCount: 1 },
        styleMemoryMode: 'cash',
      },
      [`  ${OBS_C.toUpperCase()}  `],
      'cash',
      2,
      []
    );
    expect(committedContexts.map((c) => [c.observerId, c.variant])).toEqual([[OBS_C, 'flh']]);
  });

  it('CA-E4: counts membershipsRegistered as real progress and resets zeroProgressRetirementStreak after each 60,000ms backoff so the next sweep gets a full 8-pass (2,000-certificate) window', async () => {
    const ac = new AbortController();
    const pruneTimestamps: number[] = [];
    let nowMs = FIXED_UTC_MS;
    let pruneCall = 0;

    await runJournalLoop(ac.signal, {
      processWork: async () => ({
        status: 'completed',
        batchKey: 'wave6-batch',
      }),
      prune: async () => {
        pruneCall += 1;
        pruneTimestamps.push(nowMs);
        if (pruneCall >= 19) ac.abort();
        // Pass 2 registers 3 memberships -> resets zero-progress streak!
        // Passes 3..10 (8 consecutive zero-progress passes) -> Pass 10 sleeps 60,000ms and resets streak to 0!
        // Passes 11..18 (next 8 consecutive zero-progress passes) -> 7 x 1,000ms then Pass 18 sleeps 60,000ms!
        const membershipsRegistered = pruneCall === 2 ? 3 : 0;
        return Object.freeze({
          status: 'pruned' as const,
          completedWork: 0,
          batches: 0,
          observations: 0,
          retiredHands: 0,
          statisticsExpired: 0,
          membershipsRegistered,
          membershipPending: false,
          handsScanned: 250,
          retirementPending: true,
          budgetReached: false,
        });
      },
      now: () => nowMs,
      wait: async (ms) => {
        nowMs += ms;
      },
      started: () => {},
      completed: () => {},
    });

    const gaps = pruneTimestamps.slice(1).map((t, i) => t - pruneTimestamps[i]!);
    expect(ADAPTIVE_RETIREMENT_MAX_ZERO_PROGRESS_STREAK).toBe(8);
    expect(gaps).toEqual([
      // Pass 1 -> 2 (1 zero-progress)
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      // Pass 2 -> 3 (membershipsRegistered=3 reset streak to 0!)
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      // Passes 3..9 -> 7 gaps of 1,000ms, then Pass 10 (8th zero-progress) sleeps 60,000ms
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      COMMITMENT_AUDIT_SETTLED_DELAY_MS,
      // After 60,000ms sleep, streak reset to 0 -> sweeps full 8-pass window (7 x 1,000ms + 60,000ms)!
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS,
      COMMITMENT_AUDIT_SETTLED_DELAY_MS,
    ]);
  });

  it('CA-E5: resets LightningClusterWorker.lastPassUnderpopulated on wake() and wires HorseFleetManager/GameServer cash-table wakeups to lightningSupervisor.admit(clusterId)', () => {
    const worker = new LightningClusterWorker(
      'cluster-lightning-1',
      {
        workerMode: 'form',
        passIntervalMs: 250,
        matcherVersion: 'v1',
      } as any,
      {
        rpc: vi.fn() as any,
        presence: { snapshot: () => ({ connected: [], pDisconnected: [] }) } as any,
        startHand: vi.fn() as any,
      } as any
    );

    const wAny = worker as any;
    wAny.running = true;
    wAny.stopped = false;
    wAny.lastPassUnderpopulated = true;
    expect(wAny.nextPassDelayMs()).toBe(LIGHTNING_UNDERPOPULATED_IDLE_PASS_MS);

    worker.wake();
    expect(wAny.lastPassUnderpopulated).toBe(false);
    expect(wAny.nextPassDelayMs()).toBe(250);
    worker.stop();

    const wokenCalls: Array<{ tableId: string; clusterId?: string | null }> = [];
    const fleet = new HorseFleetManager({
      wakeCashTable: ((tableId: string, clusterId?: string | null) => {
        wokenCalls.push({ tableId, clusterId });
      }) as any,
    });
    (fleet as any).notifyCashTableWoken('table-feeder-1', 'cluster-lightning-1');
    expect(wokenCalls).toEqual([{ tableId: 'table-feeder-1', clusterId: 'cluster-lightning-1' }]);

    const gameServerSrc = readFileSync(join(REPO_ROOT, 'server/src/GameServer.ts'), 'utf8');
    expect(gameServerSrc).toContain('this.lightningSupervisor.admit(resolvedClusterId)');
  });

  it('CA-E6: enforces JWT exp ceiling on HTTP & WS auth caches, coalesces concurrent /ws/multi + /ws/channel GoTrue verifications, and revokes O(1) across HTTP + WS case-insensitively', async () => {
    const sessionSpy = vi
      .spyOn(PlayerSessionAccess, 'playerSessionVerdict')
      .mockResolvedValue('alive');

    // 1) HTTP auth JWT exp ceiling + O(1) user invalidation:
    const shortExpSec = Math.floor((FIXED_UTC_MS + 4_000) / 1_000);
    const shortJwt = makeJwt({ sub: OBS_A, exp: shortExpSec });
    const expiredJwt = makeJwt({ sub: OBS_A, exp: Math.floor((FIXED_UTC_MS - 1_000) / 1_000) });
    const opaqueToken = 'valid-token-opaque-1';

    let httpGetUserCalls = 0;
    vi.spyOn(supabase.auth, 'getUser').mockImplementation((async (tok: string) => {
      httpGetUserCalls += 1;
      return {
        data: { user: { id: tok === opaqueToken ? OBS_B : OBS_A } },
        error: null,
      };
    }) as any);

    const mkReq = (tok: string) =>
      ({ headers: { authorization: `Bearer ${tok}` }, socket: {} }) as unknown as IncomingMessage;

    expect(await httpAuth.authenticateRequest(mkReq(shortJwt))).toEqual({ userId: OBS_A });
    expect(httpGetUserCalls).toBe(1);

    // At +3,000ms (before 4,000ms JWT exp): served from cache (0 new GoTrue calls).
    vi.advanceTimersByTime(3_000);
    expect(await httpAuth.authenticateRequest(mkReq(shortJwt))).toEqual({ userId: OBS_A });
    expect(httpGetUserCalls).toBe(1);

    // At +4,001ms (past JWT exp, even though 60s TTL has 56s left): cache entry expired!
    vi.advanceTimersByTime(1_001);
    expect(await httpAuth.authenticateRequest(mkReq(shortJwt))).toEqual({ userId: OBS_A });
    expect(httpGetUserCalls).toBe(2);

    // Already-expired JWT is never cached across subsequent calls:
    expect(await httpAuth.authenticateRequest(mkReq(expiredJwt))).toEqual({ userId: OBS_A });
    expect(httpGetUserCalls).toBe(3);
    expect(await httpAuth.authenticateRequest(mkReq(expiredJwt))).toEqual({ userId: OBS_A });
    expect(httpGetUserCalls).toBe(4);

    // Opaque test token without 3 JWT segments keeps full 60s TTL:
    expect(await httpAuth.authenticateRequest(mkReq(opaqueToken))).toEqual({ userId: OBS_B });
    expect(httpGetUserCalls).toBe(5);
    vi.advanceTimersByTime(10_000);
    expect(await httpAuth.authenticateRequest(mkReq(opaqueToken))).toEqual({ userId: OBS_B });
    expect(httpGetUserCalls).toBe(5);

    // O(1) case-insensitive user invalidation evicts OBS_B without touching others:
    expect(typeof (httpAuth as any).invalidateHttpAuthCacheForUser).toBe('function');
    (httpAuth as any).invalidateHttpAuthCacheForUser(`  ${OBS_B.toUpperCase()}  `);
    expect(await httpAuth.authenticateRequest(mkReq(opaqueToken))).toEqual({ userId: OBS_B });
    expect(httpGetUserCalls).toBe(6);

    // 2) WS shared single-flight coalescing + 30s L1 cache + JWT exp ceiling + root actor isolation:
    const wsGate = deferred<{ data: { user: { id: string } }; error: null }>();
    let wsGetUserCalls = 0;
    let wsObservedAuthority: unknown = 'unset';
    const sharedWsAuth = {
      getUser: vi.fn(async (_jwt: string) => {
        wsGetUserCalls += 1;
        wsObservedAuthority = currentTournamentDataAuthority();
        return wsGate.promise;
      }),
    };
    const wsJwt = makeJwt({
      sub: OBS_A,
      exp: Math.floor((Date.now() + 5_000) / 1_000),
    });

    // Simulate simultaneous /ws/multi and /ws/channel upgrades inside a tournament context:
    const [multiUpgradePromise, channelUpgradePromise] = await runWithTournamentDataAuthority(
      { tournamentId: TOURN_UUID, leaseGeneration: LEASE_UUID },
      async () => {
        const pMulti = wsHelpers.verifySupabaseToken(sharedWsAuth, wsJwt);
        const pChannel = wsHelpers.verifySupabaseToken(sharedWsAuth, wsJwt);
        return [pMulti, pChannel] as const;
      }
    );
    expect(wsGetUserCalls).toBe(1);
    wsGate.resolve({ data: { user: { id: OBS_A } }, error: null });
    const [v1, v2] = await Promise.all([multiUpgradePromise, channelUpgradePromise]);
    expect(v1).toEqual({ userId: OBS_A });
    expect(v2).toEqual({ userId: OBS_A });
    expect(wsObservedAuthority).toBeNull();

    // Cached within 5s JWT exp ceiling:
    vi.advanceTimersByTime(3_000);
    expect(await wsHelpers.verifySupabaseToken(sharedWsAuth, wsJwt)).toEqual({ userId: OBS_A });
    expect(wsGetUserCalls).toBe(1);

    // Past 5s JWT exp ceiling (well before 30s WS TTL): re-verifies!
    vi.advanceTimersByTime(2_500);
    expect(await wsHelpers.verifySupabaseToken(sharedWsAuth, wsJwt)).toEqual({ userId: OBS_A });
    expect(wsGetUserCalls).toBe(2);

    // Case-insensitive invalidateTokenCacheForUser sweeps shared WS buckets:
    const longWsJwt = makeJwt({
      sub: OBS_A,
      exp: Math.floor((Date.now() + 120_000) / 1_000),
    });
    expect(await wsHelpers.verifySupabaseToken(sharedWsAuth, longWsJwt)).toEqual({ userId: OBS_A });
    expect(wsGetUserCalls).toBe(3);
    engineWsMod.invalidateTokenCacheForUser(`  ${OBS_A.toUpperCase()}  `);
    expect(await wsHelpers.verifySupabaseToken(sharedWsAuth, longWsJwt)).toEqual({ userId: OBS_A });
    expect(wsGetUserCalls).toBe(4);

    // 3) ChannelWebSocketServer.revokeClubAccess normalizes userId (trim + lowercase):
    const cws = new ChannelWebSocketServer();
    const fakeWs = {
      readyState: WebSocket.OPEN,
      close: vi.fn(),
      terminate: vi.fn(),
      send: vi.fn(),
    } as unknown as WebSocket;
    const clubId = '44444444-4444-4444-8444-444444444444';
    const cwsAny = cws as any;
    cwsAny.clubMembershipCache.set(`${OBS_A}|${clubId}`, { member: true, readAt: Date.now() });
    cwsAny.tournamentAccessCache.set(`${OBS_A}|tourn-1`, { member: true, readAt: Date.now() });
    cwsAny.connections.set(fakeWs, {
      userId: OBS_A,
      ws: fakeWs,
      clubJoins: new Map(),
      tournamentJoins: new Map(),
      handReplays: new Map(),
      lastPongAt: Date.now(),
      inboundAllowance: 10,
      inboundRefilledAt: Date.now(),
      token: longWsJwt,
      nextReauthAt: Date.now() + 300_000,
    });
    expect(cws.revokeClubAccess(`  ${OBS_A.toUpperCase()}  `, null)).toBe(1);
    expect(cwsAny.clubMembershipCache.has(`${OBS_A}|${clubId}`)).toBe(false);
    expect(cwsAny.tournamentAccessCache.has(`${OBS_A}|tourn-1`)).toBe(false);
    expect(fakeWs.close).toHaveBeenCalledWith(4403, 'access:revoked');

    const indexSrc = readFileSync(join(REPO_ROOT, 'server/src/index.ts'), 'utf8');
    expect(indexSrc).toContain('invalidateHttpAuthCacheForUser(userId)');
    sessionSpy.mockRestore();
  });

  it('CA-E7: isolates single-club invalidateClubScopeIdsCache without discarding sibling clubs in flight, and coalesces concurrent privateRecordTopicAllowed with 0ms TTL at process root', async () => {
    // 1) clubScopeIdsCache single-club isolation:
    const mockClient = { rpc: vi.fn() };
    const gateA = deferred<{ data: string[]; error: null }>();
    const gateB = deferred<{ data: string[]; error: null }>();
    let callsA = 0;
    let callsB = 0;

    const pA = readClubScopeIdsCoalesced(mockClient, 'club-a', () => {
      callsA += 1;
      return gateA.promise;
    });
    const pB = readClubScopeIdsCoalesced(mockClient, 'club-b', () => {
      callsB += 1;
      return gateB.promise;
    });

    // Blank clubId must be a safe no-op; invalidating 'club-a' must NOT discard in-flight 'club-b'!
    invalidateClubScopeIdsCache(mockClient, '   ');
    invalidateClubScopeIdsCache(mockClient, '  CLUB-A  ');

    gateA.resolve({ data: ['club-a', 'union-1'], error: null });
    gateB.resolve({ data: ['club-b', 'union-2'], error: null });
    expect(await pA).toEqual({ data: ['club-a', 'union-1'], error: null });
    expect(await pB).toEqual({ data: ['club-b', 'union-2'], error: null });

    // 'club-b' MUST be cached (0 new calls), whereas 'club-a' was invalidated mid-flight (triggers call #2):
    const resB2 = await readClubScopeIdsCoalesced(mockClient, 'club-b', async () => {
      callsB += 1;
      return { data: ['club-b', 'union-2'], error: null };
    });
    expect(resB2).toEqual({ data: ['club-b', 'union-2'], error: null });
    expect(callsB).toBe(1);

    const resA2 = await readClubScopeIdsCoalesced(mockClient, 'club-a', async () => {
      callsA += 1;
      return { data: ['club-a', 'union-1-fresh'], error: null };
    });
    expect(resA2).toEqual({ data: ['club-a', 'union-1-fresh'], error: null });
    expect(callsA).toBe(2);

    // 2) privateRecordTopicAllowed fast reject, process-root isolation, and 0ms single-flight coalescing:
    let aclFetchCalls = 0;
    let aclObservedAuthority: unknown = 'unset';
    let nextGate = deferred<boolean>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        aclFetchCalls += 1;
        aclObservedAuthority = currentTournamentDataAuthority();
        const allowed = await nextGate.promise;
        return new Response(JSON.stringify(allowed), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      })
    );

    // Synchronous fast-path rejections allocate zero fetches:
    expect(await privateRecordTopicAllowed('', 'member-record:u1')).toBe(false);
    expect(await privateRecordTopicAllowed('   ', 'club-roster:c1')).toBe(false);
    expect(await privateRecordTopicAllowed('jwt-tok-1', 'invalid-prefix:123')).toBe(false);
    expect(aclFetchCalls).toBe(0);

    // Concurrent identical (token, topic) calls coalesce into 1 fetch at process root:
    const [c1, c2, c3] = await runWithTournamentDataAuthority(
      { tournamentId: TOURN_UUID, leaseGeneration: LEASE_UUID },
      async () => {
        const r1 = privateRecordTopicAllowed('jwt-tok-1', 'member-record:u1');
        const r2 = privateRecordTopicAllowed('jwt-tok-1', 'member-record:u1');
        const r3 = privateRecordTopicAllowed('jwt-tok-1', 'member-record:u1');
        nextGate.resolve(true);
        return Promise.all([r1, r2, r3]);
      }
    );
    expect([c1, c2, c3]).toEqual([true, true, true]);
    expect(aclFetchCalls).toBe(1);
    expect(aclObservedAuthority).toBeNull();

    // 0ms TTL: sequential call immediately afterward MUST fire a fresh fetch (never cached!):
    nextGate = deferred<boolean>();
    const seqPromise = privateRecordTopicAllowed('jwt-tok-1', 'member-record:u1');
    nextGate.resolve(false);
    expect(await seqPromise).toBe(false);
    expect(aclFetchCalls).toBe(2);
  });

  it('CA-E8: collapses HorseSessionRotator readDisabledGameIds + readLightningGameIds into 1 cash_games query per byTable snapshot while preserving pinned signatures', async () => {
    const rotatorSrc = readFileSync(
      join(REPO_ROOT, 'server/src/services/HorseSessionRotator.ts'),
      'utf8'
    );
    expect(rotatorSrc).toContain(
      'const disabledGameIds = await this.readDisabledGameIds(byTable);'
    );
    expect(rotatorSrc).toContain('private async readDisabledGameIds(');

    let cashGamesSelectCalls = 0;
    const allRows = [
      { id: 'cluster-disabled', enabled: false, lightning_enabled: false },
      { id: 'cluster-lightning', enabled: true, lightning_enabled: true },
      { id: 'cluster-classic', enabled: true, lightning_enabled: false },
    ];
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table !== 'cash_games') {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: (_cols: string) => ({
          in: (_col: string, ids: string[]) => {
            cashGamesSelectCalls += 1;
            const matched = allRows.filter((r) => ids.includes(r.id));
            const builder: any = {
              eq: (eqCol: 'enabled' | 'lightning_enabled', eqVal: boolean) =>
                Promise.resolve({
                  data: matched.filter((r) => r[eqCol] === eqVal),
                  error: null,
                }),
              then: (onFulfilled: any, onRejected: any) =>
                Promise.resolve({ data: matched, error: null }).then(onFulfilled, onRejected),
            };
            return builder;
          },
        }),
      } as any;
    }) as any);

    const rotator = new HorseSessionRotator(() => undefined) as any;
    const byTableSnapshot1 = new Map<string, ReadonlyArray<unknown>>([
      ['t1', [{ tables: { cluster_id: 'cluster-disabled' } }]],
      ['t2', [{ tables: { cluster_id: 'cluster-lightning' } }]],
      ['t3', [{ tables: { cluster_id: 'cluster-classic' } }]],
    ]);

    const disabled1 = await rotator.readDisabledGameIds(byTableSnapshot1);
    const lightning1 = await rotator.readLightningGameIds(byTableSnapshot1);

    expect([...disabled1]).toEqual(['cluster-disabled']);
    expect([...(lightning1 ?? [])]).toEqual(['cluster-lightning']);
    expect(cashGamesSelectCalls).toBe(1);

    // A new cycle's fresh byTable Map executes a fresh query:
    const byTableSnapshot2 = new Map<string, ReadonlyArray<unknown>>([
      ['t1', [{ tables: { cluster_id: 'cluster-lightning' } }]],
    ]);
    const disabled2 = await rotator.readDisabledGameIds(byTableSnapshot2);
    const lightning2 = await rotator.readLightningGameIds(byTableSnapshot2);
    expect([...disabled2]).toEqual([]);
    expect([...(lightning2 ?? [])]).toEqual(['cluster-lightning']);
    expect(cashGamesSelectCalls).toBe(2);
  });
});
