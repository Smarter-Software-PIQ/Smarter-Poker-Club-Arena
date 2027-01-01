/**
 * LAW: E2E PASSWORD GRANT SURVIVES TRANSIENT HTML GATEWAY BLIPS (2026-12-31)
 *
 * Registry: docs/laws.d/e2e-password-grant-survives-html-gateway-blips.md
 *
 * Root cause of alert 466620 (`LiveSignInCheckFailing`, run 52982714675/1):
 * `tests/e2e/production-first-run-iphone.spec.ts` called `await res.json()` on a
 * single-shot `/auth/v1/token` call before checking HTTP status or content-type,
 * throwing `SyntaxError: Unexpected token '<', "<!doctype "... is not valid JSON`
 * during an 18-second Cloudflare HTML gateway blip (15:01:22Z–15:01:40Z).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isHarnessFault } from '../scripts/ci/classify-live-entry-checks.mjs';
import {
  createPasswordGrantFetchMjs,
  fetchPasswordGrantWithRetry,
} from '../scripts/ci/password-grant-retry.mjs';
import { createClient } from '@supabase/supabase-js';
import {
  createPasswordGrantFetch,
  requestPasswordGrantSession,
} from './e2e/support/passwordGrantSession';

/** Shaped like a session token so the auth library can read its expiry. Built here, signed by nobody. */
const unsignedToken = () =>
  [
    'header',
    Buffer.from(JSON.stringify({ exp: 9_999_999_999 })).toString('base64url'),
    'none',
  ].join('.');

const HTML_502 =
  '<!doctype html><html><head><title>502: Bad gateway</title></head><body>Cloudflare</body></html>';

describe('E2E password-grant session acquisition survives HTML gateway blips', () => {
  it('recovers cleanly across transient <!doctype html> 502/200 gateway responses without throwing SyntaxError', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const session = await requestPasswordGrantSession({
      supabaseUrl: 'https://kuklfnapbkmacvwxktbh.supabase.co/',
      publishableKey: 'sb_publishable_test',
      email: 'first-run@example.invalid',
      password: 'secret',
      retryDelaysMs: [10, 20, 30],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(HTML_502, {
            status: 502,
            headers: { 'content-type': 'text/html; charset=UTF-8' },
          });
        }
        if (calls === 2) {
          return new Response(HTML_502, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=UTF-8' },
          });
        }
        return Response.json({
          access_token: 'jwt-token-123',
          expires_in: 3600,
          user: { id: '11111111-2222-4333-8444-555555555555' },
        });
      }) as typeof fetch,
    });

    expect(calls).toBe(3);
    expect(sleeps).toEqual([10, 20]);
    expect(session.access_token).toBe('jwt-token-123');
    expect(session.user.id).toBe('11111111-2222-4333-8444-555555555555');
    expect(typeof session.expires_at).toBe('number');
  });

  it('never retries deterministic 400 credential refusals and emits [HTTP 400] classified as harness fault', async () => {
    let calls = 0;
    let caught: Error | null = null;
    try {
      await requestPasswordGrantSession({
        supabaseUrl: 'https://kuklfnapbkmacvwxktbh.supabase.co',
        publishableKey: 'sb_publishable_test',
        email: 'first-run@example.invalid',
        password: 'wrong',
        retryDelaysMs: [10, 20],
        sleep: async () => {},
        fetchImpl: (async () => {
          calls += 1;
          return Response.json({ msg: 'Invalid login credentials' }, { status: 400 });
        }) as typeof fetch,
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(calls).toBe(1);
    expect(caught?.message).toBe(
      'direct Supabase login failed [HTTP 400] (Invalid login credentials)'
    );
    expect(isHarnessFault(caught!.message)).toBe(true);
  });

  it('formats persistent upstream HTML 502 outages with [HTTP 502] and page title instead of raw SyntaxError', async () => {
    let calls = 0;
    await expect(
      requestPasswordGrantSession({
        supabaseUrl: 'https://kuklfnapbkmacvwxktbh.supabase.co',
        publishableKey: 'sb_publishable_test',
        email: 'first-run@example.invalid',
        password: 'secret',
        retryDelaysMs: [5, 5],
        sleep: async () => {},
        fetchImpl: (async () => {
          calls += 1;
          return new Response(HTML_502, {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
        }) as typeof fetch,
      })
    ).rejects.toThrow(
      'direct Supabase login failed [HTTP 502] (upstream HTML error page: 502: Bad gateway)'
    );
    expect(calls).toBe(3);
  });

  it('wires production-first-run-iphone.spec.ts and global-setup.ts through resilient password-grant transport', async () => {
    const iphoneSpec = readFileSync(
      resolve(__dirname, 'e2e/production-first-run-iphone.spec.ts'),
      'utf8'
    );
    const globalSetup = readFileSync(resolve(__dirname, 'e2e/global-setup.ts'), 'utf8');

    expect(iphoneSpec).toContain('requestPasswordGrantSession');
    expect(iphoneSpec).not.toContain('await res.json()');
    expect(globalSetup).toContain('global: { fetch: createPasswordGrantFetch() }');
    expect(globalSetup).toContain('client.auth.signInWithPassword({ email, password })');
    expect(globalSetup).toContain('[HTTP ${error.status}]');

    let calls = 0;
    const wrappedFetch = createPasswordGrantFetch({
      retryDelaysMs: [5, 5],
      sleep: async () => {},
      fetchImpl: (async () => {
        calls += 1;
        return new Response(HTML_502, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }) as typeof fetch,
    });
    const res = await wrappedFetch(
      'https://kuklfnapbkmacvwxktbh.supabase.co/auth/v1/token?grant_type=password'
    );
    expect(calls).toBe(3);
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({
      msg: 'upstream HTML error page: 502: Bad gateway',
    });
  });

  it('enforces class-wide password-grant resilience across every tests/e2e signInWithPassword caller and CI qualification script', async () => {
    const e2eRoot = resolve(__dirname, 'e2e');
    const walk = (dir: string, acc: string[] = []): string[] => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          walk(full, acc);
        } else if (/\.(ts|tsx|js|mjs)$/.test(entry)) {
          acc.push(full);
        }
      }
      return acc;
    };

    const unwiredE2eCallers: string[] = [];
    for (const file of walk(e2eRoot)) {
      const src = readFileSync(file, 'utf8');
      if (!src.includes('.signInWithPassword(')) continue;
      // Callers that construct their own Supabase client must pass createPasswordGrantFetch;
      // callers that sign in solely through an account.client minted by temporaryCustomizationAccount
      // inherit createPasswordGrantFetch from temporaryCustomizationAccount.ts.
      const constructsClient = src.includes('createClient(');
      if (constructsClient && !src.includes('createPasswordGrantFetch')) {
        unwiredE2eCallers.push(relative(e2eRoot, file));
      }
    }
    expect(unwiredE2eCallers).toEqual([]);

    for (const ciScript of [
      '../scripts/ci/production-e2e-account.mjs',
      '../scripts/ci/certify-club-create.mjs',
      '../scripts/ci/private-record-gateway-live.mjs',
      '../scripts/verification-harness/cashier-ui-proof.mjs',
    ]) {
      const src = readFileSync(resolve(__dirname, ciScript), 'utf8');
      expect(src, ciScript).toMatch(/fetchPasswordGrantWithRetry|createPasswordGrantFetchMjs/);
    }
    expect(
      readFileSync(resolve(__dirname, '../scripts/ci/qualify-agent-boundary.mjs'), 'utf8')
    ).toContain("retryTransient(()=>request('/auth/v1/token?grant_type=password'");
    expect(
      readFileSync(resolve(__dirname, '../scripts/ci/qualify-agent-assignment.mjs'), 'utf8')
    ).toContain('<(?:!doctype|html)');

    let mjsCalls = 0;
    const mjsGrant = await fetchPasswordGrantWithRetry({
      url: 'https://kuklfnapbkmacvwxktbh.supabase.co/auth/v1/token?grant_type=password',
      apikey: 'sb_publishable_test',
      email: 'cert@example.invalid',
      password: 'secret',
      delaysMs: [1, 1],
      wait: async () => {},
      fetchImpl: async () => {
        mjsCalls += 1;
        if (mjsCalls === 1) return new Response(HTML_502, { status: 502 });
        if (mjsCalls === 2) return new Response(HTML_502, { status: 200 });
        return Response.json({ access_token: 'mjs-jwt', user: { id: 'u-1' } });
      },
    });
    expect(mjsCalls).toBe(3);
    expect(mjsGrant.ok).toBe(true);
    expect(mjsGrant.session.access_token).toBe('mjs-jwt');
  });

  /* Alert 371597, 2027-01-01. Every request of a Supabase client passes through this fetch. It read
     the empty body of a successful write as a gateway fault, sent the write five times and then
     answered 502, and it replayed a sign-out into the session that sign-out had just ended. */
  describe.each([
    [
      'createPasswordGrantFetch',
      (fetchImpl: typeof fetch) =>
        createPasswordGrantFetch({ fetchImpl, retryDelaysMs: [1, 1], sleep: async () => {} }),
    ],
    [
      'createPasswordGrantFetchMjs',
      (fetchImpl: typeof fetch) =>
        createPasswordGrantFetchMjs({
          fetchImpl,
          delaysMs: [1, 1],
          wait: async () => {},
        }) as typeof fetch,
    ],
  ])('%s sends everything but the sign-in once', (_name, wrap) => {
    const base = 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const clientAnswering = (answer: (url: string) => Response) => {
      const sent: string[] = [];
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        sent.push(new URL(url).pathname);
        if (url.includes('grant_type=password'))
          return Response.json({
            access_token: unsignedToken(),
            refresh_token: 'refresh',
            token_type: 'bearer',
            expires_in: 3600,
            user: { id: '11111111-2222-4333-8444-555555555555', aud: 'authenticated' },
          });
        return answer(url);
      }) as typeof fetch;
      const client = createClient(base, 'sb_publishable_test', {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: wrap(fetchImpl) },
      });
      return { client, sent };
    };

    it.each([200, 201, 204])('a write answered %i with no body succeeded', async (status) => {
      const { client, sent } = clientAnswering(
        () => new Response(status === 204 ? null : '', { status })
      );
      const { error } = await client.from('preferences').upsert({ user_id: 'u' });
      expect(error).toBeNull();
      expect(sent).toEqual(['/rest/v1/preferences']);
    });

    it('a write that failed is reported as it was answered and never sent again', async () => {
      const { client, sent } = clientAnswering(() =>
        Response.json({ code: '57014', message: 'statement timeout' }, { status: 500 })
      );
      const { error } = await client.rpc('move_something');
      expect(error).toMatchObject({ code: '57014', message: 'statement timeout' });
      expect(sent).toEqual(['/rest/v1/rpc/move_something']);
    });

    it('a write whose connection dropped is never sent again', async () => {
      const { client, sent } = clientAnswering(() => {
        throw new TypeError('fetch failed');
      });
      const { error } = await client.from('preferences').insert({ user_id: 'u' });
      expect(error?.message).toContain('fetch failed');
      expect(sent).toEqual(['/rest/v1/preferences']);
    });

    it('a sign-out ends the session once', async () => {
      let ended = false;
      const { client, sent } = clientAnswering(() => {
        if (ended)
          return Response.json({ error_code: 'session_not_found', msg: 'gone' }, { status: 403 });
        ended = true;
        return new Response(null, { status: 204 });
      });
      await client.auth.signInWithPassword({ email: 'a@example.invalid', password: 'secret' });
      const { error } = await client.auth.signOut({ scope: 'local' });
      expect(error).toBeNull();
      expect(sent).toEqual(['/auth/v1/token', '/auth/v1/logout']);
    });
  });

  it('a named time limit still covers every request', async () => {
    const wrapped = createPasswordGrantFetch({
      requestTimeoutMs: 5,
      fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
        )) as typeof fetch,
    });
    await expect(wrapped('https://x.supabase.co/rest/v1/tables')).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });
});
