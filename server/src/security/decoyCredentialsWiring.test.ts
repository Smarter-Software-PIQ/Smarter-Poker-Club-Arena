// A decoy presented to the engine is refused exactly as any bad credential
// was, and its use is reported. Wiring proof for http/auth.ts (player bearer)
// with the real module; router.ts (internal key) and the table socket are
// pinned by tests/a-decoy-credential-alerts-once-and-opens-nothing.law.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage } from 'http';
import { createHash } from 'node:crypto';

const DECOY = 'synthetic-decoy-bearer-0123456789abcdef';
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: async () => 'alive',
}));
vi.mock('../services/supabase.js', () => ({
  supabase: { auth: { getUser: (t: string) => getUser(t) } },
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: (fn: string, a?: unknown) => rpc(fn, a) },
}));

import { authenticateRequest } from '../http/auth.js';
import { __resetDecoyCacheForTests } from './decoyCredentials.js';

const req = (token: string) =>
  ({
    url: '/api/table/state?t=1',
    headers: {
      authorization: `Bearer ${token}`,
      'x-forwarded-for': '203.0.113.5, 198.51.100.7',
      'user-agent': 'curl/8.4',
    },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as IncomingMessage;

describe('a decoy bearer at the engine', () => {
  beforeEach(() => {
    __resetDecoyCacheForTests();
    rpc
      .mockReset()
      .mockImplementation(async (fn: string) =>
        fn === 'fn_security_decoy_fingerprints'
          ? { data: [createHash('sha256').update(DECOY).digest('hex')], error: null }
          : { data: { decoy: true, alerted: true }, error: null }
      );
    getUser.mockReset().mockResolvedValue({ data: null, error: { message: 'invalid JWT' } });
  });

  it('grants nothing (the same null as any refused token) and is reported once', async () => {
    expect(await authenticateRequest(req(DECOY))).toBeNull();
    expect(await authenticateRequest(req(DECOY))).toBeNull();
    await vi.waitFor(() =>
      expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_security_decoy_record_use')).toHaveLength(1)
    );
    const [, args] = rpc.mock.calls.find(([fn]) => fn === 'fn_security_decoy_record_use')!;
    expect(args).toMatchObject({
      p_component: 'engine',
      p_route: '/api/table/state',
      p_address: '198.51.100.7',
      p_user_agent: 'curl/8.4',
    });
  });

  it('a refused bearer that is not a decoy is refused the same and reports nothing', async () => {
    expect(await authenticateRequest(req('synthetic-not-a-decoy-0123456789'))).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_security_decoy_record_use')).toHaveLength(0);
  });

  it('ignores spoofed X-Forwarded-For when the socket peer is not a trusted proxy', async () => {
    const untrustedReq = {
      url: '/api/table/state?t=1',
      headers: {
        authorization: `Bearer ${DECOY}`,
        'x-forwarded-for': '198.51.100.7, 10.0.0.1',
        'user-agent': 'curl/8.4',
      },
      socket: { remoteAddress: '203.0.113.99' },
    } as unknown as IncomingMessage;
    expect(await authenticateRequest(untrustedReq)).toBeNull();
    await vi.waitFor(() =>
      expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_security_decoy_record_use')).toHaveLength(1)
    );
    const [, args] = rpc.mock.calls.find(([fn]) => fn === 'fn_security_decoy_record_use')!;
    expect(args).toMatchObject({
      p_component: 'engine',
      p_route: '/api/table/state',
      p_address: '203.0.113.99',
      p_user_agent: 'curl/8.4',
    });
  });
});
