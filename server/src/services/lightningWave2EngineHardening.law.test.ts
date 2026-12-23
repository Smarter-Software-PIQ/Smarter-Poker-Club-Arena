/**
 * WAVE 2 LIGHTNING ENGINE & MATCHER HARDENING LAW (2026-12-22).
 *
 * Permanently hardens every Track B Wave 2 engine fix:
 *  1. Zero-subscriber quiet-hour hands skip eager projectLiveHandState /
 *     emitEvent work via publishLazy, while late-joining observers and room
 *     subscribers still receive an immediate fresh SNAPSHOT on demand.
 *  2. Presence debounce grace is 10,000 ms to absorb mobile Wi-Fi <-> 5G
 *     handoffs without premature disconnect stamps or RPC churn.
 *  3. LightningSupervisor broadcasts 'paused' status to active Lightning
 *     clusters when maintenance freeze engages and clears it on thaw.
 *  4. Post-restart orphan pool session reaper door invokes
 *     fn_ca_lightning_reap_orphaned_sessions cleanly and fails closed quietly
 *     if the RPC is absent during a deploy window.
 *  5. Player-agnostic anti-collusion constraint rejects shared public IPs and
 *     shared device fingerprints while explicitly excluding loopback/RFC1918/
 *     Docker/CGNAT proxy IPs (zero horse flags, zero risk scores).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS } from '../lightning/LightningPresenceReporter.js';
import { LightningObserverProjection } from '../lightning/LightningObserverProjection.js';
import { LightningSupervisor } from '../lightning/LightningSupervisor.js';
import { TableStateHub } from '../transport/TableStateHub.js';
import { reapOrphanedLightningSessions } from './LightningOrphanSessionDoor.js';
import {
  findCollusionConflicts,
  isCollusionLinkedPair,
  isPrivateOrProxyIp,
  selectCollusionSafeGroup,
} from '../lightning/LightningCollusionConstraint.js';

describe('Wave 2 Lightning Track B engine hardening law', () => {
  it('uses a 10s presence report debounce to absorb mobile Wi-Fi/5G handoffs', () => {
    expect(LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS).toBe(10_000);
  });

  it('defers observer projection via publishLazy when zero viewers are attached and delivers fresh snapshot on late join', () => {
    const hub = new TableStateHub();
    const projection = new LightningObserverProjection(hub, () => ['anchor-1']);
    const host = { clusterId: 'cluster-1' };
    const buildState = vi.fn(() => ({ hand_id: 'hand-lazy-1', stage: 'flop' }));

    // No subscribers yet: stateLazy registers lazy provider without building state
    projection.stateLazy(host, buildState);
    expect(buildState).not.toHaveBeenCalled();

    // Events emitted with zero subscribers do not blow up or allocate broadcast frames
    const emitSpy = vi.spyOn(hub, 'emitEvent');
    projection.event(host, { type: 'player_action', hand_id: 'hand-lazy-1' });
    expect(emitSpy).not.toHaveBeenCalled();

    // Late viewer joins: TableStateHub invokes lazy provider and delivers SNAPSHOT
    const messages: Array<Record<string, unknown>> = [];
    hub.subscribe('anchor-1', {
      id: 'viewer-late-1',
      userId: 'observer-1',
      readyState: 1,
      bufferedAmount: 0,
      send: (raw: string) => messages.push(JSON.parse(raw)),
    });
    expect(buildState).toHaveBeenCalledTimes(1);
    expect(messages[0]?.type).toBe('SNAPSHOT');
    expect((messages[0]?.state as Record<string, unknown>)?.hand_id).toBe('hand-lazy-1');
  });

  it('broadcasts paused status to active Lightning clusters when maintenance freeze engages', async () => {
    let frozen = false;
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
    const clusterUuid = '11111111-1111-4111-8111-111111111111';
    const sup = new LightningSupervisor({
      presenceSource: () => [],
      discover: async () => [clusterUuid],
      rpc: async () => ({
        data: { worker_mode: 'form', pass_interval_ms: 1000, keepalive_interval_ms: 5000 },
        error: null,
      }),
      frozen: () => frozen,
      createWorker: () => fakeWorker as never,
      clusterStatus: (clusterId, status) => statuses.push([clusterId, status]),
      logger: { log() {}, warn() {}, error() {} },
    });

    sup.start();
    await sup.reconcile();
    expect(fakeWorker.start).toHaveBeenCalledTimes(1);

    frozen = true;
    await sup.reconcile();
    expect(statuses).toContainEqual([clusterUuid, 'paused']);

    frozen = false;
    await sup.reconcile();
    expect(statuses[statuses.length - 1]).toEqual([clusterUuid, null]);
    await sup.stop();
  });

  it('reaps orphaned pool sessions cleanly and fails closed quietly when RPC is missing', async () => {
    const ok = await reapOrphanedLightningSessions('engine_restart', {
      rpc: async (fn, args) => {
        expect(fn).toBe('fn_ca_lightning_reap_orphaned_sessions');
        expect(args).toEqual({ p_reason: 'engine_restart' });
        return { data: { ok: true, closed: 3, skipped_active: 12 }, error: null };
      },
    });
    expect(ok).toEqual({ status: 'ok', reaped: 3, skippedActive: 12 });

    const missing = await reapOrphanedLightningSessions('engine_restart', {
      rpc: async () => ({
        data: null,
        error: { code: '42883', message: 'function does not exist' },
      }),
    });
    expect(missing).toEqual({ status: 'unavailable', reaped: 0, skippedActive: 0 });
  });

  it('rejects shared public IPs and shared device fingerprints while exempting loopback and private proxy IPs', () => {
    expect(isPrivateOrProxyIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrProxyIp('::1')).toBe(true);
    expect(isPrivateOrProxyIp('10.0.1.5')).toBe(true);
    expect(isPrivateOrProxyIp('172.17.0.2')).toBe(true);
    expect(isPrivateOrProxyIp('192.168.1.44')).toBe(true);
    expect(isPrivateOrProxyIp('100.64.12.9')).toBe(true);
    expect(isPrivateOrProxyIp('203.0.113.45')).toBe(false);

    // Same public IP => linked
    expect(
      isCollusionLinkedPair(
        { playerId: 'p1', clientIp: '203.0.113.45' },
        { playerId: 'p2', clientIp: '::ffff:203.0.113.45' }
      )
    ).toBe(true);

    // Same loopback / Docker IP => NOT linked (proxy-safe)
    expect(
      isCollusionLinkedPair(
        { playerId: 'p1', clientIp: '127.0.0.1' },
        { playerId: 'p2', clientIp: '127.0.0.1' }
      )
    ).toBe(false);
    expect(
      isCollusionLinkedPair(
        { playerId: 'p1', clientIp: '172.17.0.1' },
        { playerId: 'p2', clientIp: '172.17.0.1' }
      )
    ).toBe(false);

    // Same device fingerprint => linked even across different IPs
    expect(
      isCollusionLinkedPair(
        { playerId: 'p1', clientIp: '203.0.113.10', deviceFingerprint: 'dev-abc-123456' },
        { playerId: 'p2', clientIp: '198.51.100.99', deviceFingerprint: 'DEV-ABC-123456' }
      )
    ).toBe(true);

    const safe = selectCollusionSafeGroup(
      [
        { playerId: 'p1', clientIp: '203.0.113.45' },
        { playerId: 'p2', clientIp: '203.0.113.45' },
        { playerId: 'p3', clientIp: '198.51.100.12' },
        { playerId: 'p4', clientIp: '127.0.0.1' },
        { playerId: 'p5', clientIp: '127.0.0.1' },
      ],
      6
    );
    expect(safe.map((p) => p.playerId)).toEqual(['p1', 'p3', 'p4', 'p5']);
    expect(findCollusionConflicts(safe)).toEqual([]);
  });

  it('wires publishLazy in LightningHandHost and post-boot orphan reaper in GameServer without touching horse flags', () => {
    const hostSrc = readFileSync(join(__dirname, '../lightning/LightningHandHost.ts'), 'utf8');
    expect(hostSrc).toContain('publishLazy');
    expect(hostSrc).toContain('onPublicStateLazy');

    const gsSrc = readFileSync(join(__dirname, '../GameServer.ts'), 'utf8');
    expect(gsSrc).toContain("reapOrphanedLightningSessions('engine_restart')");

    const collSrc = readFileSync(
      join(__dirname, '../lightning/LightningCollusionConstraint.ts'),
      'utf8'
    );
    expect(collSrc).not.toMatch(/\bisHorse\b|\bis_horse\b|\bhorse_id\b/i);
  });
});
