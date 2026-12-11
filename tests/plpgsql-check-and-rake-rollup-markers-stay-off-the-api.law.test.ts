/**
 * ===========================================================================
 *  LAW: PLPGSQL_CHECK STAYS OUT OF THE API SCHEMA, AND THE RAKE ROLLUP
 *       MARKERS STAY OFF THE BROWSER ROLES (2026-12-10)
 * ===========================================================================
 *
 * WHAT HAPPENED. The security advisor triage of 2026-12-10 (extension_in_public,
 * then a read of the grants behind it) found plpgsql_check 2.7 installed in
 * schema public, which the Data API serves, with EXECUTE for PUBLIC, anon and
 * authenticated granted by the platform superuser. With the public API key
 * alone, /rest/v1/rpc/plpgsql_profiler_function_tb returned every source line
 * of any plpgsql function in the database (proved as SET LOCAL ROLE anon on
 * production), plpgsql_check_profiler / _tracer switched session-level
 * profiling on pooled API sessions, and plpgsql_profiler_reset_all wiped the
 * shared store. A REVOKE cannot close it: postgres holds EXECUTE without grant
 * option, so its REVOKE revokes nothing. The same triage found
 * club_rake_rollup_complete (which club's rake rollup finished which day)
 * selectable by every signed-in account, with no browser reader.
 *
 * THE FIX, which this pins: 20261210223241 drops plpgsql_check from public
 * and recreates it WITH SCHEMA extensions (refusing if its 24 members drifted,
 * a no-op where it is already there), and withdraws every browser privilege on
 * club_rake_rollup_complete.
 *
 * HOW IT IS PINNED. The statements must be present; NO LATER migration may
 * create plpgsql_check without WITH SCHEMA extensions, move it back, or grant
 * a browser role anything on club_rake_rollup_complete; and the checker's one
 * database caller must keep looking its schema up instead of naming public.
 * Behaviour is proved on a real PostgreSQL 16 with plpgsql_check 2.7 by
 * tests/sql/plpgsql-check-and-rollups-2026-12-10/run.sh (7 cases before and
 * after, a second install, the refused REVOKE premise, and drift refusal).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261210223241_plpgsql_check_leaves_the_api_schema_and_rake_rollup_markers_.sql';
const GUARD = '20261115020406_a_function_that_calls_a_missing_signature_is_refused_at_comm.sql';

const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** Line comments out: the rules live in statements. */
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const squash = (s: string) => s.replace(/\s+/g, ' ');

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const laterThan = (f: string) => ALL.filter((x) => x > f);

describe('plpgsql_check and the rake rollup markers of 2026-12-10 stay off the API', () => {
  const raw = read(FILE);
  const M = squash(code(raw));

  it('is one ordinary transaction with a lock timeout', () => {
    expect(M.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(M.match(/\bCOMMIT;/g)).toHaveLength(1);
    expect(M).toMatch(/SET LOCAL lock_timeout = '\d+s'/);
    expect(raw).not.toMatch(/^-- @install-window:/m);
  });

  it('moves the extension out of public, RESTRICT, only when it is there, and refuses drifted members', () => {
    expect(M).toContain('DROP EXTENSION plpgsql_check RESTRICT;');
    expect(M).toContain('CREATE EXTENSION plpgsql_check WITH SCHEMA extensions;');
    expect(M).not.toMatch(/\bCASCADE\b/);
    expect(M).toContain("v_count <> 24 OR v_hash IS DISTINCT FROM '15f5b1a6d00d2ed90643b30ab20dcf70'");
    expect(M).toMatch(/RAISE EXCEPTION 'PLPGSQL_CHECK_MEMBERS_CHANGED/);
    expect(M).toMatch(/RAISE EXCEPTION 'PLPGSQL_CHECK_STILL_IN_PUBLIC'/);
    expect(raw).toMatch(
      /^-- @live-proof: \(SELECT n\.nspname FROM pg_extension e JOIN pg_namespace n ON n\.oid = e\.extnamespace WHERE e\.extname = 'plpgsql_check'\) = 'extensions'/m
    );
  });

  it('withdraws every browser privilege on the rollup markers and keeps the service role', () => {
    expect(M).toContain(
      'REVOKE ALL ON TABLE public.club_rake_rollup_complete FROM PUBLIC, anon, authenticated;'
    );
    expect(M).toMatch(/RAISE EXCEPTION 'CLUB_RAKE_ROLLUP_COMPLETE_STILL_BROWSER_READABLE'/);
    expect(M).toMatch(/RAISE EXCEPTION 'CLUB_RAKE_ROLLUP_COMPLETE_SERVICE_ROLE_LOST'/);
  });

  it('the commit-time guard keeps looking the checker schema up instead of naming public', () => {
    const G = squash(code(read(GUARD)));
    expect(G).toMatch(/WHERE e\.extname = 'plpgsql_check'/);
    expect(G).toContain('FROM %I.plpgsql_check_function_tb($1');
    for (const f of laterThan(GUARD)) {
      expect(code(read(f)), f).not.toMatch(/\bpublic\.plpgsql_check_function(_tb)?\s*\(/i);
    }
  });

  it('no later migration puts plpgsql_check back in public or regrants the markers', () => {
    const offenders: string[] = [];
    for (const f of laterThan(FILE)) {
      const sql = squash(code(read(f)));
      for (const m of sql.matchAll(/CREATE EXTENSION (?:IF NOT EXISTS )?"?plpgsql_check"?[^;]*;/gi)) {
        if (!/\bSCHEMA\s+"?extensions"?/i.test(m[0])) {
          offenders.push(`${f}: creates plpgsql_check outside extensions`);
        }
      }
      if (/ALTER EXTENSION\s+"?plpgsql_check"?\s+SET SCHEMA\s+"?public"?/i.test(sql)) {
        offenders.push(`${f}: moves plpgsql_check back to public`);
      }
      if (
        /GRANT\s+[^;]*\bON\s+(?:TABLE\s+)?(?:public\.)?club_rake_rollup_complete\b[^;]*\bTO\b[^;]*\b(anon|authenticated|PUBLIC)\b/i.test(
          sql
        )
      ) {
        offenders.push(`${f}: grants club_rake_rollup_complete to a browser role`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/plpgsql-check-and-rollups-2026-12-10/run.sh'),
      'utf8'
    );
    expect(run).toContain(FILE);
    expect(run).toContain('PLPGSQL_CHECK_MEMBERS_CHANGED');
  });
});
