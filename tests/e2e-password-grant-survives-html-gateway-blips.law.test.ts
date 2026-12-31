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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isHarnessFault } from '../scripts/ci/classify-live-entry-checks.mjs';
import {
  createPasswordGrantFetch,
  requestPasswordGrantSession,
} from './e2e/support/passwordGrantSession';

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
    const res = await wrappedFetch('https://kuklfnapbkmacvwxktbh.supabase.co/auth/v1/token');
    expect(calls).toBe(3);
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({
      msg: 'upstream HTML error page: 502: Bad gateway',
    });
  });
});
