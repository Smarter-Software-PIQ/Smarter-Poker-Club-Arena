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
  extractSignOutEverywhereUserId,
  extractClubAccessRevocation,
  extractAccountSuspensionUserId,
} from '../services/PlayerSessionAccess.js';
import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { HandoffRelay } from '../handoff/handoffRelay.js';

const TABLE_A = '11111111-1111-4111-8111-111111111111';
const CLUB_A = '22222222-2222-4222-8222-222222222222';
const USER_1 = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('Prompt WebSocket Disconnect & Handoff Origin Guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('extracts Sign Out Everywhere, club kick/blacklist, and account suspension events accurately', () => {
    expect(
      extractSignOutEverywhereUserId({
        new: { user_id: USER_1, event: 'sign_out_everywhere', outcome: 'revoked' },
      })
    ).toBe(USER_1);
    expect(
      extractSignOutEverywhereUserId({
        new: { user_id: USER_1, event: 'new_device_sign_in', outcome: 'sent' },
      })
    ).toBeNull();

    expect(
      extractClubAccessRevocation('club_blacklist', 'INSERT', {
        new: { user_id: USER_1, club_id: CLUB_A, is_active: true },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
    expect(
      extractClubAccessRevocation('club_blacklist', 'UPDATE', {
        new: { user_id: USER_1, club_id: CLUB_A, is_active: false },
      })
    ).toBeNull();

    expect(
      extractClubAccessRevocation('club_members', 'UPDATE', {
        new: { user_id: USER_1, club_id: CLUB_A, status: 'kicked' },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });
    expect(
      extractClubAccessRevocation('club_members', 'UPDATE', {
        new: { user_id: USER_1, club_id: CLUB_A, status: 'active' },
      })
    ).toBeNull();
    expect(
      extractClubAccessRevocation('club_members', 'DELETE', {
        old: { user_id: USER_1, club_id: CLUB_A },
      })
    ).toEqual({ userId: USER_1, clubId: CLUB_A });

    expect(
      extractAccountSuspensionUserId({ new: { id: USER_1, account_status: 'suspended' } })
    ).toBe(USER_1);
    expect(extractAccountSuspensionUserId({ new: { id: USER_1, is_banned: true } })).toBe(USER_1);
    expect(
      extractAccountSuspensionUserId({ new: { id: USER_1, account_status: 'active' } })
    ).toBeNull();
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

  it('ChannelWebSocketServer.revokeClubAccess clears cache, leaves club, and closes on account suspension', () => {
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
    };
    const FIXED_NOW = 1_797_000_000_000;
    internals.clubMembershipCache.set(`${USER_1}|${CLUB_A}`, { member: true, readAt: FIXED_NOW });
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
    expect(mockChannelHub.leaveClub).toHaveBeenCalledWith(USER_1, CLUB_A);
    expect(mockChannelHub.sendWs).toHaveBeenCalledWith(
      fakeWs,
      expect.objectContaining({
        code: 'CLUB_ACCESS_REVOKED',
        message: expect.stringContaining(CLUB_A),
      })
    );

    // Account-wide suspension closes the channel socket cleanly.
    expect(cws.revokeClubAccess(USER_1, null)).toBe(1);
    expect(fakeWs.close).toHaveBeenCalledWith(4403, 'access:revoked');
  });

  it('HandoffRelay refuses foreign browser origins with 403 before piping to peer', () => {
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
        return true;
      }),
      end: vi.fn(),
      destroy: vi.fn(),
    });

    host.emit(
      'upgrade',
      { url: `/ws/table/${TABLE_A}`, headers: { origin: 'https://evil.example' } },
      socket,
      Buffer.alloc(0)
    );

    expect(written.join('')).toContain('HTTP/1.1 403 Forbidden');
    expect(socket.destroy).toHaveBeenCalled();
  });
});
