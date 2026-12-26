/**
 * One reply the gateway lost held a whole table for the full 15 second request
 * deadline (December 24 and 25 2026: eight late tournament hands, 2.1 s to
 * 12.3 s over). See lateReplyAskAgain.ts for each hand.
 *
 * These run the engine's real bounded fetch (client.ts) over a transport that
 * loses a reply, so they fail on the code that shipped before this file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ fetches: [] as Array<typeof fetch> }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => {
    captured.fetches.push(options.global.fetch);
    return {};
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));

import './client.js';
import { runWithCashCriticalDbScope, runWithTournamentDataAuthority } from './dataActorContext.js';
import {
  LATE_REPLY_ASK_AGAIN_AT_MS,
  LATE_REPLY_MAX_COPIES_IN_FLIGHT,
  lateReplyPrometheusLines,
  lateReplyTotals,
  mayAskAgain,
  resetLateReplyTotalsForTests,
  runAsATablesOwnLoop,
} from './lateReplyAskAgain.js';

const REST = 'https://example.test/rest/v1';
const POST_COMMIT = `${REST}/rpc/fn_ca_hand_post_commit_with_f06_receipt`;
const ROSTER = `${REST}/table_seats?select=id&left_at=is.null`;
const EVENT = {
  tournamentId: '00000000-0000-4000-8000-000000000001',
  leaseGeneration: '00000000-0000-4000-8000-000000000002',
};
const FIRST = LATE_REPLY_ASK_AGAIN_AT_MS[0];
const SECOND = LATE_REPLY_ASK_AGAIN_AT_MS[1];

/** The newest full definition of a function in the migrations, comments removed. */
function newestBody(schema: string, fn: string): string {
  const dir = new URL('../../../../supabase/migrations/', import.meta.url);
  const head = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:${schema}\\.)${schema === 'public' ? '?' : ''}${fn}\\s*\\(`,
    'gi'
  );
  let body = '';
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const text = readFileSync(new URL(file, dir), 'utf8');
    if (!text.includes(fn)) continue;
    for (const found of text.matchAll(head)) {
      const rest = text.slice(found.index);
      const tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const from = tag.index + tag[0].length;
      body = rest.slice(from, rest.indexOf(tag[1], from));
    }
  }
  return body.replace(/--.*$/gm, '');
}

type Sent = { signal: AbortSignal; answer: (response: Response) => void; fail: (e: Error) => void };
let sent: Sent[] = [];

const engineFetch = (url: string, init?: RequestInit) => captured.fetches[0](url, init);
const inEvent = <T>(work: () => Promise<T>): Promise<T> =>
  runWithTournamentDataAuthority(EVENT, work) as Promise<T>;
const outcomeOf = (request: Promise<Response>) => {
  const seen: { value: unknown } = { value: 'waiting' };
  void request.then(
    async (response) => {
      seen.value = `${response.status} ${await response.text()}`;
    },
    (error: Error) => {
      seen.value = error.message;
    }
  );
  return seen;
};

beforeEach(() => {
  sent = [];
  resetLateReplyTotalsForTests();
  vi.useFakeTimers({ now: new Date('2026-12-25T18:00:00Z') });
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init.signal!;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          sent.push({ signal, answer: resolve, fail: reject });
        })
    )
  );
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(60_000);
  expect(lateReplyTotals().inFlight).toBe(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a lost reply costs a table one second, not the whole deadline', () => {
  it('the hand after a lost post-commit reply: the copy answers and the dead request is dropped', async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(POST_COMMIT, { method: 'POST', body: '{}' })));
    await vi.advanceTimersByTimeAsync(FIRST - 1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response('{"ok":true,"already_completed":true}'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 {"ok":true,"already_completed":true}');
    expect(sent[0].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(lateReplyTotals()).toMatchObject({ asked: 1, copy_won: 1, capped: 0 });
  });

  it('a post-commit door is asked again whatever scope sent it', async () => {
    const seen = outcomeOf(engineFetch(POST_COMMIT, { method: 'POST', body: '{}' }));
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response('{}'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 {}');
  });

  // December 25, 9:49:57 PM CST: table 1e15eefa waited 18 s on this read. It was not on the list.
  it('the operator floor, read before every hand, is asked again whatever scope sent it', async () => {
    const seen = outcomeOf(
      engineFetch(`${REST}/rpc/fn_ca_operator_floor_state`, { method: 'POST', body: '{}' })
    );
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response('{"hold":null,"close":null}'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 {"hold":null,"close":null}');
    expect(sent[0].signal.aborted).toBe(true);
  });

  it.each(['fn_cash_seat_moves_pending', 'fn_nit_status'])(
    'the cash boundary read %s is asked again while its table waits, and only then',
    (rpc) => {
      expect(mayAskAgain(`${REST}/rpc/${rpc}`, 'POST', true)).toBe(true);
      expect(mayAskAgain(`${REST}/rpc/${rpc}`, 'POST', false)).toBe(false);
    }
  );

  it.each(['event', 'cash'] as const)('a roster read a table waits on (%s)', async (scope) => {
    const ask = () => engineFetch(ROSTER);
    const seen = outcomeOf(
      scope === 'event' ? inEvent(ask) : (runWithCashCriticalDbScope(ask) as Promise<Response>)
    );
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response('[]'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 []');
  });

  // December 25, 9:49:50 PM CST: a cash table waited 17.0 s on fn_nit_status, another 13.5 s on its hand number.
  it.each([
    ['fn_nit_status', 'POST'],
    ['fn_cash_seat_moves_pending', 'POST'],
    ['fn_next_hand_number', 'POST'],
    ['', 'GET'],
  ])("a cash table's own loop asks again (%s %s), with no scope named", async (rpc, method) => {
    const url = rpc === '' ? ROSTER : `${REST}/rpc/${rpc}`;
    const seen = outcomeOf(
      runAsATablesOwnLoop(async () => {
        await Promise.resolve();
        return engineFetch(url, { method });
      })
    );
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response('[]'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 []');
  });

  it('every table starts its dealing loop as a table that waits', () => {
    const base = readFileSync(
      new URL('../../engine/ServerTableEngineBase.ts', import.meta.url),
      'utf8'
    );
    const starts = [...base.matchAll(/this\.dealingLoop\(\)/g)];
    expect(starts).toHaveLength(1);
    expect(base).toContain('runAsATablesOwnLoop(() => this.dealingLoop())');
  });

  it('two replies lost in a row: the second copy answers', async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(ROSTER)));
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(sent).toHaveLength(3);
    sent[2].answer(new Response('[]'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 []');
    expect(sent.slice(0, 2).every((s) => s.signal.aborted)).toBe(true);
  });

  it('both copies land inside the 3,350 ms a folded hand is owed', () => {
    expect(LATE_REPLY_ASK_AGAIN_AT_MS).toHaveLength(2);
    expect(Math.max(...LATE_REPLY_ASK_AGAIN_AT_MS)).toBeLessThan(3_350);
  });
});

describe('what a copy can never do', () => {
  it('a reply on time sends no copy', async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(ROSTER)));
    await vi.advanceTimersByTimeAsync(FIRST - 1);
    sent[0].answer(new Response('[]'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.value).toBe('200 []');
    expect(sent).toHaveLength(1);
  });

  it("a copy's refusal is not the answer; the original's still is", async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(POST_COMMIT, { method: 'POST' })));
    await vi.advanceTimersByTimeAsync(FIRST);
    sent[1].answer(new Response('{"code":"55P03"}', { status: 409 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('waiting');
    sent[0].answer(new Response('{"ok":true}'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 {"ok":true}');
    expect(lateReplyTotals().copy_won).toBe(0);
  });

  it('an original that fails after a copy was sent leaves the copy to answer', async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(ROSTER)));
    await vi.advanceTimersByTimeAsync(FIRST);
    sent[0].fail(new TypeError('fetch failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('waiting');
    sent[1].answer(new Response('[]'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('200 []');
  });

  it('nothing answers: the same 15 second deadline, the same error, every request closed', async () => {
    const seen = outcomeOf(inEvent(() => engineFetch(ROSTER)));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(seen.value).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toBe('supabase_timeout');
    expect(sent).toHaveLength(3);
    expect(sent.every((s) => s.signal.aborted)).toBe(true);
    expect(lateReplyTotals().inFlight).toBe(0);
  });

  it("the caller's own cancellation closes the original and the copy", async () => {
    const caller = new AbortController();
    const seen = outcomeOf(inEvent(() => engineFetch(ROSTER, { signal: caller.signal })));
    await vi.advanceTimersByTimeAsync(FIRST);
    caller.abort(new Error('owner_cancelled'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.value).toBe('owner_cancelled');
    expect(sent.every((s) => s.signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a slow database is not sent more than the cap in copies', async () => {
    const many = LATE_REPLY_MAX_COPIES_IN_FLIGHT + 4;
    const all = Array.from({ length: many }, () =>
      outcomeOf(
        runWithCashCriticalDbScope(() =>
          engineFetch(POST_COMMIT, { method: 'POST' })
        ) as Promise<Response>
      )
    );
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(many + LATE_REPLY_MAX_COPIES_IN_FLIGHT);
    expect(lateReplyTotals()).toMatchObject({
      asked: LATE_REPLY_MAX_COPIES_IN_FLIGHT,
      capped: 4,
      inFlight: LATE_REPLY_MAX_COPIES_IN_FLIGHT,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(all.every((seen) => seen.value === 'supabase_timeout')).toBe(true);
  });
});

// December 25, 9:49:50 PM CST: 8 of the 20 late tournament hands waited on their own save.
describe('a lost hand save is asked again, and only "saved" ends the wait', () => {
  const COMMIT = `${REST}/rpc/fn_ca_commit_hand_submission`;
  const RETAIN = `${REST}/rpc/fn_ca_retain_hand_submission`;
  const SAVED = '{"success":true,"atomic_hand_commit":true,"replay":true}';
  const REFUSED = '{"success":false,"atomic_hand_commit":false,"reason":"hand_lease_stale"}';
  const save = (url = COMMIT) => outcomeOf(engineFetch(url, { method: 'POST', body: '{}' }));
  const tick = () => vi.advanceTimersByTimeAsync(0);

  it.each([
    [COMMIT, SAVED],
    [RETAIN, '{"retained":true,"replay":true}'],
  ])('%s: the copy says saved', async (url, body) => {
    const seen = save(url);
    await vi.advanceTimersByTimeAsync(FIRST);
    expect(sent).toHaveLength(2);
    sent[1].answer(new Response(body));
    await tick();
    expect(seen.value).toBe(`200 ${body}`);
    expect(sent[0].signal.aborted).toBe(true);
  });

  it('a save on time is sent once, and an early refusal is heard at once', async () => {
    const seen = save();
    sent[0].answer(new Response(REFUSED));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen.value).toBe(`200 ${REFUSED}`);
    expect(sent).toHaveLength(1);
  });

  it("a copy's refusal inside a 200 is not the answer", async () => {
    const seen = save();
    await vi.advanceTimersByTimeAsync(FIRST);
    sent[1].answer(new Response(REFUSED));
    await tick();
    expect(seen.value).toBe('waiting');
    sent[0].answer(new Response(SAVED));
    await tick();
    expect(seen.value).toBe(`200 ${SAVED}`);
  });

  it.each([200, 409])(
    "the original's own refusal (%i) waits for the copy that may have saved it",
    async (status) => {
      const seen = save();
      await vi.advanceTimersByTimeAsync(FIRST);
      sent[0].answer(new Response(REFUSED, { status }));
      await tick();
      expect(seen.value).toBe('waiting');
      sent[1].answer(new Response(SAVED));
      await tick();
      expect(seen.value).toBe(`200 ${SAVED}`);
    }
  );

  it("everyone refused: the original's refusal is the answer", async () => {
    const seen = save();
    await vi.advanceTimersByTimeAsync(FIRST);
    sent[0].answer(new Response(REFUSED));
    sent[1].answer(new Response('{"code":"55P03"}', { status: 409 }));
    await tick();
    expect(seen.value).toBe(`200 ${REFUSED}`);
  });

  it('a refusal beside a copy that died is an unknown outcome, so the caller sends the save again', async () => {
    const seen = save();
    await vi.advanceTimersByTimeAsync(FIRST);
    sent[0].answer(new Response(REFUSED));
    sent[1].fail(new TypeError('fetch failed'));
    await tick();
    expect(seen.value).toBe('fetch failed');
  });

  it('a refusal beside a copy that never answers ends at the same deadline, unknown', async () => {
    const seen = save();
    await vi.advanceTimersByTimeAsync(SECOND);
    sent[0].answer(new Response(REFUSED));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(seen.value).toBe('supabase_timeout');
  });

  it('the database still serialises two copies of one save before anything else', () => {
    const lock = newestBody('smarter_private', 'assert_retained_hand_submission');
    expect(lock).toMatch(
      /^\s*DECLARE[^;]*;[^;]*;\s*BEGIN\s+PERFORM pg_advisory_xact_lock\(hashtextextended\('hand:submission:'/
    );
    const retain = newestBody('public', 'fn_ca_retain_hand_submission');
    expect(retain.indexOf('assert_retained_hand_submission(')).toBeGreaterThan(0);
    expect(retain.indexOf('assert_retained_hand_submission(')).toBeLessThan(
      retain.search(/INSERT INTO/i)
    );
    expect(retain).toContain("'replay',true");
    const settle = newestBody('public', 'fn_ca_commit_hand_settlement');
    expect(settle.indexOf('assert_retained_hand_submission(')).toBeGreaterThan(0);
    expect(settle.indexOf('assert_retained_hand_submission(')).toBeLessThan(
      settle.indexOf('fn_ca_commit_hand_settlement_exact_before_obligations(')
    );
  });
});

describe('only a request that is safe to send twice', () => {
  it.each(['fn_ca_operator_floor_state', 'fn_cash_seat_moves_pending', 'fn_nit_status'])(
    'the newest %s in the migrations only reads',
    (rpc) => {
      const body = newestBody('public', rpc);
      expect(body).toMatch(/\bselect\b/i);
      expect(body).not.toMatch(
        /\b(insert|update|delete|merge|nextval|set_config|perform|execute)\b|pg_(try_)?advisory/i
      );
    }
  );

  it.each([
    'fn_ca_commit_hand_settlement',
    'process_tournament_rebuy',
    'fn_eliminate_tournament_player_atomic',
    'atomic_table_buyin',
  ])('%s is never repeated', async (rpc) => {
    const seen = outcomeOf(inEvent(() => engineFetch(`${REST}/rpc/${rpc}`, { method: 'POST' })));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.value).toBe('supabase_timeout');
  });

  it('a table write is never repeated, and a read nobody waits on is not either', () => {
    for (const verb of ['POST', 'PATCH', 'DELETE', 'PUT'])
      expect(mayAskAgain(ROSTER, verb, true)).toBe(false);
    expect(mayAskAgain(ROSTER, 'GET', true)).toBe(true);
    expect(mayAskAgain(ROSTER, 'HEAD', true)).toBe(true);
    expect(mayAskAgain(ROSTER, 'GET', false)).toBe(false);
    expect(mayAskAgain(`${REST}/rpc/fn_get_satellite_qualifier_state`, 'POST', true)).toBe(true);
    expect(mayAskAgain(`${REST}/rpc/fn_get_satellite_qualifier_state`, 'POST', false)).toBe(false);
    expect(mayAskAgain('https://example.test/auth/v1/user', 'GET', true)).toBe(false);
  });
});

it('publishes every outcome from the first scrape', () => {
  const text = lateReplyPrometheusLines().join('\n');
  for (const outcome of ['asked', 'copy_won', 'capped'])
    expect(text).toContain(`poker_db_late_reply_total{outcome="${outcome}"} 0`);
});
