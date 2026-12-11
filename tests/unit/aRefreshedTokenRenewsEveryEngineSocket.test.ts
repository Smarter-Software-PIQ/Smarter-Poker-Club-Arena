/**
 * A REFRESHED TOKEN RENEWS EVERY ENGINE SOCKET (2026-12-10).
 *
 * The engine re-checks each socket's bearer every few minutes and refuses an
 * expired token like a revoked one. These pin the client half:
 *   - Supabase's TOKEN_REFRESHED reaches every open engine socket as AUTH_RENEW;
 *   - the shared multi-table socket treats a refreshed token for the same
 *     signed-in session as the same caller (no teardown under every table)
 *     and still retires the transport for a different user or session.
 * The engine half is server/src/transport/aRefreshedTokenRenewsALiveSocket.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authListeners = vi.hoisted(() => [] as Array<(e: string, s: unknown) => void>);
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: (e: string, s: unknown) => void) => {
        authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
    },
  },
}));

const b64u = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (sub: string, sid: string, iat: number) =>
  `${b64u({ alg: 'HS256' })}.${b64u({ sub, session_id: sid, iat })}.sig${iat}`;
const A1 = jwt('user-a', 'session-1', 1);
const A1_REFRESHED = jwt('user-a', 'session-1', 2);
const A2 = jwt('user-a', 'session-2', 3);
const B1 = jwt('user-b', 'session-9', 4);

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null;
  constructor(
    public url: string,
    public protocols?: unknown
  ) {
    FakeWebSocket.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  _open() {
    this.readyState = 1;
    this.onopen?.();
  }
}
const T1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const T2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const renews = (ws: FakeWebSocket) =>
  ws.sent.map((d) => JSON.parse(d)).filter((m) => m.type === 'AUTH_RENEW');
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  authListeners.length = 0;
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  vi.resetModules();
});
afterEach(() => vi.unstubAllGlobals());

describe('token identity', () => {
  it('reads the signed-in session a token speaks for, not its bytes', async () => {
    const { isSameSessionToken, tokenIdentity } = await import('../../src/lib/socketTokenRenewal');
    expect(tokenIdentity(A1)).toBe('user-a:session-1');
    expect(isSameSessionToken(A1, A1_REFRESHED)).toBe(true);
    expect(isSameSessionToken(A1, A2)).toBe(false);
    expect(isSameSessionToken(A1, B1)).toBe(false);
    expect(isSameSessionToken('jwt-first', 'jwt-second')).toBe(false);
    expect(isSameSessionToken('', A1)).toBe(false);
  });
});

describe('TOKEN_REFRESHED reaches every registered socket', () => {
  it('fans out, survives a throwing socket and stops after unregister', async () => {
    const m = await import('../../src/lib/socketTokenRenewal');
    const a = vi.fn();
    const bad = vi.fn(() => {
      throw new Error('closed');
    });
    const stopA = m.onSessionTokenRefreshed(a);
    m.onSessionTokenRefreshed(bad);
    await vi.waitFor(() => expect(authListeners).toHaveLength(1));
    authListeners[0]('TOKEN_REFRESHED', { access_token: A1_REFRESHED });
    authListeners[0]('SIGNED_IN', { access_token: B1 });
    expect(a).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledWith(A1_REFRESHED);
    stopA();
    authListeners[0]('TOKEN_REFRESHED', { access_token: A1 });
    expect(a).toHaveBeenCalledTimes(1);
    expect(bad).toHaveBeenCalledTimes(2);
  });
});

describe('the shared multi-table socket', () => {
  it('sends AUTH_RENEW on refresh and keeps every table when one more joins with the new token', async () => {
    const { engineSocketMux } = await import('../../src/services/EngineSocketMux');
    const t1 = engineSocketMux.acquire('https://engine.example', T1, A1);
    const ws = FakeWebSocket.instances[0];
    ws._open();
    ws.onmessage?.({ data: JSON.stringify({ type: 'SUBSCRIBED', tableId: T1 }) });
    await vi.waitFor(() => expect(authListeners.length).toBeGreaterThan(0));

    authListeners.forEach((cb) => cb('TOKEN_REFRESHED', { access_token: A1_REFRESHED }));
    expect(renews(ws)).toEqual([{ type: 'AUTH_RENEW', token: A1_REFRESHED }]);

    engineSocketMux.acquire('https://engine.example', T2, A1_REFRESHED);
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    expect(t1.readyState).toBe(FakeWebSocket.OPEN);
  });

  it('a token for the same session that arrives first at a join renews instead of tearing down', async () => {
    const { engineSocketMux } = await import('../../src/services/EngineSocketMux');
    const t1 = engineSocketMux.acquire('https://engine.example', T1, A1);
    const ws = FakeWebSocket.instances[0];
    ws._open();
    ws.onmessage?.({ data: JSON.stringify({ type: 'SUBSCRIBED', tableId: T1 }) });
    // the renewal module loads lazily with the first socket
    await vi.waitFor(() => expect(authListeners.length).toBeGreaterThan(0));
    engineSocketMux.acquire('https://engine.example', T2, A1_REFRESHED);
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(renews(ws)).toEqual([{ type: 'AUTH_RENEW', token: A1_REFRESHED }]);
    expect(t1.readyState).toBe(FakeWebSocket.OPEN);
  });

  it.each([
    ['another session of the same user', A2],
    ['another user', B1],
  ])('%s still retires the transport', async (_name, other) => {
    const { engineSocketMux } = await import('../../src/services/EngineSocketMux');
    engineSocketMux.acquire('https://engine.example', T1, A1);
    const ws = FakeWebSocket.instances[0];
    ws._open();
    await vi.waitFor(() => expect(authListeners.length).toBeGreaterThan(0));
    engineSocketMux.acquire('https://engine.example', T2, other);
    await flush();
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances[FakeWebSocket.instances.length - 1].protocols).toEqual([
      'bearer',
      other,
    ]);
    expect(renews(ws)).toEqual([]);
    // and a refresh for the retired identity is never sent on the new socket
    authListeners.forEach((cb) => cb('TOKEN_REFRESHED', { access_token: A1_REFRESHED }));
    expect(renews(FakeWebSocket.instances[FakeWebSocket.instances.length - 1])).toEqual([]);
  });
});

describe.each(['table', 'channel'] as const)('the dedicated %s socket', (kind) => {
  it('sends AUTH_RENEW while open and stops after disconnect', async () => {
    localStorage.setItem('ca_ws_mux', '0');
    try {
      const { EngineStateClient, EngineChannelClient } =
        await import('../../src/services/EngineStateClient');
      const options = { baseUrl: 'https://engine.example', getToken: async () => A1 };
      const c =
        kind === 'table'
          ? new EngineStateClient({ ...options, tableId: T1, onSnapshot: () => {} })
          : new EngineChannelClient(options);
      await c.connect();
      await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
      const ws = FakeWebSocket.instances[0];
      ws._open();
      await vi.waitFor(() => expect(authListeners.length).toBeGreaterThan(0));
      await new Promise((r) => setTimeout(r, 0));
      authListeners.forEach((cb) => cb('TOKEN_REFRESHED', { access_token: A1_REFRESHED }));
      expect(renews(ws)).toEqual([{ type: 'AUTH_RENEW', token: A1_REFRESHED }]);
      c.disconnect();
      authListeners.forEach((cb) => cb('TOKEN_REFRESHED', { access_token: A1 }));
      expect(renews(ws)).toHaveLength(1);
    } finally {
      localStorage.removeItem('ca_ws_mux');
    }
  });
});
