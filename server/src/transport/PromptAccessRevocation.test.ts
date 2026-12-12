import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';

vi.mock('../services/supabase.js', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
    rpc: vi.fn(async () => ({ data: true, error: null })),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() })),
    removeChannel: vi.fn(),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/PlayerSessionAccess.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/PlayerSessionAccess.js')>();
  return {
    ...actual,
    playerSessionVerdict: vi.fn(async () => 'alive'),
  };
});

const mockChannelHub = vi.hoisted(() => ({
  addConnection: vi.fn(),
  removeConnection: vi.fn(),
  isInClub: vi.fn(() => true),
  leaveClub: vi.fn(),
  sendWs: vi.fn(),
  userClubSubscriptionCount: vi.fn(() => 0),
}));
vi.mock('../hub/ChannelHub.js', () => ({ channelHub: mockChannelHub }));

import {
  extractClubAccessRevocation,
  subscribePlayerAccessRevocations,
} from '../services/PlayerSessionAccess.js';
import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { HandoffRelay } from '../handoff/handoffRelay.js';
import { handleClientEvent } from '../handlers/clientEvent.js';

const TABLE_A = '11111111-1111-4111-8111-111111111111';
const CLUB_A = '22222222-2222-4222-8222-222222222222';
const CLUB_VICTIM = '33333333-3333-4333-8333-333333333333';
const USER_1 = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('Prompt WebSocket Disconnect, Handoff Origin Guard & Authoritative Client Events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('extracts club_members revocations across status, is_active, lifecycle, and DELETE', () => {
    expect(
      extractClubAccessRevocation('UPDATE', {
        new: { user_id: USER_1, club_id: CLUB_A, status: 'kicked', is_active: true },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
    expect(
      extractClubAccessRevocation('UPDATE', {
        new: { user_id: USER_1, club_id: CLUB_A, status: 'active', is_active: false },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
    expect(
      extractClubAccessRevocation('UPDATE', {
        new: {
          user_id: USER_1,
          club_id: CLUB_A,
          status: 'active',
          is_active: true,
          membership_lifecycle_status: 'departed',
        },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
    expect(
      extractClubAccessRevocation('UPDATE', {
        new: {
          user_id: USER_1,
          club_id: CLUB_A,
          status: 'active',
          is_active: true,
          membership_lifecycle_status: 'active',
        },
      })
    ).toBeNull();
    expect(
      extractClubAccessRevocation('DELETE', {
        old: { user_id: USER_1, club_id: CLUB_A },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
  });

  it('subscribePlayerAccessRevocations subscribes only to published public.club_members', async () => {
    const { supabase } = await import('../services/supabase/client.js');
    const onCalls: Array<{ table?: string; event?: string }> = [];
    const fakeChannel = {
      on: vi.fn((_kind: string, filter: { table?: string; event?: string }) => {
        onCalls.push(filter);
        return fakeChannel;
      }),
      subscribe: vi.fn((cb?: (status: string) => void) => {
        cb?.('SUBSCRIBED');
        return fakeChannel;
      }),
    };
    const channelSpy = vi
      .spyOn(supabase, 'channel')
      .mockReturnValue(fakeChannel as unknown as ReturnType<typeof supabase.channel>);
    const removeSpy = vi
      .spyOn(supabase, 'removeChannel')
      .mockResolvedValue('ok' as unknown as Awaited<ReturnType<typeof supabase.removeChannel>>);
    const onRecovered = vi.fn();

    const stop = subscribePlayerAccessRevocations({
      onClubAccessRevoked: vi.fn(),
      onRecovered,
    });

    expect(onCalls.map((c) => `${c.table}:${c.event}`)).toEqual([
      'club_members:UPDATE',
      'club_members:DELETE',
    ]);
    expect(onRecovered).toHaveBeenCalledTimes(1);
    stop();
    expect(removeSpy).toHaveBeenCalledWith(fakeChannel);
    channelSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('EngineWebSocketServer.recheckUserTableAccess immediately closes banned/kicked sockets', async () => {
    const authorizeConnection = vi.fn(async () => ({
      allowed: false,
      reason: 'membership_required' as const,
      clubId: CLUB_A,
      banned: true,
      ipRestricted: false,
    }));
    const ews = new EngineWebSocketServer({
      hub: { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() } as never,
      tableExists: () => true,
      authorizeConnection,
    });
    const fakeWs = {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      close: vi.fn(),
      terminate: vi.fn(),
      send: vi.fn(),
    } as unknown as WebSocket;
    const FIXED_NOW = 1_797_000_000_000;
    (ews as unknown as { connections: Map<WebSocket, unknown> }).connections.set(fakeWs, {
      id: 'c1',
      userId: USER_1,
      token: 'tok',
      tableId: TABLE_A,
      ws: fakeWs,
      lastPongAt: FIXED_NOW,
      heartbeatGraceAt: 0,
      inboundCount: 0,
      inboundWindowStart: FIXED_NOW,
      clientIp: null,
      nextReauthAt: FIXED_NOW + 300_000,
    });

    const checked = ews.recheckUserTableAccess(USER_1);
    expect(checked).toBe(1);
    await vi.waitFor(() => {
      expect(fakeWs.close).toHaveBeenCalledWith(4403, 'banned');
    });
  });

  it('ChannelWebSocketServer.revokeClubAccess clears club & tournament caches and retires sockets cleanly', () => {
    const cws = new ChannelWebSocketServer();
    const fakeWs = {
      readyState: WebSocket.OPEN,
      close: vi.fn(),
      terminate: vi.fn(),
      send: vi.fn(),
    } as unknown as WebSocket;

    const internals = cws as unknown as {
      connections: Map<WebSocket, unknown>;
      clubMembershipCache: Map<string, { member: boolean; readAt: number }>;
      tournamentAccessCache: Map<string, { member: boolean; readAt: number }>;
    };
    const FIXED_NOW = 1_797_000_000_000;
    internals.clubMembershipCache.set(`${USER_1}|${CLUB_A}`, { member: true, readAt: FIXED_NOW });
    internals.tournamentAccessCache.set(`${USER_1}|t-1`, { member: true, readAt: FIXED_NOW });
    internals.connections.set(fakeWs, {
      userId: USER_1,
      ws: fakeWs,
      clubJoins: new Map(),
      tournamentJoins: new Map(),
      handReplays: new Map(),
      lastPongAt: FIXED_NOW,
      inboundCount: 0,
      inboundWindowStart: FIXED_NOW,
      token: 'tok',
      nextReauthAt: FIXED_NOW + 300_000,
    });

    expect(cws.revokeClubAccess(USER_1, CLUB_A)).toBe(1);
    expect(internals.clubMembershipCache.has(`${USER_1}|${CLUB_A}`)).toBe(false);
    expect(internals.tournamentAccessCache.has(`${USER_1}|t-1`)).toBe(false);
    expect(mockChannelHub.leaveClub).toHaveBeenCalledWith(USER_1, CLUB_A);
    expect(mockChannelHub.sendWs).toHaveBeenCalledWith(
      fakeWs,
      expect.objectContaining({
        code: 'CLUB_ACCESS_REVOKED',
        message: expect.stringContaining(CLUB_A),
      })
    );

    // Account-wide revocation retires connection immediately (removed from connections + hub + closed).
    expect(cws.revokeClubAccess(USER_1, null)).toBe(1);
    expect(internals.connections.has(fakeWs)).toBe(false);
    expect(mockChannelHub.removeConnection).toHaveBeenCalledWith(USER_1, fakeWs);
    expect(fakeWs.close).toHaveBeenCalledWith(4403, 'access:revoked');
  });

  it('HandoffRelay guards upgrade socket before foreign-origin 403 so EPIPE/ECONNRESET never crashes', () => {
    const relay = new HandoffRelay({
      peerPort: 19999,
      active: () => true,
      relaysTable: (id) => id === TABLE_A,
      relaysEverything: () => false,
      report: vi.fn(),
    });
    const host = new EventEmitter();
    relay.attachUpgrades(host);

    const written: string[] = [];
    const socket = Object.assign(new EventEmitter(), {
      writable: true,
      destroyed: false,
      write: vi.fn((chunk: string) => {
        written.push(chunk);
        // Simulate peer TCP reset emitting 'error' during the 403 write.
        socket.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
        return false;
      }),
      end: vi.fn(),
      destroy: vi.fn(),
    });

    expect(() =>
      host.emit(
        'upgrade',
        { url: `/ws/table/${TABLE_A}`, headers: { origin: 'https://evil.example' } },
        socket,
        Buffer.alloc(0)
      )
    ).not.toThrow();

    expect(written.join('')).toContain('HTTP/1.1 403 Forbidden');
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('handleClientEvent ignores forged tableId/clubId/duringTurn and uses authoritative seat context', async () => {
    const recordFocusTelemetry = vi.fn();
    const res = { writeHead: vi.fn(), end: vi.fn() } as never;

    // 1. Unseated / forged tableId -> silently ignored (204), never passed to RTA monitor.
    await handleClientEvent(
      {} as never,
      res,
      {
        reason: 'visibility_hidden_on_turn',
        tableId: TABLE_A,
        clubId: CLUB_VICTIM,
        duringTurn: true,
      },
      {
        authenticate: async () => ({ userId: USER_1 }),
        record: vi.fn(),
        resolveTableContext: () => null,
        recordFocusTelemetry,
      }
    );
    expect(recordFocusTelemetry).not.toHaveBeenCalled();

    // 2. Seated user -> authoritative clubId & duringTurn override forged body values.
    await handleClientEvent(
      {} as never,
      res,
      {
        reason: 'visibility_hidden_on_turn',
        tableId: TABLE_A,
        clubId: CLUB_VICTIM,
        duringTurn: true,
      },
      {
        authenticate: async () => ({ userId: USER_1 }),
        record: vi.fn(),
        resolveTableContext: () => ({ clubId: CLUB_A, duringTurn: false }),
        recordFocusTelemetry,
      }
    );
    expect(recordFocusTelemetry).toHaveBeenCalledTimes(1);
    expect(recordFocusTelemetry).toHaveBeenCalledWith({
      userId: USER_1,
      tableId: TABLE_A,
      clubId: CLUB_A,
      event: 'visibility_hidden',
      duringTurn: false,
    });
  });
});
