/**
 * WAVE 3 LIGHTNING ENGINE & TRANSPORT AUDIT HARDENING LAW (2026-12-22).
 *
 * Permanently pins every root-cause fix from the Wave 3 engine deep audit:
 *  1. Direct Lightning timeout sit-out proof: LightningTimeoutSitOutDoor passes
 *     `{ completedLightningOccupancyId: anchor.occupancyId }` into `engine.sitOut`
 *     so direct Lightning entrants do not fail with `SITOUT_HAND_REQUIRED`;
 *     LightningConsecutiveTimeouts invalidates in-flight sit-out tokens when
 *     a voluntary action arrives.
 *  2. Orphan session reaper door reads SQL's `closed` key (not only `reaped`),
 *     defers inside maintenance freeze, sequences before presence reconcile in
 *     GameServer, and runs on `onMaintenanceThaw` (and duplicate
 *     `lightningOperatorEvents.start()` is removed).
 *  3. Zero-subscriber lazy publish hygiene: `TableStateHub.clearLazyProviderIfOwner`
 *     evicts finished lazy rooms without disturbing newer hands; `hasActiveReplayWindow`
 *     preserves `<15s` solo-player mobile delta-resume; `LightningObserverProjection`
 *     always forwards `hand_history_saved` to drain `ObservedHands.finished` and
 *     freezes a static terminal snapshot on `finished()` without pinning the host.
 *  4. Per-player presence deadlines: disconnects wait the full 10s mobile
 *     handoff grace per player, while reconnects and retry backoffs use the
 *     fast 2s reconnect window (never stalling up to 80s).
 *  5. Instant freeze & thaw transitions: `onMaintenanceFreeze` / `onMaintenanceThaw`
 *     update `LightningSupervisor` cluster status synchronously (0ms lag, zero
 *     live hands dealt under stale `'paused'` banner).
 *  6. Anti-collusion constraint is live-wired through EngineWebSocketServer ->
 *     server/src/index.ts -> LightningRegistry -> LightningHosting.startHand,
 *     handles bracketed `[ipv6]:port` and full `fe80::/10` (`fe80-febf`), and
 *     clears identity metadata on last socket disconnect (zero horse flags).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LIGHTNING_PRESENCE_RECONNECT_DEBOUNCE_MS,
  LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS,
  LightningPresenceReporter,
} from '../lightning/LightningPresenceReporter.js';
import { LightningConsecutiveTimeouts } from '../lightning/LightningConsecutiveTimeouts.js';
import { executeLightningTimeoutSitOut } from './LightningTimeoutSitOutDoor.js';
import { reapOrphanedLightningSessions } from './LightningOrphanSessionDoor.js';
import { onMaintenanceFreeze, setMaintenanceFrozen } from '../maintenance/freezeState.js';
import { LightningSupervisor } from '../lightning/LightningSupervisor.js';
import { TableStateHub } from '../transport/TableStateHub.js';
import { LightningObserverProjection } from '../lightning/LightningObserverProjection.js';
import {
  isPrivateOrProxyIp,
  normalizeClientIp,
} from '../lightning/LightningCollusionConstraint.js';
import { LightningRegistry } from '../lightning/LightningRegistry.js';

describe('Wave 3 Lightning Track B engine audit hardening law', () => {
  afterEach(() => {
    setMaintenanceFrozen(false);
    vi.useRealTimers();
  });

  it('1a. passes completedLightningOccupancyId to engine.sitOut so direct Lightning entrants can be sat out after consecutive timeouts', async () => {
    const sitOut = vi.fn().mockReturnValue({ success: true });
    const result = await executeLightningTimeoutSitOut(
      {
        clusterId: 'cluster-1',
        poolSessionId: 'session-1',
        playerId: 'player-1',
        consecutiveTimeouts: 3,
      },
      {
        readAnchorSeat: async () => ({
          poolSessionId: 'session-1',
          clusterId: 'cluster-1',
          anchorTableId: 'anchor-table-1',
          seatNumber: 2,
          occupancyId: 'occ-direct-123',
        }),
        getEngine: () => ({ sitOut }),
      }
    );
    expect(result).toBe('sat_out');
    expect(sitOut).toHaveBeenCalledWith('player-1', true, {
      completedLightningOccupancyId: 'occ-direct-123',
    });
  });

  it('1b. invalidates in-flight sit-out callback when a voluntary action arrives mid-RPC', async () => {
    let resolveSitOut!: (v: 'sat_out') => void;
    const sitOutPromise = new Promise<'sat_out'>((res) => {
      resolveSitOut = res;
    });
    const handler = vi.fn(() => sitOutPromise);
    const tracker = new LightningConsecutiveTimeouts(() => handler);
    const base = { clusterId: 'c1', poolSessionId: 's1', playerId: 'p1' };

    tracker.recordTimeout({ ...base, nowMs: 1000 });
    tracker.recordTimeout({ ...base, nowMs: 2000 });
    const third = tracker.recordTimeout({ ...base, nowMs: 3000 });
    expect(third.triggered).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);

    // Voluntary action arrives BEFORE the async sit-out completes
    tracker.recordVoluntaryAction('s1');
    resolveSitOut('sat_out');
    await Promise.resolve();
    await Promise.resolve();

    // A late 'sat_out' resolution from the stale token MUST NOT mark satOut=true:
    // three new consecutive timeouts must trigger a fresh sit-out ask.
    tracker.recordTimeout({ ...base, nowMs: 4000 });
    tracker.recordTimeout({ ...base, nowMs: 5000 });
    const again = tracker.recordTimeout({ ...base, nowMs: 6000 });
    expect(again.consecutiveTimeouts).toBe(3);
    expect(again.triggered).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('2. reads SQL closed count, defers during maintenance freeze, and wires thaw + ordered boot reaping in GameServer', async () => {
    setMaintenanceFrozen(true);
    const rpcSpy = vi.fn();
    const deferred = await reapOrphanedLightningSessions('maintenance_thaw', { rpc: rpcSpy });
    expect(deferred).toEqual({ status: 'deferred', reaped: 0, skippedActive: 0 });
    expect(rpcSpy).not.toHaveBeenCalled();

    setMaintenanceFrozen(false);
    const ok = await reapOrphanedLightningSessions('engine_restart', {
      rpc: async () => ({ data: { ok: true, closed: 5 }, error: null }),
    });
    expect(ok).toEqual({ status: 'ok', reaped: 5, skippedActive: 0 });

    const gsSrc = readFileSync(join(__dirname, '../GameServer.ts'), 'utf8');
    // No duplicate lightningOperatorEvents.start()
    const startMatches = gsSrc.match(/this\.lightningOperatorEvents\.start\(\)/g) ?? [];
    expect(startMatches).toHaveLength(1);
    // Thaw hook wired + cleaned up
    expect(gsSrc).toContain("reapOrphanedLightningSessions('maintenance_thaw')");
    expect(gsSrc).toContain('this.unsubLightningOrphanThaw?.()');
    // Boot orphan reap sequenced BEFORE reconcileLightningPresence
    const reapIdx = gsSrc.indexOf("reapOrphanedLightningSessions('engine_restart').finally(");
    const reconcileIdx = gsSrc.indexOf('void reconcileLightningPresence({');
    expect(reapIdx).toBeGreaterThan(-1);
    expect(reconcileIdx).toBeGreaterThan(reapIdx);
  });

  it('3a. evicts finished lazy rooms safely via clearLazyProviderIfOwner and preserves <15s replay window', () => {
    const hub = new TableStateHub();
    const host1 = { id: 'host-1' };
    const host2 = { id: 'host-2' };

    hub.publishLazy('room-lazy', () => ({ hand_id: 'h1' }), undefined, host1);
    expect(hub.memoryStats().rooms).toBe(1);
    // Clearing with wrong owner is a no-op
    expect(hub.clearLazyProviderIfOwner('room-lazy', host2)).toBe(false);
    expect(hub.memoryStats().rooms).toBe(1);
    // Clearing with actual owner prunes the empty room completely
    expect(hub.clearLazyProviderIfOwner('room-lazy', host1)).toBe(true);
    expect(hub.memoryStats().rooms).toBe(0);

    // Short-disconnect replay window detection
    const sub = {
      id: 'sub-1',
      userId: 'u1',
      readyState: 1,
      bufferedAmount: 0,
      send: vi.fn(),
    };
    hub.publish('room-replay', { hand_id: 'h2', stage: 'preflop' });
    hub.subscribe('room-replay', sub);
    expect(hub.hasActiveReplayWindow('room-replay')).toBe(false);
    hub.unsubscribe('room-replay', sub);
    expect(hub.hasActiveReplayWindow('room-replay')).toBe(true);
  });

  it('3b. forwards hand_history_saved when last observer leaves and freezes static terminal snapshot on finished()', () => {
    const hub = new TableStateHub();
    const projection = new LightningObserverProjection(hub, () => ['anchor-drain']);
    const host = {
      clusterId: 'cluster-drain',
      terminalPublicSnapshot: () => ({ hand_id: 'h-final', stage: 'showdown' }),
    };

    const sub = {
      id: 'obs-1',
      userId: 'u-obs',
      readyState: 1,
      bufferedAmount: 0,
      send: vi.fn(),
    };
    hub.subscribe('anchor-drain', sub);
    projection.started(host);
    projection.state(host, { hand_id: 'h-live', stage: 'river' });
    projection.event(host, { type: 'hand_started', hand_number: 42 });
    projection.event(host, { type: 'hand_complete', hand_number: 42 });
    // Last viewer leaves BEFORE hand_history_saved arrives
    hub.unsubscribe('anchor-drain', sub);
    expect(hub.memoryStats().observedFinished).toBe(1);

    // hand_history_saved MUST still reach hub so ObservedHands.finished drains to 0
    projection.event(host, { type: 'hand_history_saved', hand_number: 42, hand_id: 'arch-42' });
    expect(hub.memoryStats().observedFinished).toBe(0);

    // After finished(), a late viewer receives the frozen terminal snapshot without calling live builder
    const liveBuilder = vi.fn(() => {
      throw new Error('live host builder must not be invoked after finished()');
    });
    projection.stateLazy(host, liveBuilder);
    projection.finished(host);

    const lateMsgs: Array<Record<string, unknown>> = [];
    hub.subscribe('anchor-drain', {
      id: 'obs-late',
      userId: 'u-obs-2',
      readyState: 1,
      bufferedAmount: 0,
      send: (raw) => lateMsgs.push(JSON.parse(raw)),
    });
    expect(liveBuilder).not.toHaveBeenCalled();
    expect((lateMsgs[0]?.state as Record<string, unknown>)?.hand_id).toBe('h-final');
  });

  it('4. enforces per-player disconnect deadlines (10s) and fast reconnect debounce (2s)', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
    expect(LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS).toBe(10_000);
    expect(LIGHTNING_PRESENCE_RECONNECT_DEBOUNCE_MS).toBe(2_000);

    const sent: Array<{ clusterId: string; disconnected: string[]; reconnected: string[] }> = [];
    const reporter = new LightningPresenceReporter({
      debounceMs: 10_000,
      reconnectDebounceMs: 2_000,
      rpc: async (_fn, args) => {
        sent.push({
          clusterId: String(args.p_cluster_id),
          disconnected: args.p_disconnected as string[],
          reconnected: args.p_reconnected as string[],
        });
        return { data: { ok: true }, error: null };
      },
      logger: { log() {}, warn() {}, error() {} },
    });

    const clusterId = '11111111-1111-4111-8111-111111111111';
    const p1 = '22222222-2222-4222-8222-222222222221';
    const p2 = '22222222-2222-4222-8222-222222222222';
    const p3 = '22222222-2222-4222-8222-222222222223';

    // p1 disconnects at t=0
    reporter.disconnected(clusterId, p1);
    await vi.advanceTimersByTimeAsync(9_000);
    // p2 disconnects at t=9s — MUST NOT prematurely flush at t=10s!
    reporter.disconnected(clusterId, p2);
    await vi.advanceTimersByTimeAsync(1_000);
    // At t=10s, ONLY p1 is due; p2 still has 9s of mobile handoff grace remaining
    expect(sent).toHaveLength(1);
    expect(sent[0].disconnected).toEqual([p1]);

    // p3 reconnects at t=10s — MUST flush in 2s (not 10s!)
    reporter.reconnected(clusterId, p3);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toHaveLength(2);
    expect(sent[1].reconnected).toEqual([p3]);
    expect(sent[1].disconnected).toEqual([]);

    // At t=19s (7s later), p2's full 10s grace expires and flushes
    await vi.advanceTimersByTimeAsync(7_000);
    expect(sent).toHaveLength(3);
    expect(sent[2].disconnected).toEqual([p2]);

    await reporter.stop();
  });

  it('5. propagates maintenance freeze and thaw synchronously to LightningSupervisor with 0ms lag', async () => {
    const freezeEvents: boolean[] = [];
    const unsubFreeze = onMaintenanceFreeze(() => freezeEvents.push(true));

    const statuses: Array<[string, string | null]> = [];
    const fakeWorker = {
      currentConfig: {
        matcherVersion: null,
        workerMode: 'form' as const,
        passIntervalMs: 1000,
        keepaliveIntervalMs: 5000,
        maxHandsPerPass: 6,
        dealWindowMs: 600_000,
        autoRebuy: {
          enabled: false,
          triggerBb: 0,
          targetBb: 0,
          cooldownMs: 0,
          maxPerSession: 0,
          failurePauseCount: 0,
        },
      },
      currentHold: null,
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
      updateConfig: vi.fn(),
      setHold: vi.fn(),
      setDraining: vi.fn(),
      wake: vi.fn(),
      noteIdle: vi.fn(),
    };
    const clusterUuid = '33333333-3333-4333-8333-333333333333';
    const sup = new LightningSupervisor({
      presenceSource: () => [],
      discover: async () => [clusterUuid],
      rpc: async () => ({
        data: { worker_mode: 'form', pass_interval_ms: 1000, keepalive_interval_ms: 5000 },
        error: null,
      }),
      createWorker: () => fakeWorker as never,
      clusterStatus: (clusterId, status) => statuses.push([clusterId, status]),
      logger: { log() {}, warn() {}, error() {} },
    });

    sup.start();
    await sup.reconcile();

    // Freeze triggers synchronously BEFORE any reconcile tick runs
    setMaintenanceFrozen(true);
    expect(freezeEvents).toEqual([true]);
    expect(statuses).toContainEqual([clusterUuid, 'paused']);

    // Thaw clears paused synchronously BEFORE any reconcile tick runs
    setMaintenanceFrozen(false);
    expect(statuses[statuses.length - 1]).toEqual([clusterUuid, null]);

    unsubFreeze();
    await sup.stop();
  });

  it('6. handles bracketed IPv6 + full fe80::/10 and live-wires collusion audit through LightningRegistry', async () => {
    expect(normalizeClientIp('[2001:db8::1]:54321')).toBe('2001:db8::1');
    expect(normalizeClientIp('[::ffff:203.0.113.5]:443')).toBe('203.0.113.5');
    expect(isPrivateOrProxyIp('fe80::1')).toBe(true);
    expect(isPrivateOrProxyIp('fe9f::1')).toBe(true);
    expect(isPrivateOrProxyIp('feaf::1')).toBe(true);
    expect(isPrivateOrProxyIp('febf::1')).toBe(true);
    expect(isPrivateOrProxyIp('2001:db8::1')).toBe(false);

    const clusterId = '44444444-4444-4444-8444-444444444444';
    const r1 = '55555555-5555-4555-8555-555555555551';
    const r2 = '55555555-5555-4555-8555-555555555552';
    const u1 = '66666666-6666-4666-8666-666666666661';
    const u2 = '66666666-6666-4666-8666-666666666662';

    const registry = new LightningRegistry({
      viewAccess: async () => true,
      roomOwner: async (roomId) => ({
        playerId: roomId === r1 ? u1 : u2,
        clusterId,
      }),
    });

    await registry.authorize(r1, u1);
    await registry.authorize(r2, u2);
    registry.connect(r1, u1, 'desktop', { clientIp: '203.0.113.99', deviceFingerprint: null });
    registry.connect(r2, u2, 'desktop', {
      clientIp: '[::ffff:203.0.113.99]:443',
      deviceFingerprint: null,
    });

    expect(registry.checkFormedHandCollusion({ clusterId, players: [u1, u2] })).toEqual([[u1, u2]]);

    // Disconnect clears identity metadata immediately so stale IPs never trigger false positives
    registry.disconnect(r2, u2);
    expect(registry.checkFormedHandCollusion({ clusterId, players: [u1, u2] })).toEqual([]);
  });
});
