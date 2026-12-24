/**
 * LAW: A BULK HISTORY READ GIVES WAY WHEN THE DISK IS STARVED
 * (2026-12-24, alerts 463633 to 463638, 463640 and 463648).
 *
 * Several analysis sessions read hand_history at once, each with its own
 * statement_timeout raised to 170-300 s, and used the whole disk. Horses missed
 * a tournament add-on, a satellite stopped for 189 s and scheduled jobs did not
 * start.
 *
 * scripts/ci/test-bulk-read-gives-way-postgres.py runs it on PostgreSQL.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const DEFINES = /CREATE (?:OR REPLACE )?FUNCTION smarter_private\.fn_ca_bulk_read_gives_way\(/;
const LATEST = readdirSync(resolve(process.cwd(), 'supabase/migrations'))
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => DEFINES.test(read(`supabase/migrations/${f}`)))
  .pop() as string;
const code = read(`supabase/migrations/${LATEST}`).replace(/--[^\n]*/g, ' ');
const body = code.slice(code.search(DEFINES), code.indexOf('$function$;'));

describe('a bulk history read gives way when the disk is starved', () => {
  it('ends only a direct read of the hand history', () => {
    expect(body).toContain("a.usename IN ('postgres', 'supabase_read_only_user')");
    expect(body).toContain("a.application_name IS DISTINCT FROM 'pg_cron'");
    expect(body).toContain('a.backend_xid IS NULL');
    expect(body).toContain("l.mode <> 'AccessShareLock'");
    expect(body).toContain("a.query !~* '^\\s*copy\\s'");
    expect(body).toContain('pg_cancel_backend');
    expect(body).not.toContain('pg_terminate_backend');
  });

  it('acts only while the disk is starved', () => {
    expect(body).toContain('IF v_waiters < c_waiters AND NOT v_breach THEN');
    expect(body.indexOf('IF v_waiters < c_waiters')).toBeLessThan(
      body.indexOf('pg_cancel_backend')
    );
  });

  it('runs every ten seconds with a 20 second limit', () => {
    expect(code).toContain(
      "cron.schedule('ca-bulk-read-gives-way-10s', '10 seconds', 'SELECT smarter_private.fn_ca_bulk_read_gives_way(20)')"
    );
  });

  it('is proven on PostgreSQL for every pull request that touches it', () => {
    const workflow = read('.github/workflows/bulk-read-guard-proof.yml');
    const paths = workflow.slice(workflow.indexOf('pull_request:'), workflow.indexOf('push:'));
    expect(paths).toContain(`supabase/migrations/${LATEST}`);
    expect(paths).toContain('scripts/ci/test-bulk-read-gives-way-postgres.py');
    expect(workflow).toContain('python3 -B scripts/ci/test-bulk-read-gives-way-postgres.py');
    expect(read('scripts/ci/test-bulk-read-gives-way-postgres.py')).toContain(
      `*${LATEST.slice(14)}`
    );
  });
});
