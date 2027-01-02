/**
 * A page that froze still takes the answer that reached it (2027-01-02).
 * The server answers on its own thread while this one is blocked past its
 * deadline, which is what a budget phone does while it draws a hand.
 */
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithRequestDeadline, RequestDeadlineError } from '../src/utils/requestDeadline';
import { deadlineSignal, startRunningDeadline } from '../src/utils/runningDeadline';

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: JSON.parse(localStorage.getItem('smarter-poker-auth')!).access_token,
          },
        },
      }),
    },
  },
  getAuthUser: async () => ({ id: 'u1' }),
}));
vi.mock('../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
  captureClientError: vi.fn(),
  isClientErrorSinkEnabled: () => false,
}));

/** Ends just before the next timers run, so an overdue timer fires before the waiting answer is read. */
const freeze = (ms: number) =>
  new Promise<void>((thawed) =>
    setImmediate(() => {
      const until = Date.now() + ms;
      while (Date.now() < until) void 0;
      thawed();
    })
  );
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a page that froze past its deadline', () => {
  let worker: Worker;
  let url = '';
  beforeAll(async () => {
    worker = new Worker(
      `const { parentPort } = require('node:worker_threads');
       let asked = 0;
       const server = require('node:http').createServer((q, r) =>
         // The test page asks permission first (OPTIONS). That is answered at once and is not the request.
         r.setHeader('access-control-allow-origin', '*') && (asked += q.method !== 'OPTIONS' && q.url === '/150' ? 1 : 0, true) &&
         setTimeout(() => r.end(q.url === '/asked' ? String(asked) : 'the engine has it'), q.method === 'OPTIONS' ? 0 : Number(q.url.slice(1)) || 0));
       server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));`,
      { eval: true }
    );
    const port = await new Promise<number>((r) => worker.once('message', r));
    url = `http://127.0.0.1:${port}/`;
    await (await fetch(`${url}0`)).text();
  });
  afterAll(() => worker.terminate());

  it('keeps an answer that arrived while it was frozen', async () => {
    const read = runWithRequestDeadline(
      async (signal) => (await fetch(`${url}150`, { signal })).text(),
      { timeoutMs: 400 }
    );
    await wait(60); // the request leaves
    await freeze(900);
    await expect(read).resolves.toBe('the engine has it');
  });

  // The chip transfer send itself (ChipTransferModal): its request carries deadlineSignal.
  it('accepts the answer to a transfer that arrived while it was frozen, and sends it once', async () => {
    const asked = async () => Number(await (await fetch(`${url}asked`)).text());
    const before = await asked();
    const send = fetch(`${url}150`, { signal: deadlineSignal(400) }).then((r) => r.text());
    await wait(60); // the request leaves, and its answer is still on the way
    await freeze(900);
    await expect(send).resolves.toBe('the engine has it');
    expect((await asked()) - before).toBe(1);
  });

  it('confirms a bet whose answer arrived while it was frozen, and sends it once', async () => {
    localStorage.setItem(
      'smarter-poker-auth',
      JSON.stringify({
        access_token: `e30.${btoa(JSON.stringify({ sub: 'u1', session_id: 's1', exp: 4102444800 }))}.sig`,
      })
    );
    await import('../src/lib/authToken');
    const api = await import('../src/services/GameServerAPI');
    api.__resetActionSpacingForTests();
    const realFetch = globalThis.fetch;
    let sends = 0;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sends++;
      const answer = await realFetch(`${url}150`, { signal: init.signal });
      await answer.text();
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });
    try {
      const bet = api.submitAction('t1', 'u1', 'call', 0, 'hand-1:turn-1');
      await wait(60);
      expect(sends).toBe(1);
      await freeze(api.ENGINE_CLOCKED_CALL_TIMEOUT_MS + 300);
      await expect(bet).resolves.toMatchObject({ success: true });
      expect(sends).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 15_000);

  it('still gives up on a server that never answers', async () => {
    const read = runWithRequestDeadline((signal) => fetch(`${url}60000`, { signal }), {
      timeoutMs: 200,
    });
    await wait(20);
    await freeze(500);
    await expect(read).rejects.toBeInstanceOf(RequestDeadlineError);
  });
});

describe('the clock itself', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('expires at exactly the asked time when the page runs normally', () => {
    const expired = vi.fn();
    startRunningDeadline(4_000, expired);
    vi.advanceTimersByTime(3_999);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('charges a freeze one step, and a hidden tab in full', () => {
    for (const [hidden, wantExpired] of [
      [false, false],
      [true, true],
    ] as const) {
      vi.stubGlobal('document', { hidden });
      const expired = vi.fn();
      const cancel = startRunningDeadline(4_000, expired);
      vi.setSystemTime(Date.now() + 10_000);
      vi.advanceTimersByTime(1_000);
      expect(expired.mock.calls.length > 0).toBe(wantExpired);
      cancel();
    }
  });

  it('ends even on a page that never stops freezing', () => {
    const expired = vi.fn();
    startRunningDeadline(4_000, expired);
    for (let i = 0; i < 12; i++) {
      vi.setSystemTime(Date.now() + 3_000);
      vi.advanceTimersByTime(1_000);
    }
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('works where AbortSignal.timeout does not exist, and nothing calls that one', () => {
    const signal = deadlineSignal(1_000);
    vi.advanceTimersByTime(1_000);
    expect(signal.reason?.name).toBe('TimeoutError');
    const found = spawnSync(
      'grep',
      ['-rlE', String.raw`AbortSignal\.timeout\(`, 'src', '--include=*.ts', '--include=*.tsx'],
      { encoding: 'utf8' }
    );
    expect(found.stdout.trim()).toBe('');
  });
});
