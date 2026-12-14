/**
 * `POST /away` FOR LIGHTNING ROOMS (2026-12-13).
 *
 * When a browser tab on a Lightning room (`pool_session_id`) fires `pagehide`
 * via `sendAwayBeacon` (`POST /away`), `gameServer.getTableEngine(tableId)`
 * returns null because the room is not a physical table. `handleAway` delegates
 * to `lightningRegistry.notifyRoomAway(tableId, auth.userId)`:
 *
 *   - ownership is strictly checked against the JWT's `auth.userId` (never body fields);
 *   - another user's Lightning room returns `{ success: true, tracked: false }` with zero side effects;
 *   - an owned room triggers immediate Lightning disconnect reporting into `LightningPresenceReporter`
 *     UNLESS the player still holds another active socket (a second socket on the room, another
 *     room socket in the same Cluster, or a live anchor socket — fail-closed if anchor presence throws);
 *   - unknown IDs answer `{ success: true, tracked: false }` without touching the database.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw new Error('unexpected supabase.from in awayLightning test');
    }),
    rpc: vi.fn(() => {
      throw new Error('unexpected supabase.rpc in awayLightning test');
    }),
  },
}));

const { authenticateRequest } = await import('../http/auth.js');
const { readBody } = await import('../http/body.js');
const { playerSessionVerdict } = await import('../services/PlayerSessionAccess.js');
const { handleAway } = await import('./away.js');
const { createRouter } = await import('../router.js');
const { LightningRegistry } = await import('../lightning/LightningRegistry.js');
const { LightningPresenceReporter } = await import('../lightning/LightningPresenceReporter.js');
const { EngineWebSocketServer } = await import('../transport/EngineWebSocketServer.js');
const { mockReq, mockRes, parseJson } = await import('./_testHelpers.js');

const FIXED_NOW = Date.UTC(2026, 11, 13, 7, 0, 0);
const CLUSTER = '10000000-0000-4000-8000-000000000001';
const ACTOR = '20000000-0000-4000-8000-000000000001';
const VICTIM = '20000000-0000-4000-8000-000000000002';
const ROOM_ACTOR = '30000000-0000-4000-8000-000000000001';
const ROOM_ACTOR_2 = '30000000-0000-4000-8000-000000000002';
const ROOM_VICTIM = '30000000-0000-4000-8000-000000000003';
const TABLE_PHYSICAL = '40000000-0000-4000-8000-000000000001';
const UNKNOWN_ID = '50000000-0000-4000-8000-000000000099';

const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined };

beforeEach(() => {
  vi.useFakeTimers({ now: FIXED_NOW });
  vi.clearAllMocks();
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: ACTOR });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setupRegistry(
  opts: {
    anchorConnected?: boolean;
    anchorThrows?: boolean;
    rpc?: ReturnType<typeof vi.fn>;
  } = {}
) {
  const rpc =
    opts.rpc ??
    vi.fn(async () => ({
      data: {
        ok: true,
        disconnected: [{ player_id: ACTOR, pool_session_id: ROOM_ACTOR }],
        reconnected: [],
      },
      error: null,
    }));
  const reporter = new LightningPresenceReporter({
    rpc: rpc as never,
    logger: quiet,
    now: () => FIXED_NOW,
    debounceMs: 2_000,
  });
  const owners = new Map([
    [ROOM_ACTOR, { playerId: ACTOR, clusterId: CLUSTER }],
    [ROOM_ACTOR_2, { playerId: ACTOR, clusterId: CLUSTER }],
    [ROOM_VICTIM, { playerId: VICTIM, clusterId: CLUSTER }],
  ]);
  const registry = new LightningRegistry({
    presenceReport: reporter,
    viewAccess: async (roomId, userId) => owners.get(roomId)?.playerId === userId,
    roomOwner: async (roomId) => owners.get(roomId) ?? null,
    anchorPresence: () => {
      if (opts.anchorThrows) throw new Error('anchor presence unreadable');
      return [
        {
          tableId: TABLE_PHYSICAL,
          clusterId: CLUSTER,
          players: [
            {
              userId: ACTOR,
              presence: opts.anchorConnected ? 'connected' : 'disconnected',
              inputDevice: false,
            },
          ],
        },
      ];
    },
    now: () => FIXED_NOW,
  });
  return { registry, reporter, rpc };
}

describe('POST /away for Lightning rooms', () => {
  it('refuses unauthenticated requests with 401 before reading body or touching registry', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue(null);
    const notifyRoomAway = vi.fn(async () => true);
    const getTableEngine = vi.fn(() => undefined);
    const { res, captured } = mockRes();

    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine },
      lightningRegistry: { notifyRoomAway },
    });

    expect(captured.statusCode).toBe(401);
    expect(readBody).not.toHaveBeenCalled();
    expect(getTableEngine).not.toHaveBeenCalled();
    expect(notifyRoomAway).not.toHaveBeenCalled();
  });

  it('refuses a forged away beacon targeting another player’s Lightning room', async () => {
    const { registry, reporter, rpc } = await setupRegistry();
    await registry.authorize(ROOM_VICTIM, VICTIM);
    registry.connect(ROOM_VICTIM, VICTIM);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    // Attacker (ACTOR JWT) sends VICTIM's roomId AND forged VICTIM user fields.
    vi.mocked(readBody).mockResolvedValue(
      JSON.stringify({
        tableId: ROOM_VICTIM,
        userId: VICTIM,
        user_id: VICTIM,
        playerId: VICTIM,
      })
    );
    const { res, captured } = mockRes();
    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({ success: true, tracked: false });
    expect(reporter.pendingCount()).toBe(0);
    await reporter.flush(CLUSTER);
    expect(rpc).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('owned Lightning room triggers immediate disconnect for JWT auth.userId only (ignores forged body userId)', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorConnected: false });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    vi.mocked(readBody).mockResolvedValue(
      JSON.stringify({
        tableId: ROOM_ACTOR,
        userId: VICTIM,
        playerId: VICTIM,
      })
    );
    const { res, captured } = mockRes();
    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(1);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [ACTOR],
      p_reconnected: [],
      p_now: new Date(FIXED_NOW).toISOString(),
    });
    await reporter.stop();
  });

  it('does NOT falsely mark disconnected when the player still has a live anchor socket in the cluster', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorConnected: true });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: ROOM_ACTOR }));
    const { res, captured } = mockRes();
    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(0);
    await reporter.flush(CLUSTER);
    expect(rpc).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('does NOT falsely mark disconnected when another room socket or second socket on the room is still active', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorConnected: false });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    await registry.authorize(ROOM_ACTOR_2, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR_2, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    // Case 1: another room in the same cluster has an active socket.
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: ROOM_ACTOR }));
    const r1 = mockRes();
    await handleAway(mockReq(), r1.res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });
    expect(parseJson(r1.captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(0);

    // Case 2: close ROOM_ACTOR_2, open a 2nd tab on ROOM_ACTOR -> still 2 sockets on ROOM_ACTOR.
    registry.disconnect(ROOM_ACTOR_2, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    const r2 = mockRes();
    await handleAway(mockReq(), r2.res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });
    expect(parseJson(r2.captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('fails closed (does not mark disconnected) when anchor presence throws', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorThrows: true });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: ROOM_ACTOR }));
    const { res, captured } = mockRes();
    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    expect(parseJson(captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('answers gracefully { success: true, tracked: false } for unknown table/room IDs', async () => {
    const { registry, reporter, rpc } = await setupRegistry();
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: UNKNOWN_ID }));
    const { res, captured } = mockRes();

    await handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({ success: true, tracked: false });
    expect(reporter.pendingCount()).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
    await reporter.stop();
  });

  it('router forwards gameServer.lightningRooms to POST /away automatically', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorConnected: false });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    const router = createRouter({
      gameServer: {
        getTableEngine: () => undefined,
        lightningRooms: registry,
      } as never,
      tableStateHub: { totalSubscribers: () => 0 },
      engineWs: { connectionCount: () => 0 },
      channelHub: {} as never,
    });

    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: ROOM_ACTOR }));
    const req = mockReq({ method: 'POST', url: '/away' });
    const { res, captured } = mockRes();
    await router(req, res);

    expect(captured.statusCode).toBe(200);
    expect(parseJson(captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect(reporter.pendingCount()).toBe(1);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledTimes(1);
    await reporter.stop();
  });

  it('tab hide (POST /away) -> tab return (RESYNC / notifyRoomResumed) on the SAME still-open WS clears away, clears stampedDisconnected, emits reconnected, wakes arrivalListener, and restores presenceReports()', async () => {
    const rpc = vi.fn(async (_fn: string, args: Record<string, unknown>) => ({
      data: {
        ok: true,
        disconnected: (args.p_disconnected as string[]).map((pid) => ({
          player_id: pid,
          pool_session_id: ROOM_ACTOR,
        })),
        reconnected: (args.p_reconnected as string[]).map((pid) => ({
          player_id: pid,
          pool_session_id: ROOM_ACTOR,
        })),
      },
      error: null,
    }));
    const readUnstamped = vi.fn(async () => new Map([[ACTOR, ROOM_ACTOR]]));
    const arrival = vi.fn();
    const { registry, reporter } = await setupRegistry({ anchorConnected: false, rpc });
    const regWithReader = new LightningRegistry({
      presenceReport: reporter,
      readUnstampedSessions: readUnstamped,
      viewAccess: async (roomId, userId) => roomId === ROOM_ACTOR && userId === ACTOR,
      roomOwner: async () => ({ playerId: ACTOR, clusterId: CLUSTER }),
      anchorPresence: () => [
        {
          tableId: TABLE_PHYSICAL,
          clusterId: CLUSTER,
          players: [{ userId: ACTOR, presence: 'disconnected', inputDevice: false }],
        },
      ],
      now: () => FIXED_NOW,
    });
    void registry;
    regWithReader.setArrivalListener(arrival);

    await regWithReader.authorize(ROOM_ACTOR, ACTOR);
    regWithReader.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();
    arrival.mockClear();

    expect([...regWithReader.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(regWithReader.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);

    // 1. Tab hides: POST /away over HTTP while WS stays open (sockets === 1).
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ tableId: ROOM_ACTOR }));
    const r1 = mockRes();
    await handleAway(mockReq(), r1.res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: regWithReader,
    });
    expect(parseJson(r1.captured)).toEqual({ success: true, tracked: true, lightning: true });
    expect([...regWithReader.presenceReports()][0]?.players[0]?.presence).toBe('disconnected');
    expect(regWithReader.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
    expect(regWithReader.isConnected(ACTOR, ROOM_ACTOR)).toBe(false);

    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [ACTOR],
      p_reconnected: [],
      p_now: new Date(FIXED_NOW).toISOString(),
    });
    // Stamped in memory -> unstampedPoolSessions skips DB read.
    expect(await regWithReader.unstampedPoolSessions(CLUSTER, [ACTOR])).toEqual(new Map());
    expect(readUnstamped).not.toHaveBeenCalled();

    // 2. Tab returns: EngineStateClient sends RESYNC on the SAME open WS (no WS close/reopen).
    rpc.mockClear();
    const resumed = regWithReader.notifyRoomResumed(ROOM_ACTOR, ACTOR);
    expect(resumed).toBe(true);
    expect([...regWithReader.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(regWithReader.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
    expect(regWithReader.isConnected(ACTOR, ROOM_ACTOR)).toBe(true);
    expect(arrival).toHaveBeenCalledWith(CLUSTER);

    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [],
      p_reconnected: [ACTOR],
      p_now: new Date(FIXED_NOW).toISOString(),
    });
    // stampedDisconnected was cleared -> a lookup hits DB fresh.
    expect(await regWithReader.unstampedPoolSessions(CLUSTER, [ACTOR])).toEqual(
      new Map([[ACTOR, ROOM_ACTOR]])
    );
    expect(readUnstamped).toHaveBeenCalledTimes(1);

    // 3. Even when clientClaimed was already true, a subsequent away -> renderAck / noteClientClaim resumes cleanly.
    regWithReader.noteClientClaim(ROOM_ACTOR, ACTOR);
    rpc.mockClear();
    arrival.mockClear();
    await regWithReader.notifyRoomAway(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    expect([...regWithReader.presenceReports()][0]?.players[0]?.presence).toBe('disconnected');
    rpc.mockClear();

    regWithReader.renderAck(ROOM_ACTOR, ACTOR, '60000000-0000-4000-8000-000000000001', true);
    expect([...regWithReader.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(arrival).toHaveBeenCalledWith(CLUSTER);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [],
      p_reconnected: [ACTOR],
      p_now: new Date(FIXED_NOW).toISOString(),
    });

    await reporter.stop();
  });

  it('slow roomOwner() resolving AFTER notifyRoomResumed() or connect() does NOT re-stamp disconnected', async () => {
    const rpc = vi.fn(async () => ({
      data: { ok: true, disconnected: [], reconnected: [] },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => FIXED_NOW,
      debounceMs: 60_000,
    });

    let ownerCalls = 0;
    let releaseSlowOwner!: (v: { playerId: string; clusterId: string }) => void;
    const slowOwner = new Promise<{ playerId: string; clusterId: string }>((resolve) => {
      releaseSlowOwner = resolve;
    });
    const registry = new LightningRegistry({
      presenceReport: reporter,
      viewAccess: async () => true,
      roomOwner: async () => {
        ownerCalls++;
        if (ownerCalls <= 2) throw new Error('transient owner lookup failure');
        return slowOwner;
      },
      now: () => FIXED_NOW,
    });

    // Authorize + connect while roomOwner fails transiently -> clusterId remains null.
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await Promise.resolve();
    await Promise.resolve();
    rpc.mockClear();

    // Start notifyRoomAway: awaits slowOwner (call #3).
    const awayPromise = registry.notifyRoomAway(ROOM_ACTOR, ACTOR);
    // Player immediately returns via RESYNC before slowOwner resolves.
    registry.notifyRoomResumed(ROOM_ACTOR, ACTOR);
    releaseSlowOwner({ playerId: ACTOR, clusterId: CLUSTER });
    expect(await awayPromise).toBe(true);

    // Must NOT have marked away or reported disconnected!
    expect([...registry.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
    expect(reporter.pendingCount()).toBe(0);
    await reporter.flush(CLUSTER);
    expect(rpc).not.toHaveBeenCalled();

    // Repeat with connect() racing against a slow roomOwner on ROOM_ACTOR_2.
    let releaseSlowOwner2!: (v: { playerId: string; clusterId: string }) => void;
    const slowOwner2 = new Promise<{ playerId: string; clusterId: string }>((resolve) => {
      releaseSlowOwner2 = resolve;
    });
    let calls2 = 0;
    const reg2 = new LightningRegistry({
      presenceReport: reporter,
      viewAccess: async () => true,
      roomOwner: async () => {
        calls2++;
        if (calls2 <= 2) throw new Error('transient failure');
        return slowOwner2;
      },
      now: () => FIXED_NOW,
    });
    await reg2.authorize(ROOM_ACTOR_2, ACTOR);
    reg2.connect(ROOM_ACTOR_2, ACTOR);
    await Promise.resolve();
    await Promise.resolve();

    const awayP2 = reg2.notifyRoomAway(ROOM_ACTOR_2, ACTOR);
    // Second socket connects before slowOwner2 resolves.
    reg2.connect(ROOM_ACTOR_2, ACTOR);
    releaseSlowOwner2({ playerId: ACTOR, clusterId: CLUSTER });
    expect(await awayP2).toBe(true);

    expect([...reg2.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(reporter.pendingCount()).toBe(0);
    await reporter.stop();
  });

  it('two open Lightning rooms in the same cluster: hiding both reports disconnected once the second hides (away rooms do not count as active presence)', async () => {
    const { registry, reporter, rpc } = await setupRegistry({ anchorConnected: false });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    await registry.authorize(ROOM_ACTOR_2, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR_2, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    // Hide room 1: room 2 is still live -> no disconnect report yet, but room 1 is now marked away.
    await registry.notifyRoomAway(ROOM_ACTOR, ACTOR);
    expect(reporter.pendingCount()).toBe(0);

    // Hide room 2: room 1 is already away -> NOW reports disconnected!
    await registry.notifyRoomAway(ROOM_ACTOR_2, ACTOR);
    expect(reporter.pendingCount()).toBe(1);
    await reporter.flush(CLUSTER);
    expect(rpc).toHaveBeenCalledWith('fn_lightning_presence_report', {
      p_cluster_id: CLUSTER,
      p_disconnected: [ACTOR],
      p_reconnected: [],
      p_now: new Date(FIXED_NOW).toISOString(),
    });
    await reporter.stop();
  });

  it('index.ts wires notifyRoomResumed solely into onRoomResumed (with visibilitySeq) and NEVER into onResync or passive PONG (onAlive)', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'index.ts'), 'utf8');
    const resyncIdx = src.indexOf('onResync: (tableId, userId) => {');
    const resyncBody = src.slice(resyncIdx, src.indexOf('},', resyncIdx));
    expect(resyncBody).toContain('gameServer.lightningRooms.rePushHoleCards(tableId, userId)');
    expect(resyncBody).not.toContain('notifyRoomResumed');

    const resumedIdx = src.indexOf('onRoomResumed: (tableId, userId, visibilitySeq) => {');
    const resumedBody = src.slice(resumedIdx, src.indexOf('},', resumedIdx));
    expect(resumedBody).toContain(
      'gameServer.lightningRooms.notifyRoomResumed(tableId, userId, visibilitySeq)'
    );

    const aliveIdx = src.indexOf('onAlive: (tableId, userId) => {');
    const aliveBody = src.slice(aliveIdx, src.indexOf('},', aliveIdx));
    expect(aliveBody).not.toContain('notifyRoomResumed');
    expect(aliveBody).not.toContain('lightningRooms');
  });

  it.each([false, true])(
    'EngineWebSocketServer alive WS RESYNC (mux=%s) with stale visibilitySeq=3 NEVER clears newer POST /away visibilitySeq=4',
    async (isMux) => {
      let clock = FIXED_NOW;
      vi.mocked(playerSessionVerdict).mockResolvedValue('alive');
      const rpc = vi.fn(async () => ({
        data: {
          ok: true,
          disconnected: [{ player_id: ACTOR, pool_session_id: ROOM_ACTOR }],
          reconnected: [],
        },
        error: null,
      }));
      const reporter = new LightningPresenceReporter({
        rpc: rpc as never,
        logger: quiet,
        now: () => clock,
        debounceMs: 2_000,
      });
      const registry = new LightningRegistry({
        presenceReport: reporter,
        viewAccess: async () => true,
        roomOwner: async () => ({ playerId: ACTOR, clusterId: CLUSTER }),
        anchorPresence: () => [],
        now: () => clock,
      });
      await registry.authorize(ROOM_ACTOR, ACTOR);
      registry.connect(ROOM_ACTOR, ACTOR);
      await reporter.flush(CLUSTER);
      rpc.mockClear();

      // Wire EngineWebSocketServer exactly as server/src/index.ts does:
      // onResync only re-pushes hole cards; onRoomResumed forwards visibilitySeq.
      const rePushHoleCardsSpy = vi.fn((tableId: string, userId: string) =>
        registry.rePushHoleCards(tableId, userId)
      );
      const server = Object.create(EngineWebSocketServer.prototype) as any;
      const ws = { readyState: 1, close: vi.fn(), send: vi.fn(), bufferedAmount: 0 };
      const sub = {};
      const conn = {
        ws,
        userId: ACTOR,
        token: 'live-tok',
        tableId: ROOM_ACTOR,
        isMux,
        subs: new Map([[ROOM_ACTOR, sub]]),
        inboundWindowStart: clock,
        inboundCount: 0,
      };
      (ws as any).__sub = sub;
      server.connections = new Map([[ws, conn]]);
      server.hub = { resync: vi.fn() };
      server.sendControl = vi.fn(() => true);
      server.notifyAlive = vi.fn();
      server.onResync = (tableId: string, userId: string) => {
        rePushHoleCardsSpy(tableId, userId);
      };
      server.onRoomResumed = (tableId: string, userId: string, visibilitySeq?: number) => {
        registry.notifyRoomResumed(tableId, userId, visibilitySeq);
      };

      // Newer POST /away with visibilitySeq=4 marks room away=true and queues disconnected.
      clock += 100;
      vi.setSystemTime(clock);
      await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
        requestReceivedAtMs: clock,
        visibilitySeq: 4,
      });
      expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
      await reporter.flush(CLUSTER);
      expect(rpc).toHaveBeenCalledTimes(1);
      rpc.mockClear();

      // Older delayed WS RESYNC (visibilitySeq=3) arrives on an 'alive' session:
      // onResync runs (re-pushing hole cards), onRoomResumed receives seq=3 < lastAwaySeq=4
      // and MUST NOT clear away or report reconnected!
      clock += 100;
      vi.setSystemTime(clock);
      server.onMessage(
        conn,
        Buffer.from(JSON.stringify({ type: 'RESYNC', tableId: ROOM_ACTOR, visibilitySeq: 3 }))
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(rePushHoleCardsSpy).toHaveBeenCalledWith(ROOM_ACTOR, ACTOR);
      expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
      expect(reporter.pendingCount()).toBe(0);

      // Fresh WS RESYNC (visibilitySeq=5 >= lastAwaySeq=4) DOES clear away and report reconnected.
      clock += 100;
      vi.setSystemTime(clock);
      server.onMessage(
        conn,
        Buffer.from(JSON.stringify({ type: 'RESYNC', tableId: ROOM_ACTOR, visibilitySeq: 5 }))
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
      expect(reporter.pendingCount()).toBe(1);

      // On mux, idempotent re-SUBSCRIBE on an already-subscribed room also clears away via onRoomResumed.
      if (isMux) {
        await reporter.flush(CLUSTER);
        clock += 100;
        vi.setSystemTime(clock);
        await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
          requestReceivedAtMs: clock,
          visibilitySeq: 6,
        });
        expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
        await reporter.flush(CLUSTER);
        await server.handleMuxSubscribe(conn, ROOM_ACTOR);
        expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
      }

      await reporter.stop();
    }
  );

  it('page reload / tab reopen resets visibilitySeq watermarks while keeping monotonic lastResumedAtMs fence', async () => {
    let clock = FIXED_NOW;
    const rpc = vi.fn(async () => ({
      data: {
        ok: true,
        disconnected: [{ player_id: ACTOR, pool_session_id: ROOM_ACTOR }],
        reconnected: [],
      },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => clock,
      debounceMs: 2_000,
    });
    const registry = new LightningRegistry({
      presenceReport: reporter,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: ACTOR, clusterId: CLUSTER }),
      anchorPresence: () => [],
      now: () => clock,
    });
    // Retain the room in registry across disconnect -> connect (as happens during a live Lightning hand).
    registry.register({
      instanceId: 'hand-host-1',
      clusterId: CLUSTER,
      participantIds: () => [ACTOR],
      roomOf: (p: string) => (p === ACTOR ? ROOM_ACTOR : null),
      seatedHorseParticipants: () => [],
      notePresence: () => undefined,
      noteClientControl: () => undefined,
      noteClientReleased: () => undefined,
      rePushHoleCards: () => undefined,
    } as any);

    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);

    // Tab 1 advances visibilitySeq up to 10.
    clock += 100;
    vi.setSystemTime(clock);
    await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
      requestReceivedAtMs: clock,
      visibilitySeq: 9,
    });
    clock += 100;
    vi.setSystemTime(clock);
    expect(registry.notifyRoomResumed(ROOM_ACTOR, ACTOR, 10)).toBe(true);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    const preReloadAwaySentAt = clock + 50;

    // Tab 1 reloads: old WS disconnects, new WS connects at connectAtMs with a fresh client seq starting at 1.
    clock += 200;
    vi.setSystemTime(clock);
    registry.disconnect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    clock += 1_000;
    vi.setSystemTime(clock);
    const connectAtMs = clock;
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    // Delayed pre-reload POST /away (requestReceivedAtMs < connectAtMs) MUST still be rejected!
    expect(
      await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
        requestReceivedAtMs: preReloadAwaySentAt,
        visibilitySeq: 11,
      })
    ).toBe(true);
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
    expect(reporter.pendingCount()).toBe(0);

    // Fresh post-reload POST /away (seq=1, requestReceivedAtMs >= connectAtMs) MUST be accepted!
    clock += 100;
    vi.setSystemTime(clock);
    expect(
      await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
        requestReceivedAtMs: clock,
        visibilitySeq: 1,
      })
    ).toBe(true);
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
    expect(reporter.pendingCount()).toBe(1);

    await reporter.stop();
  });

  it('POST /away auth-latency race vs WS RESYNC: stale visibilitySeq or requestReceivedAtMs < lastResumedAtMs is ignored', async () => {
    let clock = FIXED_NOW;
    const rpc = vi.fn(async () => ({
      data: {
        ok: true,
        disconnected: [{ player_id: ACTOR, pool_session_id: ROOM_ACTOR }],
        reconnected: [],
      },
      error: null,
    }));
    const reporter = new LightningPresenceReporter({
      rpc: rpc as never,
      logger: quiet,
      now: () => clock,
      debounceMs: 2_000,
    });
    const registry = new LightningRegistry({
      presenceReport: reporter,
      viewAccess: async () => true,
      roomOwner: async () => ({ playerId: ACTOR, clusterId: CLUSTER }),
      anchorPresence: () => [],
      now: () => clock,
    });
    await registry.authorize(ROOM_ACTOR, ACTOR);
    registry.connect(ROOM_ACTOR, ACTOR);
    await reporter.flush(CLUSTER);
    rpc.mockClear();

    // Case 1: HTTP POST /away arrives at T=0, auth stalls until T=500ms; meanwhile WS RESYNC arrives at T=200ms.
    let resolveAuth!: (v: { userId: string }) => void;
    vi.mocked(authenticateRequest).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAuth = resolve;
        })
    );
    vi.mocked(readBody).mockResolvedValueOnce(
      JSON.stringify({ tableId: ROOM_ACTOR, visibilitySeq: 3 })
    );
    const { res, captured } = mockRes();
    const awayReqPromise = handleAway(mockReq(), res, {
      gameServer: { getTableEngine: () => undefined },
      lightningRegistry: registry,
    });

    // Advance time 200ms: WS RESYNC arrives with visibilitySeq=4 while HTTP auth is still pending!
    // Room wasn't yet marked away (returns false), but lastResumeSeq & lastResumedAtMs advance!
    clock += 200;
    vi.setSystemTime(clock);
    expect(registry.notifyRoomResumed(ROOM_ACTOR, ACTOR, 4)).toBe(false);

    // Advance time another 300ms: slow HTTP auth resolves and notifyRoomAway runs with captured T=0 & seq=3.
    clock += 300;
    vi.setSystemTime(clock);
    resolveAuth({ userId: ACTOR });
    await awayReqPromise;

    expect(captured.statusCode).toBe(200);
    // Stale /away MUST NOT mark away=true or report disconnected!
    expect([...registry.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
    expect(reporter.pendingCount()).toBe(0);
    await reporter.flush(CLUSTER);
    expect(rpc).not.toHaveBeenCalled();

    // Case 2: Timestamp-only fence (no visibilitySeq): requestReceivedAtMs < lastResumedAtMs is ignored (room stays tracked/connected).
    expect(
      await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, { requestReceivedAtMs: FIXED_NOW })
    ).toBe(true);
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(true);
    expect([...registry.presenceReports()][0]?.players[0]?.presence).toBe('connected');
    expect(reporter.pendingCount()).toBe(0);

    // Case 3: Fresh visibilitySeq (5 > 4) with fresh timestamp DOES mark away and report disconnected.
    clock += 100;
    vi.setSystemTime(clock);
    expect(
      await registry.notifyRoomAway(ROOM_ACTOR, ACTOR, {
        requestReceivedAtMs: clock,
        visibilitySeq: 5,
      })
    ).toBe(true);
    expect(registry.isPlayerConnectedAnywhere(CLUSTER, ACTOR)).toBe(false);
    expect(reporter.pendingCount()).toBe(1);

    await reporter.stop();
  });
});
