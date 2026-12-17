/**
 * LAW: MANUAL DDL IS REFUSED OUTSIDE THE PROTECTED ROUTE (2026-12-17).
 *
 * Until this change production refused a manual session's DDL only inside the
 * hourly break window, inside the nightly release freeze, and on a live table
 * or live schema. Everywhere else a postgres session that was not the
 * protected applier could create, replace or drop schema through the pooler,
 * psql, the CLI, the dashboard or the management API's execute_sql, and the
 * release-freeze guard trusted application_name alone. PR #12613 only
 * watched; this refuses.
 *
 * What this pins (native proof:
 * scripts/ci/test-manual-ddl-is-refused-postgres.py, run by
 * manual-ddl-guard-proof.yml on PostgreSQL 16 and 17):
 *   1. Three event triggers (ddl_command_end, sql_drop, ddl_command_start)
 *      refuse every non-temporary DDL from a governed session (the
 *      break-window guard's own governed test), with a refusal that names the
 *      protected route.
 *   2. The applier is admitted by its claim, never by application_name alone;
 *      application_name admits only a single CONCURRENTLY index statement,
 *      decided before it starts.
 *   3. The management API is admitted only through its migration envelope or
 *      its own history table, never through execute_sql.
 *   4. The documented override is a reason, honoured for one transaction,
 *      cleared when used and recorded in ca_break_window_migration_overrides.
 *   5. Temporary objects, GRANT/REVOKE and REFRESH MATERIALIZED VIEW pass.
 *   6. CLAUDE.md section 2 states what is enforced.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const MIG = read(
  'supabase/migrations/20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql'
);
const code = MIG.replace(/^\s*--[^\n]*$/gm, ' ');
const WORKFLOW = read('.github/workflows/manual-ddl-guard-proof.yml');
const PROOF = read('scripts/ci/test-manual-ddl-is-refused-postgres.py');
const CLAUDE = read('CLAUDE.md');
const fn = (name: string) => {
  const at = code.indexOf(`CREATE FUNCTION smarter_private.${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  return code.slice(at, code.indexOf('$fn$;', at));
};

describe('manual DDL is refused outside the protected route', () => {
  it('is one transaction that installs three enabled event triggers and redefines no other guard', () => {
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toMatch(
      /CREATE EVENT TRIGGER ca_manual_ddl_refused ON ddl_command_end\s+EXECUTE FUNCTION smarter_private\.fn_ca_manual_ddl_guard\(\);/
    );
    expect(code).toMatch(
      /CREATE EVENT TRIGGER ca_manual_ddl_refused_drops ON sql_drop\s+EXECUTE FUNCTION smarter_private\.fn_ca_manual_ddl_guard\(\);/
    );
    expect(code).toMatch(
      /CREATE EVENT TRIGGER ca_manual_ddl_refused_concurrent ON ddl_command_start\s+EXECUTE FUNCTION smarter_private\.fn_ca_manual_concurrent_ddl_guard\(\);/
    );
    expect(code).not.toMatch(/CREATE OR REPLACE FUNCTION|DROP EVENT TRIGGER|ALTER EVENT TRIGGER/);
    expect(MIG).toMatch(/^-- @live-proof: .*ca_manual_ddl_refused_concurrent/m);
  });

  it('judges the governed sessions the break-window guard judges, and fails closed', () => {
    for (const body of [fn('fn_ca_manual_ddl_guard'), fn('fn_ca_manual_concurrent_ddl_guard')]) {
      expect(body).toContain('public.fn_ca_break_window_governs(session_user::text, v_app)');
      expect(body).toMatch(/EXCEPTION WHEN OTHERS THEN\s+v_governed := true;/);
      expect(body).toContain('SECURITY DEFINER');
      expect(body).toContain("MESSAGE = format('manual DDL refused:");
      expect(body).toContain('Apply Merged Migration (scripts/ci/apply-recorded-migration.mjs');
    }
  });

  it('admits the applier by its claim, and application_name only for a concurrent index statement', () => {
    const guard = fn('fn_ca_manual_ddl_guard');
    expect(guard).toContain('smarter_private.fn_ca_migration_applier_claimed()');
    expect(guard).not.toContain("'apply-recorded-migration'");
    const start = fn('fn_ca_manual_concurrent_ddl_guard');
    expect(start).toContain("v_app = 'apply-recorded-migration'");
    expect(start).toContain("TG_TAG NOT IN ('CREATE INDEX', 'DROP INDEX', 'REINDEX')");
    expect(guard).toMatch(
      /TG_TAG IN \('CREATE INDEX', 'DROP INDEX', 'REINDEX'\)\s+AND smarter_private\.fn_ca_ddl_is_single_concurrent_index\(v_query\)/
    );
  });

  it('admits the management API only through its migration envelope or its own history table', () => {
    const guard = fn('fn_ca_manual_ddl_guard');
    expect(guard).toContain(
      "c_envelope CONSTANT text := 'begin;' || chr(10) || chr(10) || '-- apply sql from post body' || chr(10);"
    );
    expect(guard).toContain(
      "IF v_app = 'mgmt-api' AND (left(v_query, length(c_envelope)) = c_envelope OR v_history) THEN"
    );
    expect(guard).toContain("c.schema_name = 'supabase_migrations'");
  });

  it('honours the documented override once, as a reason, and records it', () => {
    const guard = fn('fn_ca_manual_ddl_guard');
    expect(guard).toContain(
      "current_setting('ca.break_window_override_in_force', true) = txid_current()::text"
    );
    expect(guard).toContain("current_setting('ca.break_window_migration_override', true)");
    expect(guard).toContain("PERFORM set_config('ca.break_window_migration_override', '', false);");
    expect(guard).toContain('INSERT INTO public.ca_break_window_migration_overrides');
    expect(guard).toContain("'manual DDL: ' || v_override");
    expect(guard).toContain(
      "IN ('on', 'off', 'true', 'false', 't', 'f', 'yes', 'no', 'y', 'n', '1', '0')"
    );
  });

  it('never refuses temporary objects, privileges or data refreshes', () => {
    const guard = fn('fn_ca_manual_ddl_guard');
    expect(guard).toContain("IF TG_TAG IN ('GRANT', 'REVOKE', 'REFRESH MATERIALIZED VIEW') THEN");
    expect(guard).toContain("c.schema_name IS DISTINCT FROM 'pg_temp'");
    expect(guard).toContain('WHERE NOT d.is_temporary');
  });

  it('is proved natively on PostgreSQL 16 and 17', () => {
    for (const major of ['16', '17'])
      expect(WORKFLOW).toContain(
        `python3 -B scripts/ci/test-manual-ddl-is-refused-postgres.py --pg-bin /usr/lib/postgresql/${major}/bin`
      );
    expect(WORKFLOW).toContain("grep -q '^PASS  every manual-DDL refusal assertion held$'");
    expect(WORKFLOW).toContain(
      "'supabase/migrations/20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql'"
    );
    for (const c of [
      'a manual CREATE TABLE from a postgres session is refused and names the protected route',
      'the refused CREATE TABLE left nothing behind',
      "the protected applier\\'s claimed transaction installs",
      'the override is recorded exactly once with its reason and first command',
      'a session-level override is honoured for one transaction and cleared',
      'temporary objects pass',
      'SELECTs pass, read-only or not',
      'the management API execute_sql (no migration envelope) is refused',
      'a manual CREATE INDEX CONCURRENTLY is refused before it builds anything',
    ])
      expect(PROOF).toContain(c);
  });

  it('proves the refusal live through its own install, leaving nothing', () => {
    const probe = MIG.slice(MIG.indexOf('DO $refusal_probe$'), MIG.lastIndexOf('$refusal_probe$;'));
    expect(probe).toContain(
      "PERFORM pg_catalog.set_config('ca.migration_applier_claim', '', true);"
    );
    expect(probe).toContain(
      "EXECUTE 'CREATE TABLE public.ca_manual_ddl_refusal_probe (id integer)';"
    );
    expect(probe).toContain("EXCEPTION WHEN SQLSTATE '55000' THEN");
    // The rollback must give back the claim this session held, which is the
    // applier's claim in production and nothing in the plain-psql rehearsal.
    // Requiring a non-empty claim refused this very file on the copy (2026-12-17).
    expect(probe).toContain(
      "v_claim  text := coalesce(current_setting('ca.migration_applier_claim', true), '');"
    );
    expect(probe).toContain(
      "IF coalesce(current_setting('ca.migration_applier_claim', true), '') IS DISTINCT FROM v_claim THEN"
    );
    expect(probe).toContain(
      "IF to_regclass('public.ca_manual_ddl_refusal_probe') IS NOT NULL THEN"
    );
    expect(MIG.indexOf('DO $refusal_probe$')).toBeGreaterThan(
      MIG.indexOf('CREATE EVENT TRIGGER ca_manual_ddl_refused_concurrent')
    );
    expect(PROOF).toContain(
      "the migration\\'s live refusal probe, sent inside the applier\\'s claimed transaction"
    );
  });

  it('CLAUDE.md section 2 says what is enforced', () => {
    expect(CLAUDE).toContain('12. **MANUAL DDL IS REFUSED, NOT ONLY OBSERVED (2026-12-17).**');
    expect(CLAUDE).toContain('ca_manual_ddl_refused');
  });
});
