/**
 * A REFRESHED TOKEN RENEWS A LIVE SOCKET (2026-12-10).
 *
 * Every socket is re-checked against GoTrue with the bearer it holds, and
 * GoTrue refuses an EXPIRED token as definitively as a revoked one. With the
 * one-hour access tokens a revoked session should get, every table and
 * channel socket would be closed with 4401 within the hour and rebuilt
 * mid-hand. The client now sends AUTH_RENEW with its refreshed token; these
 * pin that renewal keeps a live session's socket open and can never keep a
 * dead one open, change whose socket it is, or flood GoTrue.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renewConnectionToken,
  runReauthSweep,
  RENEW_MIN_INTERVAL_MS,
  type TokenVerdict,
} from './wsHelpers.js';

const OLD = 'aaa.bbb.ccc';
const NEW = 'ddd.eee.fff';
const conn = () => ({ userId: 'u1', token: OLD, nextReauthAt: 0 });
const ok = (userId = 'u1'): TokenVerdict => ({ userId });

describe('renewConnectionToken', () => {
  it('adopts a token that verifies now for the same user', async () => {
    const c = conn();
    const verify = vi.fn(async () => ok());
    await expect(renewConnectionToken(c, NEW, verify, 1_000_000)).resolves.toBe('renewed');
    expect(verify).toHaveBeenCalledWith(NEW);
    expect(c.token).toBe(NEW);
  });

  it('never changes whose socket it is', async () => {
    const c = conn();
    await expect(renewConnectionToken(c, NEW, async () => ok('u2'), 1_000_000)).resolves.toBe(
      'ignored'
    );
    expect(c.token).toBe(OLD);
  });

  it.each([
    ['a revoked session', { denied: 'invalid', code: 'session_not_found' } as TokenVerdict],
    ['an auth outage', { denied: 'unavailable', code: 'http_503' } as TokenVerdict],
    ['the legacy null verdict', null],
  ])('keeps the old token on %s, so the sweep still decides', async (_name, verdict) => {
    const c = conn();
    await expect(renewConnectionToken(c, NEW, async () => verdict, 1_000_000)).resolves.toBe(
      'ignored'
    );
    expect(c.token).toBe(OLD);
  });

  it('ignores garbage without asking GoTrue', async () => {
    const verify = vi.fn(async () => ok());
    for (const t of [undefined, 42, '', 'not-a-jwt', `${'a'.repeat(9000)}.b.c`, OLD]) {
      await expect(renewConnectionToken(conn(), t, verify, 1_000_000)).resolves.toBe('ignored');
    }
    expect(verify).not.toHaveBeenCalled();
  });

  it('a verifier that throws is "could not ask", not a renewal', async () => {
    const c = conn();
    await expect(
      renewConnectionToken(
        c,
        NEW,
        async () => {
          throw new Error('boom');
        },
        1_000_000
      )
    ).resolves.toBe('ignored');
    expect(c.token).toBe(OLD);
  });

  it('is throttled per socket and single-flight', async () => {
    const c = conn();
    let release!: (v: TokenVerdict) => void;
    const verify = vi.fn(() => new Promise<TokenVerdict>((r) => (release = r)));
    const first = renewConnectionToken(c, NEW, verify, 1_000_000);
    await expect(
      renewConnectionToken(c, 'ggg.hhh.iii', verify, 1_000_000 + RENEW_MIN_INTERVAL_MS)
    ).resolves.toBe('throttled');
    release(ok());
    await expect(first).resolves.toBe('renewed');
    await expect(renewConnectionToken(c, 'ggg.hhh.iii', verify, 1_000_001)).resolves.toBe(
      'throttled'
    );
    expect(verify).toHaveBeenCalledTimes(1);
  });
});

describe('the sweep re-checks the renewed token, not the expired one', () => {
  it('a live session that renewed stays open after its first token expires', async () => {
    const c = conn();
    const connections = new Map([['ws', c]]);
    // GoTrue: the old token has expired, the new one is good.
    const verify = vi.fn(
      async (t: string): Promise<TokenVerdict> =>
        t === OLD ? { denied: 'invalid', code: 'bad_jwt' } : ok()
    );
    await renewConnectionToken(c, NEW, verify, 1_000_000);
    const close = vi.fn();
    runReauthSweep({
      now: 2_000_000,
      connections,
      path: () => 'multi',
      verify,
      close,
      intervalMs: 300_000,
      maxPerSweep: 10,
      closeCode: 4401,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(verify).toHaveBeenLastCalledWith(NEW);
    expect(close).not.toHaveBeenCalled();
  });
});

describe('every socket accepts AUTH_RENEW', () => {
  const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
  it.each([
    ['EngineWebSocketServer.ts', 2],
    ['ChannelWebSocketServer.ts', 1],
  ])('%s', (file, handlers) => {
    const src = read(file);
    expect(src.match(/case 'AUTH_RENEW':/g)?.length).toBe(handlers);
    expect(src.match(/renewConnectionToken\(conn,/g)?.length).toBe(handlers);
  });

  it('PrivateRecordGateway.ts', () => {
    const src = read('PrivateRecordGateway.ts');
    expect(src).toMatch(/message\.type === 'AUTH_RENEW'/);
    expect(src).toMatch(/renewConnectionToken\(peer,/);
    expect(src).toMatch(/this\.dependencies\.authorize\(peer\.token, userId, topic\)/);
  });
});
