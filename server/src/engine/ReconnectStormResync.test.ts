/**
 * Reconnect-storm resync stress test (2026-11-21).
 *
 * Simulates 60 mobile/browser viewers simultaneously requesting `getTableState`
 * at hand-1 after a tournament break ends, verifying:
 *   1. Zero throws and fast synchronous completion (< 250 ms for 60 viewers).
 *   2. Card-privacy invariants stay intact under concurrent resyncs: each
 *      seated player sees only their own hole cards, never an opponent's, and
 *      railbirds/observers see zero private hole cards.
 */
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { EngineWebSocketServer } from '../transport/EngineWebSocketServer.js';
import { TableStateHub, type HubMessage } from '../transport/TableStateHub.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: async () => 'alive',
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: (table: string) => {
      if (table !== 'action_audit_logs') throw new Error('Unexpected database write: ' + table);
      return { insert: async () => ({ error: null }) };
    },
    rpc: async (name: string) => {
      if (name === 'insert_hole_cards') return { data: null, error: null };
      throw new Error('Unexpected database RPC: ' + name);
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn(async () => true),
  resolveEngineAlert: vi.fn(async () => true),
  firingFingerprints: vi.fn(() => []),
}));

import { disposeEngines, fixture, nextFixtureId } from './f06RestDealFixture.test-support.js';

afterEach(() => disposeEngines());

// Keep the real shuffle, card events, continuation, reconnect cache and
// projection. The permit fixture normally emits only a synthetic HAND_START,
// which made every privacy assertion pass even with no cards dealt.
function liveDeal(seatCount: number, hub: TableStateHub, cash = false) {
  const t = fixture({
    field: {
      tableId: nextFixtureId(),
      tournamentId: nextFixtureId(),
      firstHand: 100,
      seatCount,
      cash,
    },
    rpcLatencyMs: 20,
  });
  t.engine.setHub(hub);
  t.engine.fetchTimeBankExtras = async () => new Map();
  const handle = t.engine.handleHandEvent;
  // No live turn clock or automated action while the transport is exercised.
  t.engine.handleHandEvent = async (event: { type: string }, ...rest: unknown[]) => {
    if (event.type === 'HAND_START' || event.type === 'CARDS_DEALT') await handle(event, ...rest);
  };
  return t;
}

describe('reconnect-storm resync resilience', () => {
  it('serves 60 simultaneous getTableState resyncs quickly with intact hole-card privacy', async () => {
    const t = liveDeal(3, new TableStateHub());
    t.engine.armNextHandRest(100);
    await t.engine.awaitNextHandRestLead();
    const deal = t.engine.dealHand(t.engine.seatedPlayers);
    await vi.waitFor(() => expect(t.started).toHaveBeenCalledOnce(), { timeout: 5000 });

    await t.engine.handContinuation.join();
    const seatedIds: string[] = (t.engine.seatedPlayers ?? []).map(
      (p: { user_id: string }) => p.user_id
    );
    expect(seatedIds.length).toBeGreaterThanOrEqual(2);

    const viewers: string[] = [];
    for (let i = 0; i < 60; i++) {
      viewers.push(i < seatedIds.length ? seatedIds[i] : `observer-${i}`);
    }

    const startMs = performance.now();
    const snapshots = viewers.map((uid) => t.engine.getTableState(uid));
    const elapsedMs = performance.now() - startMs;

    t.engine.activeHandWaitRelease?.release('fixture_done');
    await deal;

    expect(elapsedMs).toBeLessThan(250);
    expect(snapshots.every((s) => s !== null)).toBe(true);

    for (const [index, snapshot] of snapshots.entries()) {
      expect(snapshot.players).toHaveLength(seatedIds.length);
      const viewer = viewers[index];
      for (const player of snapshot.players) {
        if (player.user_id === viewer) {
          expect(player.cards).toHaveLength(2);
          expect(player.cards).toEqual(t.engine.currentHandHoleCards.get(viewer).cards);
        } else {
          expect(player.cards ?? []).toEqual([]);
        }
      }
    }
  });
});
it('restores the same live hand to seated players and spectators after a mixed 60-socket outage', async () => {
  const hub = new TableStateHub();
  const field = (
    [
      ['cash', 6, 'nlh'],
      ['cash', 6, 'plo4'],
      ['SNG', 2, 'nlh'],
      ['SPIN', 3, 'nlh'],
      ['MTT', 9, 'nlh'],
      ['SATELLITE', 9, 'nlh'],
    ] as const
  ).map(([format, count, variant]) => {
    const t = liveDeal(count, hub, format === 'cash');
    const { engine, seats } = t;
    engine.tableInfo.game_variant = variant;
    if (format !== 'cash') engine.tableInfo.tournament_type = format;
    engine.lastButtonSeat = 1;
    engine.lastBigBlindSeat = count === 2 ? 2 : 3;
    for (const seat of seats) engine.dealtInUserIds.add(seat.user_id);
    return { ...t, format, variant, tableId: String(engine.tableId) };
  });
  const tables = new Map(field.map((t) => [t.tableId, t.engine]));
  const server = new EngineWebSocketServer({
    hub,
    tableExists: (id) => tables.has(id),
    verifyToken: async (token) => ({ userId: token.split('.')[1]! }),
    authorizeConnection: async () => ({
      allowed: true,
      reason: 'club_member',
      clubId: 'test-club',
      banned: false,
      ipRestricted: false,
    }),
    onResync: (id, user) => {
      void tables.get(id).rePushHoleCards(user);
    },
    onConnect: (id, user) => tables.get(id).heartbeat(user, { transportOnly: true }),
    onAlive: (id, user) => tables.get(id).heartbeat(user, { transportOnly: true }),
    onDisconnect: (id, user) => tables.get(id).notifyTransportDisconnect(user),
  });
  const http = createServer();
  server.attach(http);
  const sockets: WebSocket[] = [];
  const errors: string[] = [];
  const deals: Promise<void>[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(0, '127.0.0.1', resolve);
    });
    const addr = http.address();
    if (!addr || typeof addr === 'string') throw new Error('missing loopback port');
    for (const { engine, seats } of field) {
      engine.armNextHandRest(100);
      deals.push(engine.awaitNextHandRestLead().then(() => engine.dealHand(seats)));
    }
    await vi.waitFor(
      () => {
        for (const t of field) expect(t.started, t.format).toHaveBeenCalledOnce();
      },
      { timeout: 5000 }
    );
    await Promise.all(
      field.map(async ({ engine }) => {
        await engine.handContinuation?.join();
        await engine.broadcastCurrentState();
      })
    );
    const viewers = field.flatMap(({ engine, tableId, seats, variant, format }) =>
      Array.from({ length: 10 }, (_, i) => {
        const seat = seats[i];
        const user = seat?.user_id ?? nextFixtureId();
        const cards = engine
          .getTableState(user)
          .players.find((p: { user_id: string }) => p.user_id === user)?.cards;
        if (seat) expect(cards, format).toHaveLength(variant === 'nlh' ? 2 : 4);
        return { tableId, user, seat, cards, format };
      })
    );
    const port = addr.port;
    function join() {
      return viewers.map((viewer) => {
        const frames: Array<HubMessage | { type: 'SUBSCRIBED'; tableId: string }> = [];
        const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws/multi', [
          'bearer',
          'local.' + viewer.user + '.fixture',
        ]);
        sockets.push(ws);
        ws.on('error', (err) => errors.push(err.message));
        ws.on('open', () =>
          ws.send(JSON.stringify({ type: 'SUBSCRIBE', tableId: viewer.tableId }))
        );
        ws.on('message', (data) => frames.push(JSON.parse(data.toString())));
        return { ...viewer, frames, ws };
      });
    }
    async function verify(group: ReturnType<typeof join>, copies: number) {
      await vi.waitFor(
        () => {
          expect(errors).toEqual([]);
          expect(hub.totalSubscribers()).toBe(60);
          for (const { frames, seat, format } of group) {
            expect(
              frames.filter((f) => f.type === 'SNAPSHOT'),
              format
            ).toHaveLength(copies);
            if (seat)
              expect(
                frames.filter((f) => f.type === 'USER_EVENT' && f.payload.kind === 'hole_cards'),
                format
              ).toHaveLength(copies);
          }
        },
        { timeout: 5000 }
      );
      for (const { frames, tableId, seat, user, cards, ws } of group) {
        expect(ws.readyState).toBe(WebSocket.OPEN);
        expect(frames.filter((f) => f.type === 'SUBSCRIBED')).toEqual([
          { type: 'SUBSCRIBED', tableId },
        ]);
        const privateRows = [];
        for (const f of frames) {
          if (f.type === 'SNAPSHOT') {
            expect(f.tableId).toBe(tableId);
            expect(f.state.hand_number).toBe(100);
            const players = f.state.players as { cards?: unknown[] }[];
            expect(players).toHaveLength(tables.get(tableId).seatedPlayers.length);
            for (const p of players) expect(p.cards ?? []).toEqual([]);
          }
          if (f.type === 'USER_EVENT' && f.payload.kind === 'hole_cards') {
            expect(f.tableId).toBe(tableId);
            privateRows.push(f.payload.row);
          }
        }
        expect(privateRows).toEqual(
          seat
            ? Array(copies).fill({
                table_id: tableId,
                user_id: user,
                seat_number: seat.seat_number,
                hand_number: 100,
                cards,
              })
            : []
        );
      }
    }
    const initial = join();
    await verify(initial, 1);
    for (const { ws } of initial) ws.terminate();
    await vi.waitFor(() => expect(hub.totalSubscribers()).toBe(0), { timeout: 5000 });
    // A call lands while all transports are down. The reconnect and explicit
    // resync must restore the new actor on this hand, with the original cards.
    const sng = field.find((t) => t.format === 'SNG')!;
    const controller = sng.engine.handController;
    const actor = controller.getState().currentPlayerSeat;
    expect(controller.performAction(actor, 'call')).toBe(true);
    await sng.engine.handContinuation.join();
    await sng.engine.broadcastCurrentState();
    const next = controller.getState().currentPlayerSeat;
    expect(next).not.toBe(actor);
    const nextUser = sng.seats.find((player) => player.seat_number === next)!.user_id;
    const rejoined = join();
    await verify(rejoined, 1);
    for (const { ws, tableId } of rejoined) ws.send(JSON.stringify({ type: 'RESYNC', tableId }));
    await verify(rejoined, 2);
    for (const viewer of rejoined.filter((v) => v.format === 'SNG')) {
      for (const frame of viewer.frames) {
        if (frame.type === 'SNAPSHOT') expect(frame.state.current_player).toBe(nextUser);
      }
    }
    expect(controller.performAction(next, 'check')).toBe(true);
    await sng.engine.handContinuation.join();
    expect(controller.getState().communityCards).toHaveLength(3);
    for (const t of field) expect(t.started).toHaveBeenCalledOnce();
  } finally {
    for (const ws of sockets) ws.terminate();
    await server.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
    for (const { engine } of field) engine.activeHandWaitRelease?.release('fixture_done');
    await Promise.all(deals);
  }
}, 25000);
