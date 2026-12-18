import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 2026-12-17, incidents 7c5dcaa6 and f38f05ca. fn_messenger_accounting_threads
 * (behind fn_messenger_private_accounting_threads, polled every ~20 s by the World
 * Hub inbox) ran its per-message visibility functions over every statement,
 * delivery and message of each thread: 1.9 to 3.0 s for one 711-message thread,
 * 113,053 calls averaging 530 ms. At a tournament launch and break it held
 * PostgREST's pool and cash deals waited 2.7 to 4.0 s. The rewrite answers each
 * question at its newest row and gates unreachable invoice rows with index reads;
 * proved on production against the old body: 530 pairs, 0 differing rows, long
 * threads 6,491 ms -> 13 ms. docs/changelog/2026-12-17-messenger-threads-stop-at-the-newest-answer.md
 */
const DIR = resolve(__dirname, '..', 'supabase', 'migrations');
const DEFINES = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_messenger_accounting_threads\s*\(/i;
const latest = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => DEFINES.test(readFileSync(join(DIR, f), 'utf8')))
  .pop()!;
const sql = readFileSync(join(DIR, latest), 'utf8');
const body = sql.slice(sql.search(DEFINES));
const code = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

describe('the messenger accounting threads stop at the newest answer', () => {
  it('the newest definition is the bounded one (or a later one that keeps its shape)', () => {
    expect(latest >= '20261218043137').toBe(true);
    expect(body).toContain('EACH QUESTION STOPS AT ITS NEWEST ANSWER');
  });

  it('no materialized set evaluates visibility for every message of a thread', () => {
    // The old shape: a MATERIALIZED visible_convs built with SELECT DISTINCT over
    // every statement and delivery, each row calling the visibility function.
    expect(code).not.toMatch(/visible_convs\s+AS\s+MATERIALIZED/i);
    expect(code).not.toMatch(/SELECT\s+DISTINCT[\s\S]{0,400}fn_messenger_message_visible_to/i);
  });

  it('the preview walks newest first and returns at its first answer', () => {
    // An ORDER BY ... LIMIT 1 over a lateral that calls the visibility function
    // still computed it for every row before the sort (2.5 s for a 584-message
    // thread whose messages were all visible, 2026-12-18). The walk must exit.
    expect(code).toMatch(/ORDER BY m\.created_at DESC, m\.id DESC\s+LOOP/);
    expect((code.match(/\bEXIT;/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(code).not.toMatch(
      /fn_messenger_message_visible_to[^;]*\)\s*\)?\s*[^;]*ORDER BY m\.created_at DESC, m\.id DESC\s+LIMIT 1/
    );
  });

  it('an unreachable invoice row is passed over before any visibility call', () => {
    // The gate (index reads only) is checked before the preview walk calls the
    // visibility function on a message.
    const gates =
      code.match(/d2\.invoice_id = d1\.invoice_id AND d2\.recipient_id = p_user_id/g) ?? [];
    expect(gates.length).toBeGreaterThanOrEqual(1);
    expect(code.indexOf('CONTINUE WHEN EXISTS')).toBeGreaterThan(-1);
    expect(code.indexOf('CONTINUE WHEN EXISTS')).toBeLessThan(
      code.indexOf('v_vis := COALESCE(public.fn_messenger_message_visible_to')
    );
  });

  it('the recipient checks select candidates first and call the function only inside a walk', () => {
    // A visibility qual in the same query as the conversation filter was pushed
    // down onto the thread's message scan: 584 calls to find no row delivered
    // to the viewer (956 ms, 2026-12-18). The function may be called only from
    // a loop body, never from a WHERE clause.
    expect(code).not.toMatch(/WHERE[^;]*?(AND|OR)\s+public\.fn_messenger_message_visible_to/);
    expect(code).not.toMatch(/WHEN\s+public\.fn_messenger_message_visible_to/);
    expect((code.match(/recipient_visible := true; EXIT;/g) ?? []).length).toBe(2);
  });

  it('keeps the caller guards and the 200-conversation bound', () => {
    expect(code).toContain('cardinality(p_conversation_ids)>200');
    expect(code).toContain("'accounting_threads_not_authorised'");
    expect(code).toMatch(/STABLE SECURITY DEFINER/);
  });
});
