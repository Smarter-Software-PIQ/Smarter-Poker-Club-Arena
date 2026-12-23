/**
 * Wave 4 Lightning Engine, Transport, Presence & Fleet Audit Hardening Law Tests.
 *
 * Permanently guards all 14 root-cause fixes from the Wave 4 deep engine audit:
 *   1. WS socket refcount leak on duplicate connect + single notifyDisconnectIfLast ({ lastSocket: true })
 *   2. Discretionary wantsTableChange never bypasses Prime Time floor/spacing (certain: false)
 *   3. Taper stand-down removes horse-only tapering games (<12) from starter priority & seatVacated refill
 *   4. Unsubscribed LightningHandHost idle/fold frames + pruned/ended room hub reclamation (dropTable)
 *   5. Bounded LightningClusterWorker knownPoolPlayers TTL pruning (prevents unbounded p_disconnected[])
 *   6. LightningConsecutiveTimeouts resetPlayer on "I'm Back", resetCluster on stop, sitOutAndWait door
 *   7. Taper candidate loop skips horses owing hands / big-pot-orbit so order[1..5] can depart cleanly
 *   8. LightningSupervisor keeps already-running worker alive on transient fn_lightning_config error
 *   9. LightningTimeBankLedger.forget() on session close, cluster abort cleanup & 30m depleted refresh
 *  10. LightningObserverProjection.finished() clears anchors removed mid-hand from observersOf()
 *  11. LightningPresence ignores disconnected/away rooms' stale platform; disconnect clears platform
 *  12. LightningPoolVpipJudge 10-minute retry cooldown after MAX_EVICT_ATTEMPTS
 *  13. GameServer wires onCollusionConflict to reportError telemetry
 *  14. LightningBankTheWinDoor defers ('not_ready') during maintenance freeze without burning attempts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LightningRegistry, LightningHosting } from '../lightning/LightningRegistry.js';
import { LightningPresence } from '../lightning/LightningPresence.js';
import { LightningObserverProjection } from '../lightning/LightningObserverProjection.js';
import { LightningSupervisor } from '../lightning/LightningSupervisor.js';
import {
  LightningClusterWorker,
  LIGHTNING_KNOWN_POOL_PLAYER_TTL_MS,
} from '../lightning/LightningClusterWorker.js';
import { LightningTimeBankLedger } from '../lightning/LightningHandHost.js';
import {
  LightningConsecutiveTimeouts,
  lightningConsecutiveTimeouts,
} from '../lightning/LightningConsecutiveTimeouts.js';
import { executeLightningTimeoutSitOut } from './LightningTimeoutSitOutDoor.js';
import {
  LightningPoolVpipJudge,
  LIGHTNING_POOL_VPIP_MAX_EVICT_ATTEMPTS,
  LIGHTNING_POOL_VPIP_RETRY_COOLDOWN_MS,
} from '../lightning/LightningPoolVpipJudge.js';
import {
  LIGHTNING_HUMAN_REBOOST_TARGET,
  applyLightningTaperStandDown,
  lightningEffectiveSeededAndTargets,
} from './HorseUnionCashPlan.js';

const CLUSTER = '57ca90e4-815e-4081-a5d2-1f10522d95c7';
const CLUSTER_B = 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5';
const ROOM_1 = '11111111-1111-4111-8111-111111111111';
const USER_1 = '22222222-2222-4222-8222-222222222222';
const USER_2 = '33333333-3333-4333-8333-333333333333';
const ANCHOR_1 = '44444444-4444-4444-8444-444444444444';
const HAND_1 = '55555555-5555-4555-8555-555555555555';
const INST_1 = '66666666-6666-4666-8666-666666666666';

const SERVER_SRC = resolve(__dirname, '..');

describe('Wave 4 Lightning Engine, Transport, Presence & Fleet Hardening', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
    lightningConsecutiveTimeouts.resetAll();
  });

  afterEach(() => {
    lightningConsecutiveTimeouts.resetAll();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1 & 11: lastSocket disconnect zeroes duplicate socket refcounts, clears stale platform, and invokes roomPruner', async () => {
    const reported: Array<{ kind: string; clusterId: string; userId: string }> = [];
    const pruned: string[] = [];
    const registry = new LightningRegistry({
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: USER_1, clusterId: CLUSTER }),
      presenceReport: {
        disconnected: (clusterId, userId) =>
          reported.push({ kind: 'disconnected', clusterId, userId }),
        reconnected: (clusterId, userId) =>
          reported.push({ kind: 'reconnected', clusterId, userId }),
      },
    });
    registry.setRoomPruner((roomId) => pruned.push(roomId));
    await registry.authorize(ROOM_1, USER_1);

    // Simulate duplicate subscribe (2 tabs) where ws transport only emits one notifyDisconnectIfLast.
    registry.connect(ROOM_1, USER_1, 'mobile');
    registry.connect(ROOM_1, USER_1, 'mobile');
    expect(registry.isConnected(USER_1, ROOM_1)).toBe(true);

    registry.disconnect(ROOM_1, USER_1, { lastSocket: true });
    expect(registry.isConnected(USER_1, ROOM_1)).toBe(false);
    expect(reported.some((r) => r.kind === 'disconnected' && r.userId === USER_1)).toBe(true);
    expect(pruned).toEqual([ROOM_1]);

    // Presence snapshot ignores disconnected rooms' stale platforms.
    const presence = new LightningPresence(() => [
      {
        tableId: ROOM_1,
        clusterId: CLUSTER,
        players: [
          { userId: USER_1, presence: 'disconnected', platform: 'mobile' },
          { userId: USER_2, presence: 'connected', platform: 'desktop' },
        ],
      },
    ]);
    const snap = presence.snapshot(CLUSTER);
    expect(snap.platforms[USER_1]).toBeUndefined();
    expect(snap.platforms[USER_2]).toBe('desktop');
  });

  it('4 & 9: LightningHosting wires dropTable + timeBank eviction on ended room and clears timeBanks on abortCluster', async () => {
    const dropped: string[] = [];
    let allowView = true;
    const registry = new LightningRegistry({
      viewAccess: async () => allowView,
      roomOwner: async () => ({ playerId: USER_1, clusterId: CLUSTER }),
      clusterMode: async () => 'lightning',
    });
    const hub = {
      publish: vi.fn(),
      emitEvent: vi.fn(),
      sendToUser: vi.fn(() => 1),
      dropTable: (tableId: string) => dropped.push(tableId),
    };
    const hosting = new LightningHosting({
      registry,
      backend: {} as never,
      hub,
      leaseFor: () => null,
    });
    const ledger = new LightningTimeBankLedger({
      timeBankAllowance: async () =>
        new Map([[USER_1, { extraSeconds: 0, unlimitedActivations: false }]]),
      consumeTimeBank: async () => undefined,
      durableTimeBanks: async () => new Map(),
    });
    await ledger.ensure([USER_1]);
    expect(ledger.get(USER_1)).not.toBeNull();
    // Attach ledger to hosting internals to prove ended-room eviction & abortCluster cleanup.
    (hosting as unknown as { timeBanks: Map<string, LightningTimeBankLedger> }).timeBanks.set(
      CLUSTER,
      ledger
    );

    await registry.authorize(ROOM_1, USER_1);
    registry.connect(ROOM_1, USER_1);
    allowView = false;
    const closed = await registry.sweepEndedRooms();
    expect(closed).toBe(1);
    expect(dropped).toContain(ROOM_1);
    expect(ledger.get(USER_1)).toBeNull();

    await ledger.ensure([USER_1]);
    await hosting.abortCluster(CLUSTER, 'test');
    expect(
      (hosting as unknown as { timeBanks: Map<string, LightningTimeBankLedger> }).timeBanks.has(
        CLUSTER
      )
    ).toBe(false);
  });

  it('9b: LightningTimeBankLedger refreshes depleted entries after DEPLETED_REFRESH_MS without refilling base seconds', async () => {
    let nowMs = Date.now();
    let extraSeconds = 0;
    const ledger = new LightningTimeBankLedger(
      {
        timeBankAllowance: async () =>
          new Map([[USER_1, { extraSeconds, unlimitedActivations: false }]]),
        consumeTimeBank: async () => undefined,
        durableTimeBanks: async () => new Map(),
      },
      CLUSTER,
      async () => {},
      undefined,
      () => nowMs
    );
    await ledger.ensure([USER_1]);
    expect(ledger.get(USER_1)?.remainingSeconds).toBe(40);
    // Spend all 40 base seconds.
    await ledger.record(USER_1, 0, 0, HAND_1);
    expect(ledger.get(USER_1)?.remainingSeconds).toBe(0);

    // Before TTL: no refresh even if extraSeconds increased.
    extraSeconds = 60;
    nowMs += LightningTimeBankLedger.DEPLETED_REFRESH_MS - 1_000;
    await ledger.ensure([USER_1]);
    expect(ledger.get(USER_1)?.remainingSeconds).toBe(0);

    // After TTL: picks up ONLY the newly purchased 60s (never refills free 40s base).
    nowMs += 2_000;
    await ledger.ensure([USER_1]);
    expect(ledger.get(USER_1)?.remainingSeconds).toBe(60);
    expect(ledger.forget(USER_1)).toBe(true);
    expect(ledger.size).toBe(0);
  });

  it('5: LightningClusterWorker prunes knownPoolPlayers absent for > LIGHTNING_KNOWN_POOL_PLAYER_TTL_MS', async () => {
    let nowMs = Date.now();
    let connectedNow: string[] = [USER_1, USER_2];
    const sentDisconnected: string[][] = [];
    const worker = new LightningClusterWorker(
      CLUSTER,
      {
        workerMode: 'form',
        passIntervalMs: 1_000,
        maxHandsPerPass: 2,
        keepaliveIntervalMs: 10_000,
        dealWindowMs: 5_000,
      } as never,
      {
        rpc: async (_name, args) => {
          sentDisconnected.push([...((args?.p_disconnected as string[] | undefined) ?? [])]);
          return { data: { ok: true, hands: [] }, error: null };
        },
        presence: new LightningPresence(() => [
          {
            tableId: ROOM_1,
            clusterId: CLUSTER,
            players: connectedNow.map((userId) => ({ userId, presence: 'connected' as const })),
          },
        ]),
        now: () => new Date(nowMs),
        startHand: vi.fn(),
        holdsFrontTableLease: async () => true,
      }
    );

    // Pass 1: both USER_1 and USER_2 connected -> remembered.
    await worker.pass();
    expect(sentDisconnected.at(-1)).toEqual([]);

    // Pass 2 (+1 min): USER_2 gone -> included in p_disconnected while inside TTL.
    connectedNow = [USER_1];
    nowMs += 60_000;
    await worker.pass();
    expect(sentDisconnected.at(-1)).toEqual([USER_2]);

    // Pass 3 (+11 min): USER_2 pruned past TTL -> no longer bloats p_disconnected.
    nowMs += LIGHTNING_KNOWN_POOL_PLAYER_TTL_MS + 1_000;
    await worker.pass();
    expect(sentDisconnected.at(-1)).toEqual([]);
  });

  it('6: LightningConsecutiveTimeouts resets on resetPlayer ("I\'m Back") and sit-out door awaits sitOutAndWait', async () => {
    const tracker = new LightningConsecutiveTimeouts(() => async () => 'sat_out' as const);
    tracker.recordTimeout({ clusterId: CLUSTER, poolSessionId: ROOM_1, playerId: USER_1 });
    tracker.recordTimeout({ clusterId: CLUSTER, poolSessionId: ROOM_1, playerId: USER_1 });
    const third = tracker.recordTimeout({
      clusterId: CLUSTER,
      poolSessionId: ROOM_1,
      playerId: USER_1,
    });
    expect(third.triggered).toBe(true);
    await Promise.resolve();

    // Player clicks "I'm Back" without taking an in-hand action -> resetPlayer clears latched satOut.
    tracker.resetPlayer(CLUSTER, USER_1);
    expect(tracker.streakFor(ROOM_1)).toBe(0);

    // Sit-out door awaits sitOutAndWait when available (confirming DB persistence).
    const sitOutAndWait = vi.fn(async () => ({ success: true }));
    const sitOut = vi.fn(() => ({ success: true }));
    const outcome = await executeLightningTimeoutSitOut(
      { clusterId: CLUSTER, poolSessionId: ROOM_1, playerId: USER_1, consecutiveTimeouts: 3 },
      {
        getEngine: () => ({ sitOutAndWait, sitOut }),
        readAnchorSeat: async () => ({
          anchorTableId: ANCHOR_1,
          clusterId: CLUSTER,
          seatNumber: 2,
          occupancyId: 'occ-1',
        }),
        frozen: () => false,
      }
    );
    expect(outcome).toBe('sat_out');
    expect(sitOutAndWait).toHaveBeenCalledOnce();
    expect(sitOut).not.toHaveBeenCalled();
  });

  it('8: LightningSupervisor preserves an already-running worker on transient fn_lightning_config error and resets consecutive timeouts on stop', async () => {
    let configFails = false;
    let clusters: string[] = [CLUSTER];
    const abortCluster = vi.fn(async () => {});
    const sup = new LightningSupervisor({
      presenceSource: () => [],
      discover: async () => clusters,
      rpc: async () =>
        configFails
          ? { data: null, error: new Error('503 transient') }
          : { data: { worker_mode: 'shadow', pass_interval_ms: 2_000 }, error: null },
      hosting: { abortCluster, abortAll: vi.fn(async () => {}) } as never,
      frozen: () => false,
    });
    sup.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sup.activeClusters()).toEqual([CLUSTER]);

    // Seed a consecutive-timeout streak on this cluster.
    lightningConsecutiveTimeouts.recordTimeout({
      clusterId: CLUSTER,
      poolSessionId: ROOM_1,
      playerId: USER_1,
    });
    expect(lightningConsecutiveTimeouts.streakFor(ROOM_1)).toBe(1);

    // Transient RPC error must NOT stop the running worker or void live hands.
    configFails = true;
    await sup.reconcile();
    expect(sup.activeClusters()).toEqual([CLUSTER]);
    expect(abortCluster).not.toHaveBeenCalled();

    // Explicit removal from discovery stops the worker and clears consecutive timeouts.
    clusters = [];
    await sup.reconcile();
    expect(sup.activeClusters()).toEqual([]);
    expect(lightningConsecutiveTimeouts.streakFor(ROOM_1)).toBe(0);
    await sup.stop();
  });

  it('10: LightningObserverProjection.finished() clears selected anchors removed mid-hand', () => {
    let activeAnchors = [ANCHOR_1];
    const cleared: string[] = [];
    const hub = {
      publish: vi.fn(),
      publishLazy: vi.fn(),
      emitEvent: vi.fn(),
      claimPublicProjection: vi.fn(),
      hasSubscribers: () => false,
      clearLazyProviderIfOwner: vi.fn((tableId: string) => {
        cleared.push(tableId);
        return true;
      }),
    };
    const projection = new LightningObserverProjection(hub as never, () => activeAnchors);
    const host = { instanceId: INST_1, clusterId: CLUSTER };
    projection.started(host);
    expect(
      (projection as unknown as { selected: Map<string, unknown> }).selected.get(ANCHOR_1)
    ).toBe(host);

    // Anchor disappears from observersOf(clusterId) mid-hand.
    activeAnchors = [];
    projection.finished(host);
    expect(
      (projection as unknown as { selected: Map<string, unknown> }).selected.has(ANCHOR_1)
    ).toBe(false);
    expect(cleared).toContain(ANCHOR_1);
  });

  it('12: LightningPoolVpipJudge resets evictAttempts after LIGHTNING_POOL_VPIP_RETRY_COOLDOWN_MS', async () => {
    let nowMs = Date.now();
    let shouldFail = true;
    const judge = new LightningPoolVpipJudge({
      enabled: () => true,
      now: () => nowMs,
      evictHandler: async () => (shouldFail ? 'failed' : 'evicted'),
    });
    // Trigger warning + eviction (20 eligible 0%-VPIP hands).
    for (let h = 1; h <= 20; h++) {
      judge.recordHand({
        clusterId: CLUSTER,
        poolSessionId: ROOM_1,
        playerId: USER_1,
        handNumber: h,
        hadOpportunity: true,
        entered: false,
        policy: { floorPct: 25, windowHands: 30, graceHands: 10 },
      });
    }
    const req = {
      clusterId: CLUSTER,
      hostTableId: ANCHOR_1,
      poolSessionId: ROOM_1,
      playerId: USER_1,
      vpip: 0,
      required: 25,
      hands: 20,
      windowHands: 30,
      graceHands: 10,
    };
    for (let i = 0; i < LIGHTNING_POOL_VPIP_MAX_EVICT_ATTEMPTS; i++) {
      expect(await judge.requestEviction(req)).toBe('failed');
    }
    expect(await judge.requestEviction(req)).toBe('exhausted');

    // Past cooldown: eviction retries cleanly and succeeds.
    shouldFail = false;
    nowMs += LIGHTNING_POOL_VPIP_RETRY_COOLDOWN_MS + 1_000;
    expect(await judge.requestEviction(req)).toBe('evicted');
  });

  it('3: applyLightningTaperStandDown drops horse-only tapering games while preserving human-occupied games', () => {
    const effective = lightningEffectiveSeededAndTargets(
      new Set([CLUSTER, CLUSTER_B]),
      new Map([
        [CLUSTER, 8],
        [CLUSTER_B, 8],
      ]),
      new Set([CLUSTER_B])
    );
    const stoodDown = applyLightningTaperStandDown(
      effective,
      new Set([CLUSTER, CLUSTER_B]),
      new Set([CLUSTER_B])
    );
    expect(stoodDown.seeded.has(CLUSTER)).toBe(false);
    expect(stoodDown.targets.has(CLUSTER)).toBe(false);
    expect(stoodDown.seeded.has(CLUSTER_B)).toBe(true);
    expect(stoodDown.targets.get(CLUSTER_B)).toBe(LIGHTNING_HUMAN_REBOOST_TARGET);
  });

  it('2, 7, 13, 14: source wiring invariants stay intact across index, sitout, rotator, fleet, GameServer, HandHost & BankTheWinDoor', () => {
    const indexSrc = readFileSync(resolve(SERVER_SRC, 'index.ts'), 'utf8');
    expect(indexSrc).toContain('lightningRooms.disconnect(tableId, userId, { lastSocket: true })');

    const sitoutSrc = readFileSync(resolve(SERVER_SRC, 'handlers/sitout.ts'), 'utf8');
    expect(sitoutSrc).toContain('lightningConsecutiveTimeouts.resetPlayer');

    const rotatorSrc = readFileSync(resolve(SERVER_SRC, 'services/HorseSessionRotator.ts'), 'utf8');
    expect(rotatorSrc).toMatch(/wantsTableChange\([\s\S]{0,260}best = \{ seat, p: 1 \};/);
    expect(rotatorSrc).toContain('const certainDeparture = best?.p === Number.POSITIVE_INFINITY;');
    expect(rotatorSrc).toMatch(
      /if\s*\(\s*marathonLightning\s*\|\|\s*\(lightningTaperHere\s*&&\s*!shiftChangedHere\)\s*\)\s*\{\s*if\s*\(\s*!this\.owesHands/
    );

    const fleetSrc = readFileSync(resolve(SERVER_SRC, 'services/HorseFleetManager.ts'), 'utf8');
    expect(fleetSrc).toContain('applyLightningTaperStandDown(');
    expect(fleetSrc).toContain('!this.lightningTaperingGames.has(gameId)');

    const gameServerSrc = readFileSync(resolve(SERVER_SRC, 'GameServer.ts'), 'utf8');
    expect(gameServerSrc).toContain('onCollusionConflict:');
    expect(gameServerSrc).toContain("'LightningHosting.collusion_conflict'");

    const hostSrc = readFileSync(resolve(SERVER_SRC, 'lightning/LightningHandHost.ts'), 'utf8');
    expect(hostSrc).toContain("typeof this.deps.hub.hasSubscribers === 'function'");

    const bankSrc = readFileSync(
      resolve(SERVER_SRC, 'services/LightningBankTheWinDoor.ts'),
      'utf8'
    );
    expect(bankSrc).toContain("if (isMaintenanceFrozen()) return settle('not_ready');");
  });
});
