/**
 * A LATE PURCHASE IS ASKED FOR AGAIN, AND CHARGED ONCE (2026-12-26).
 *
 * A purchase or a seat move whose reply the gateway lost used to be waited for
 * until the 15 second deadline, and the caller then did not know whether the
 * player had paid. Each of these doors writes a receipt under a key the
 * request carries, so the same request sent again is answered from it.
 *
 *  1. Only a request that names its receipt is copied.
 *  2. Every engine caller of these doors names it.
 *  3. A refusal says nothing while another copy is open; a lost copy makes
 *     the outcome unknown, never refused.
 *  4. A purchase copy waits longer than a table's read does.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KEYED_WRITE_DOORS,
  LATE_REPLY_ASK_AGAIN_AT_MS,
  PURCHASE_ASK_AGAIN_AT_MS,
  askAgainAtMs,
  askAgainWhenTheReplyIsLate,
  mayAskAgain,
  savedAnswer,
} from './lateReplyAskAgain.js';

const url = (rpc: string) => `https://db.example/rest/v1/rpc/${rpc}`;
const KEYED: Record<string, object> = {
  process_tournament_rebuy: { p_rebuy_type: 'rebuy', p_client_token: 'horse:12' },
  fn_process_tournament_horse_addons_batch: { p_horse_ids: ['a'] },
  atomic_table_buyin: { p_idempotency_key: 'k' },
  fn_horse_fund_from_treasury: { p_op_id: 'k' },
  fn_move_tournament_player: { p_request_id: 'k' },
  fn_move_tournament_players_batch: { p_moves: [{ request_id: 'k' }] },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('a late purchase is asked for again', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-05T18:00:00Z'));
  });
  afterEach(() => void vi.useRealTimers());

  it('covers exactly the doors that write their own receipt', () => {
    expect([...KEYED_WRITE_DOORS.keys()].sort()).toEqual(Object.keys(KEYED).sort());
    for (const [rpc, body] of Object.entries(KEYED))
      expect(mayAskAgain(url(rpc), 'POST', false, JSON.stringify(body)), rpc).toBe(true);
  });

  it.each([
    ['process_tournament_rebuy', { p_rebuy_type: 'rebuy' }],
    ['process_tournament_rebuy', { p_rebuy_type: 'reentry', p_client_token: ' ' }],
    ['atomic_table_buyin', { p_amount: 5 }],
    ['atomic_table_buyin', { p_idempotency_key: null }],
    ['fn_horse_fund_from_treasury', {}],
    ['fn_move_tournament_player', {}],
    ['fn_move_tournament_players_batch', { p_moves: [{ request_id: 'k' }, {}] }],
    ['fn_move_tournament_players_batch', { p_moves: [] }],
  ])('%s without its key is never copied', (rpc, body) => {
    expect(mayAskAgain(url(rpc), 'POST', true, JSON.stringify(body))).toBe(false);
    expect(mayAskAgain(url(rpc), 'POST', true, undefined)).toBe(false);
    expect(mayAskAgain(url(rpc), 'POST', true, '{')).toBe(false);
  });

  it('a purchase copy waits out a rush; a parked table does not', () => {
    const at = (rpc: string) => askAgainAtMs(url(rpc), JSON.stringify(KEYED[rpc]));
    expect(at('process_tournament_rebuy')).toBe(PURCHASE_ASK_AGAIN_AT_MS);
    expect(at('fn_move_tournament_player')).toBe(LATE_REPLY_ASK_AGAIN_AT_MS);
    expect(Math.min(...PURCHASE_ASK_AGAIN_AT_MS)).toBeGreaterThanOrEqual(5_000);
    expect(Math.max(...PURCHASE_ASK_AGAIN_AT_MS)).toBeLessThan(15_000);
  });

  const run = (rpc: string, answers: Array<Promise<Response>>) => {
    const body = JSON.stringify(KEYED[rpc]);
    let sent = 0;
    const result = askAgainWhenTheReplyIsLate(
      () => answers[sent++] ?? new Promise<Response>(() => {}),
      new AbortController().signal,
      savedAnswer(url(rpc), body),
      askAgainAtMs(url(rpc), body)
    );
    result.catch(() => {});
    return { result, sent: () => sent };
  };
  const never = () => new Promise<Response>(() => {});

  it('the copy answers a purchase whose reply was lost', async () => {
    const r = run('process_tournament_rebuy', [never(), Promise.resolve(json({ success: true }))]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(r.sent()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await r.result).response.json()).toEqual({ success: true });
    expect(r.sent()).toBe(2);
  });

  it('a refusal waits for the open copy, which may be the one that bought', async () => {
    let refuse!: (r: Response) => void;
    let buy!: (r: Response) => void;
    const r = run('fn_horse_fund_from_treasury', [
      new Promise((resolve) => (refuse = resolve)),
      new Promise((resolve) => (buy = resolve)),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    refuse(json({ success: false, error: 'rebuy_already_pending' }));
    await vi.advanceTimersByTimeAsync(0);
    buy(json({ success: true }));
    expect(await (await r.result).response.json()).toEqual({ success: true });
  });

  it('a refusal while a copy was lost is unknown, not refused', async () => {
    let refuse!: (r: Response) => void;
    let lose!: (e: Error) => void;
    const r = run('process_tournament_rebuy', [
      new Promise((resolve) => (refuse = resolve)),
      new Promise((_, reject) => (lose = reject)),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    refuse(json({ message: 'Insufficient' }, 400));
    lose(new Error('fetch failed'));
    await expect(r.result).rejects.toThrow('fetch failed');
  });

  it('a cash buy-in answers with an empty success', async () => {
    const r = run('atomic_table_buyin', [Promise.resolve(new Response(null, { status: 204 }))]);
    expect((await r.result).response.status).toBe(204);
  });

  it('every engine caller names its purchase', () => {
    const KEY_ARG: Record<string, RegExp> = {
      process_tournament_rebuy: /p_client_token:|p_rebuy_type: 'addon'/,
      atomic_table_buyin: /\n\s*p_idempotency_key: randomUUID\(\)/,
      fn_horse_fund_from_treasury: /p_op_id: opId/,
      fn_move_tournament_player: /p_request_id:/,
      fn_move_tournament_players_batch: /request_id: item\.requestId/,
    };
    const root = new URL('../../', import.meta.url);
    const seen = new Set<string>();
    for (const entry of readdirSync(root, { recursive: true })) {
      const file = String(entry);
      if (!file.endsWith('.ts') || file.includes('.test.')) continue;
      const source = readFileSync(new URL(file, root), 'utf8');
      for (const [rpc, key] of Object.entries(KEY_ARG)) {
        for (let i = source.indexOf(`rpc('${rpc}'`); i >= 0; ) {
          seen.add(rpc);
          // The arguments are inline, or in the object built just above.
          expect(source.slice(Math.max(0, i - 2_600), i + 700), `${file}: ${rpc}`).toMatch(key);
          i = source.indexOf(`rpc('${rpc}'`, i + 1);
        }
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(KEY_ARG).sort());
  });
});
