/**
 * LAW: THE WRITER LOCK SENTINEL ENDS A SESSION THAT HOLDS ROWS
 * (2026-12-23, alerts 463186, 463187, 463188).
 *
 * A one-off money block, run by a direct postgres session, wrote a member's
 * chips and then ran a slow chip_ledger count in the same transaction. It kept
 * the club and union wallet rows for two minutes and a satellite could not pay
 * its qualifiers. The sentinel only read table locks, so it never saw it.
 *
 * scripts/ci/test-live-guards-reach-smarter-private-postgres.py runs it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const DEFINES = /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_writer_lock_sentinel\(/;
const LATEST = readdirSync(resolve(process.cwd(), 'supabase/migrations'))
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => DEFINES.test(read(`supabase/migrations/${f}`)))
  .pop() as string;
const code = read(`supabase/migrations/${LATEST}`).replace(/--[^\n]*/g, ' ');
const body = code.slice(code.search(DEFINES), code.indexOf('$function$;'));
const rowHolders = body.slice(body.indexOf('UNION ALL'), body.indexOf('LOOP'));

describe('the writer lock sentinel ends a session that holds rows', () => {
  it('finds a direct session by its own transaction id, past the same ceiling', () => {
    expect(rowHolders).toContain("'RowLocks'");
    expect(rowHolders).toContain('a.backend_xid IS NOT NULL');
    expect(rowHolders).toContain("a.usename = 'postgres'");
    expect(rowHolders).toContain('a.xact_start < now() - v_max');
  });

  it('never ends a cron job, or a session no live request waits on', () => {
    expect(rowHolders).toContain("a.application_name IS DISTINCT FROM 'pg_cron'");
    expect(body).toContain("AND (r.mode <> 'RowLocks' OR b.usename = 'authenticator')");
    expect(body).toContain('CONTINUE WHEN NOT r.waiting AND v_blk = 0;');
  });

  it('is proven on PostgreSQL whenever the newest definition changes', () => {
    const workflow = read('.github/workflows/manual-ddl-guard-proof.yml');
    expect(workflow.split(`supabase/migrations/${LATEST}`)).toHaveLength(3);
    expect(read('scripts/ci/test-live-guards-reach-smarter-private-postgres.py')).toContain(
      `*${LATEST.slice(14)}`
    );
  });
});
