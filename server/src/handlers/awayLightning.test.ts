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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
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
const { handleAway } = await import('./away.js');
const { createRouter } = await import('../router.js');
const { LightningRegistry } = await import('../lightning/LightningRegistry.js');
const { LightningPresenceReporter } = await import('../lightning/LightningPresenceReporter.js');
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
});
