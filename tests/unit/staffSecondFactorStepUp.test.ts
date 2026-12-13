/**
 * A STAFF DOOR THAT ASKS FOR THE SECOND FACTOR GETS IT, AND IS RETRIED ONCE
 * (2026-12-11).
 *
 * Migration 20261211030036 makes ten club staff doors refuse an aal1 caller
 * with SQLSTATE P0428 SECOND_FACTOR_REQUIRED once that role's policy row is
 * ON. Before this change nothing in the client understood that refusal: the
 * owner saw a raw error and had no way to reach aal2, so turning any row ON
 * would have locked every owner out. These cases drive the real Supabase
 * client (src/lib/supabase.ts) through a stubbed network:
 *   - refused -> the step-up runs -> the SAME call is sent again exactly once,
 *     carrying the aal2 token, and the caller gets the success;
 *   - the step-up not finished (a wrong code, then Cancel) -> no retry;
 *   - a second refusal after the retry -> no second prompt, no third send;
 *   - any other refusal -> no prompt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const RPC = '/rest/v1/rpc/fn_admin_remove_player_chips';
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = () =>
  json(400, {
    code: 'P0428',
    message: 'SECOND_FACTOR_REQUIRED: confirm your authenticator code before this staff action',
    hint: 'Sign in again with your second factor (aal2).',
  });

type Call = { url: string; auth: string | null; body: string | null };
let calls: Call[] = [];
let answers: Array<() => Response> = [];

let supabase: typeof import('../../src/lib/supabase').supabase;
let stepUp: typeof import('../../src/lib/secondFactor/stepUpFetch');

beforeAll(async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://unit.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
  ({ supabase } =
    await vi.importActual<typeof import('../../src/lib/supabase')>('../../src/lib/supabase'));
  stepUp = await import('../../src/lib/secondFactor/stepUpFetch');
});

beforeEach(() => {
  calls = [];
  answers = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/rest/v1/rpc/')) {
      calls.push({
        url,
        auth: new Headers(init?.headers).get('Authorization'),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      const next = answers.shift();
      return next ? next() : json(500, { message: 'unexpected extra call' });
    }
    return json(200, {});
  });
});

afterAll(() => vi.unstubAllEnvs());

afterEach(() => {
  vi.restoreAllMocks();
  stepUp._setAskForTests(null);
});

describe('a guarded door that answers SECOND_FACTOR_REQUIRED', () => {
  it('runs the step-up, then sends the same call once more with the aal2 token', async () => {
    const ask = vi.fn(async () => 'aal2-access-token');
    stepUp._setAskForTests(ask);
    answers = [refusal, () => json(200, { ok: true })];

    const { data, error } = await supabase.rpc('fn_admin_remove_player_chips', {
      p_club_id: 'c',
      p_amount: 25,
    });

    expect(error).toBeNull();
    expect(data).toEqual({ ok: true });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.url.endsWith(RPC))).toBe(true);
    expect(calls[1].auth).toBe('Bearer aal2-access-token');
    expect(calls[1].body).toBe(calls[0].body);
  });

  it('a step-up that never verifies (wrong code, then Cancel) is not retried', async () => {
    const ask = vi.fn(async () => null);
    stepUp._setAskForTests(ask);
    answers = [refusal];

    const { data, error } = await supabase.rpc('fn_admin_remove_player_chips', { p_amount: 25 });

    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(data).toBeNull();
    expect(error?.code).toBe('P0428');
  });

  it('a refusal after the retry comes back to the caller: no second prompt, no third send', async () => {
    const ask = vi.fn(async () => 'aal2-access-token');
    stepUp._setAskForTests(ask);
    answers = [refusal, refusal];

    const { error } = await supabase.rpc('fn_admin_remove_player_chips', { p_amount: 25 });

    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(error?.code).toBe('P0428');
  });

  it('any other refusal opens no prompt and is not retried', async () => {
    const ask = vi.fn(async () => 'aal2-access-token');
    stepUp._setAskForTests(ask);
    answers = [() => json(400, { code: 'P0001', message: 'insufficient_balance' })];

    const { error } = await supabase.rpc('fn_admin_remove_player_chips', { p_amount: 25 });

    expect(ask).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(error?.message).toBe('insufficient_balance');
  });

  it('two doors refused together share one prompt and each is retried once', async () => {
    let release: (t: string) => void = () => {};
    const ask = vi.fn(() => new Promise<string | null>((r) => (release = r)));
    stepUp._setAskForTests(ask);
    answers = [refusal, refusal, () => json(200, { a: 1 }), () => json(200, { b: 2 })];

    // A PostgREST builder only sends when it is awaited: start both now.
    const first = Promise.resolve(supabase.rpc('fn_admin_remove_player_chips', { p_amount: 1 }));
    const second = Promise.resolve(supabase.rpc('fn_admin_remove_player_chips', { p_amount: 2 }));
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    release('aal2-access-token');
    const results = await Promise.all([first, second]);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(4);
    expect(results.every((r) => r.error === null)).toBe(true);
  });

  it('with no dialog registered nobody is asked and the refusal stands', async () => {
    stepUp._setAskForTests(null);
    delete (globalThis as Record<string, unknown>)[stepUp.ASK_SLOT];
    answers = [refusal];
    const { error } = await supabase.rpc('fn_admin_remove_player_chips', { p_amount: 25 });
    expect(calls).toHaveLength(1);
    expect(error?.code).toBe('P0428');
  });

  it('src/main.tsx registers the dialog lazily in the slot the transport reads', () => {
    const main = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');
    expect(main).toContain(`.${stepUp.ASK_SLOT} = () =>`);
    expect(main).toMatch(/import\('\.\/lib\/secondFactor\/stepUpHost'\)/);
    const fetchSrc = readFileSync(
      resolve(process.cwd(), 'src/lib/secondFactor/stepUpFetch.ts'),
      'utf8'
    );
    expect(fetchSrc).not.toMatch(/import\(['"]\.\/stepUpHost['"]\)/);
  });

  it('src/lib/supabase.ts keeps the step-up lazy, extracts Request.url, and resends without it', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    expect(src).toMatch(/await import\('\.\/secondFactor\/stepUpFetch'\)/);
    expect(src).toMatch(/sendRest\(i, n, false\)/);
    expect(src).not.toMatch(/^import .*secondFactor/m);
    expect(src).not.toMatch(/\/rest\/v1\/rpc\/.*\.test\(String\(input\)\)/);
  });

  it('preserves Request headers on retry and skips resend if AbortSignal aborts while waiting for the code', async () => {
    const resend = vi.fn(async (_i: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      return json(200, {
        auth: h.get('Authorization'),
        apikey: h.get('apikey'),
        prefer: h.get('Prefer'),
      });
    });

    stepUp._setAskForTests(async () => 'aal2-next');
    const req = new Request('https://unit.supabase.co/rest/v1/rpc/fn_club_bank_send', {
      method: 'POST',
      headers: { apikey: 'pub-key', Prefer: 'return=representation', Authorization: 'Bearer old' },
    });
    const out = await stepUp.stepUpWhenAsked(req, undefined, refusal(), resend);
    expect(resend).toHaveBeenCalledTimes(1);
    expect(await out.json()).toEqual({
      auth: 'Bearer aal2-next',
      apikey: 'pub-key',
      prefer: 'return=representation',
    });

    // Aborting while the step-up dialog is open prevents resending the cancelled request.
    resend.mockClear();
    const ctrl = new AbortController();
    let release!: (t: string | null) => void;
    stepUp._setAskForTests(() => new Promise((r) => (release = r)));
    const pending = stepUp.stepUpWhenAsked(
      'https://unit.supabase.co/rest/v1/rpc/fn_club_bank_send',
      { signal: ctrl.signal },
      refusal(),
      resend
    );
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    ctrl.abort();
    release('aal2-late');
    const abortedResp = await pending;
    expect(resend).not.toHaveBeenCalled();
    expect(abortedResp.status).toBe(400);
  });

  it('stepUpHost auto-closes and resolves null when sign-out occurs while the dialog is open', async () => {
    const { act } = await import('@testing-library/react');
    const { askForSecondFactor } = await import('../../src/lib/secondFactor/stepUpHost');
    let fireSignOut: (() => void) | null = null;
    const fakeMfa = {
      listFactors: vi.fn(() => new Promise(() => {})),
      challenge: vi.fn(),
      verify: vi.fn(),
      enroll: vi.fn(),
      unenroll: vi.fn(),
    };
    let promise!: Promise<string | null>;
    act(() => {
      promise = askForSecondFactor(fakeMfa as never, (cb) => {
        fireSignOut = cb;
        return () => {
          fireSignOut = null;
        };
      });
    });
    expect(document.querySelector('[data-second-factor-host]')).not.toBeNull();
    await act(async () => {
      fireSignOut?.();
      expect(await promise).toBeNull();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(document.querySelector('[data-second-factor-host]')).toBeNull();
  });
});
