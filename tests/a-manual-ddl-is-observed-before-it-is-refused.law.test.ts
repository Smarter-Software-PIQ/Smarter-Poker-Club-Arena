/**
 * LAW: A MANUAL DDL IS OBSERVED BEFORE IT IS REFUSED (2026-12-03, follow-up
 * to incident 77e30480).
 *
 * The 2026-12-02 probe that locked the hand save came in as login role
 * postgres through the direct pooler. Refusing every manual DDL from such a
 * session is the next step, and today it would break other repositories:
 * this database is shared, and the management API (World Hub trivia,
 * training, academy, bankroll), antigravity-sql-push and pg_cron all run DDL
 * as postgres every day. So the database first WATCHES: event triggers
 * record each DDL a later refuse rule would refuse in
 * public.ca_manual_ddl_would_refuse, and refuse nothing.
 *
 * What this pins (native proof:
 * scripts/ci/test-manual-ddl-is-observed-postgres.py, run by
 * manual-ddl-guard-proof.yml on PostgreSQL 16 and 17):
 *   1. Observe only: neither observer function contains a RAISE, each body
 *      sits inside one EXCEPTION WHEN OTHERS handler whose own fallback
 *      insert is swallowed too.
 *   2. The order: not governed, pg_cron, GRANT/REVOKE, all temporary, the
 *      claimed applier, the 60 s growth bound, then one row.
 *   3. The growth bound lives in the write itself: no cron, no sweep.
 *   4. The table is private: RLS on, no policy, service_role may only read.
 *   5. Refuse mode is a later, separate change: this file is the only place
 *      the observer is defined, and it never turns into a guard.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const MIG = read(
  'supabase/migrations/20261203051615_a_manual_ddl_is_observed_before_it_is_refused.sql'
);
const code = MIG.replace(/--[^\n]*/g, ' ');
const WORKFLOW = read('.github/workflows/manual-ddl-guard-proof.yml');
const PROOF = read('scripts/ci/test-manual-ddl-is-observed-postgres.py');
const fn = (name: string) => {
  const at = code.indexOf(`CREATE FUNCTION smarter_private.${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  return code.slice(at, code.indexOf('$fn$;', at));
};
const OBSERVERS = ['fn_ca_manual_ddl_observe_end', 'fn_ca_manual_ddl_observe_drop'];

describe('a manual DDL is observed before it is refused', () => {
  it('is one transaction that adds a table, two observers, two event triggers and a reader', () => {
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code).toContain("SET LOCAL lock_timeout = '3s';");
    expect(code).toContain('CREATE TABLE public.ca_manual_ddl_would_refuse (');
    expect(code).toMatch(
      /CREATE EVENT TRIGGER ca_manual_ddl_observed ON ddl_command_end\s+EXECUTE FUNCTION smarter_private\.fn_ca_manual_ddl_observe_end\(\);/
    );
    expect(code).toMatch(
      /CREATE EVENT TRIGGER ca_manual_ddl_observed_drops ON sql_drop\s+EXECUTE FUNCTION smarter_private\.fn_ca_manual_ddl_observe_drop\(\);/
    );
    expect(code.match(/CREATE EVENT TRIGGER/g)).toHaveLength(2);
    expect(code).not.toMatch(/ddl_command_start/);
    expect(code).not.toMatch(/DROP EVENT TRIGGER|ALTER EVENT TRIGGER|CREATE OR REPLACE FUNCTION/);
    expect(code).toContain(
      'smarter_private.fn_ca_manual_ddl_would_refuse_summary(p_since interval DEFAULT'
    );
  });

  it('never refuses: no RAISE in either observer, and every error is swallowed', () => {
    for (const name of OBSERVERS) {
      const body = fn(name);
      expect(body, name).not.toMatch(/\braise\b/i);
      expect(body, name).toContain('SECURITY DEFINER');
      expect(body, name).toContain('SET search_path = pg_catalog, pg_temp');
      // One outer handler; its could_not_tell fallback has its own swallowing handler.
      expect(body.match(/EXCEPTION WHEN OTHERS THEN/g), name).toHaveLength(2);
      expect(body, name).toMatch(
        /'could_not_tell'\);\s+EXCEPTION WHEN OTHERS THEN\s+NULL;\s+END;\s+END;\s+END\s*$/
      );
      // It writes only its own table and never locks anything.
      expect(body.match(/INSERT INTO ([a-z_.]+)/g), name).toEqual([
        'INSERT INTO public.ca_manual_ddl_would_refuse',
        'INSERT INTO public.ca_manual_ddl_would_refuse',
      ]);
      expect(body, name).not.toMatch(
        /\b(UPDATE|DELETE FROM|LOCK TABLE|pg_advisory|pg_try_advisory|set_config)\b/i
      );
    }
    expect(MIG).toMatch(/pg_get_functiondef\(f::regprocedure\) ~\* 'raise'/);
  });

  it('decides in the written order, first match wins', () => {
    for (const name of OBSERVERS) {
      const body = fn(name);
      const at = (needle: string) => {
        const i = body.indexOf(needle);
        expect(i, `${name}: ${needle}`).toBeGreaterThan(-1);
        return i;
      };
      const steps = [
        at('public.fn_ca_break_window_governs(session_user::text, v_app)'),
        at("IF v_app = 'pg_cron' THEN"),
        at("TG_TAG IN ('GRANT', 'REVOKE')"),
        at('IF v_objs IS NULL THEN'),
        at('smarter_private.fn_ca_migration_applier_claimed()'),
        at("interval '60 seconds'"),
        at("v_claimed, 'would_refuse'"),
      ];
      expect(
        [...steps].sort((a, b) => a - b),
        name
      ).toEqual(steps);
    }
    expect(fn('fn_ca_manual_ddl_observe_end')).toContain(
      "WHERE c.schema_name IS DISTINCT FROM 'pg_temp'"
    );
    expect(fn('fn_ca_manual_ddl_observe_drop')).toContain('WHERE NOT d.is_temporary');
    expect(fn('fn_ca_manual_ddl_observe_drop')).toContain("TG_TAG NOT LIKE 'DROP %'");
  });

  it('bounds its own growth in the write, per pid, application, tag and first object', () => {
    for (const name of OBSERVERS) {
      const body = fn(name);
      for (const clause of [
        'w.pid = pg_catalog.pg_backend_pid()',
        'w.application_name IS NOT DISTINCT FROM v_app',
        'w.command_tag IS NOT DISTINCT FROM TG_TAG',
        'w.object_identities[1] IS NOT DISTINCT FROM v_objs[1]',
      ])
        expect(body, `${name}: ${clause}`).toContain(clause);
    }
    expect(code).not.toMatch(/cron\.schedule|cron\.job/);
  });

  it('keeps the observations private', () => {
    expect(code).toContain(
      'ALTER TABLE public.ca_manual_ddl_would_refuse ENABLE ROW LEVEL SECURITY;'
    );
    expect(code).toContain(
      'REVOKE ALL ON public.ca_manual_ddl_would_refuse FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(code).toContain('GRANT SELECT ON public.ca_manual_ddl_would_refuse TO service_role;');
    expect(code).not.toMatch(/CREATE POLICY/);
    expect(code).toContain(
      "verdict           text NOT NULL CHECK (verdict IN ('would_refuse', 'could_not_tell'))"
    );
  });

  it("is proved natively on PostgreSQL 16 and 17, beside production's own guards", () => {
    for (const major of ['16', '17'])
      expect(WORKFLOW).toContain(
        `python3 -B scripts/ci/test-manual-ddl-is-observed-postgres.py --pg-bin /usr/lib/postgresql/${major}/bin`
      );
    expect(WORKFLOW).toContain("grep -q '^PASS  every manual-DDL observer assertion held'");
    expect(PROOF).toContain(
      "check('every existing refusal is byte-identical with the observer present', after == before,"
    );
    expect(PROOF).toContain("BREAK_GUARD_PROSRC_MD5 = '4e3eef75bb738bc9edf42148ffbb84df'");
    for (const caseName of [
      'an induced internal error does not abort the DDL: it is recorded as could_not_tell',
      'when even the could_not_tell insert fails, the DDL still succeeds and nothing is recorded',
      'one held session: recorded, deduplicated inside 60 s, recorded again past 60 s',
      "the claimed migration applier\\'s bound transaction is not recorded, and installs",
      'a superuser is not recorded, and succeeds',
      'pg_cron is not recorded, and succeeds',
      'GRANT and REVOKE are not recorded, and succeed',
    ])
      expect(PROOF).toContain(caseName);
  });
});
