/**
 * LAW: AN HOURLY CLOSE WHOSE ANSWER WAS LOST CAN BE WITHDRAWN, A PAID ONE NEVER (2026-12-31).
 *
 * The engine must not deal while it cannot know whether a close paid its players. The withdrawal
 * settles the operation id under the lock the close takes first. That is safe only while the close
 * keeps its order: lock, receipt, payments, receipt written, all in one transaction. This pins both
 * sides. scripts/ci/test-an-hourly-close-can-be-withdrawn.py races them on PostgreSQL.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const FILE = files.find((f) => f.endsWith('_an_unanswered_hourly_close_can_be_withdrawn.sql'))!;
const sql = readFileSync(join(DIR, FILE), 'utf8');
const body = sql.split('$function$')[1];
const LOCK =
  /pg_advisory_xact_lock\(hashtextextended\('cash_hourly_operation:'\s*\|\|\s*p_operation_id::text,\s*0\)\)/;

describe('an hourly close whose answer was lost can be withdrawn, a paid one never', () => {
  it('waits on the lock of the close, reads the receipt, and only then withdraws', () => {
    const at = [
      body.search(LOCK),
      body.indexOf('FROM public.cash_hourly_table_closures'),
      body.indexOf('RETURN v_closure.receipt'),
      body.indexOf('INSERT INTO public.cash_hourly_table_closures'),
    ];
    for (const i of at) expect(i).toBeGreaterThan(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('writes one receipt and nothing else: no seat, chip, table or existing receipt', () => {
    expect(body.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+[\w.]+/g)).toEqual([
      'INSERT INTO public.cash_hourly_table_closures',
    ]);
    expect(body).not.toMatch(/ON CONFLICT|EXCEPTION WHEN|EXECUTE/);
  });

  it('is for the engine alone, with the grants of the close, on the body it was proved on', () => {
    expect(body).toContain('fn_caller_is_engine()');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_withdraw(uuid, uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain("its grants are not the close function''s grants");
    expect(sql).toContain('d0983037b6986eadffe266ba7e18aded');
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.fn_cash_hourly_table_close/);
  });

  it('every later rewrite of the close keeps the order the withdrawal relies on', () => {
    const newestWhole = files
      .filter((f) =>
        /CREATE OR REPLACE FUNCTION public\.fn_cash_hourly_table_close\(/.test(
          readFileSync(join(DIR, f), 'utf8')
        )
      )
      .pop()!;
    const text = readFileSync(join(DIR, newestWhole), 'utf8');
    const close = text.slice(text.indexOf('FUNCTION public.fn_cash_hourly_table_close('));
    const at = [
      close.search(LOCK),
      close.indexOf('SELECT receipt INTO result FROM public.cash_hourly_table_closures'),
      close.indexOf('fn_cashout_seat_occupancy('),
      close.indexOf('INSERT INTO public.cash_hourly_table_closures'),
    ];
    for (const i of at) expect(i).toBeGreaterThan(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('is raced on PostgreSQL by a workflow', () => {
    expect(
      readFileSync(join(ROOT, '.github/workflows/migration-pg17-proofs.yml'), 'utf8')
    ).toContain('scripts/ci/test-an-hourly-close-can-be-withdrawn.py');
  });
});
