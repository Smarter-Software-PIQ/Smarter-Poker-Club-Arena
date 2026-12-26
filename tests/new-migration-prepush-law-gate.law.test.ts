/**
 * LAW: NEW MIGRATIONS PASS BANNED-DASH AND REFERENCING LAW TESTS BEFORE ENTERING HEAVY-QUEUE
 *
 * 2026-12-02: PR #12546 waited ~50 min in heavy-queue and failed CI shard 4 on
 * two fast static migration-corpus checks (em-dashes in SQL comments and
 * max_degraded_run preservation in fn_sp_digest_attention). Running
 * scripts/ci/check-new-migration-law-invariants.mjs pre-push catches these in
 * ~2 seconds locally before queuing.
 *
 * 2026-12-08: migration 20261208134440 passed this gate, then failed the
 * required "Client Unit Tests (vitest)" check because its probe called a
 * watcher with now() (tests/unit/aMigrationFitsTheInstallBudget.test.ts via
 * scripts/ci/migration-cost-shape.mjs), and missed its merge window. The gate
 * now runs that same module on every new or modified migration.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractTouchedFunctions,
  findBannedDashLines,
  findCronJobDirectDmlViolations,
  findHeavyProbeViolations,
  findProcedureSetSearchPathViolations,
  findReferencingLawTests,
  findSmarterPrivateFunctionPublicExecViolations,
  findSmarterPrivateSchemaRevokeViolations,
  findTournamentPlayersPublicViolations,
  installBudgetRefusals,
  parseCliArgs,
  stripSqlComments,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { NEXT_HAND_GAP_TRACKED_PHASES } from '../server/src/observability/engineInstruments.ts';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';

const ROOT = process.cwd();

describe('new migration pre-push law invariant gate', () => {
  it('flags em-dash and en-dash characters unless explicitly marked dash-ok', () => {
    expect(findBannedDashLines('-- plain hyphen - ok\nSELECT 1;')).toEqual([]);
    expect(
      findBannedDashLines('-- bad em-dash \u2014 here\n-- ok \u2014 -- dash-ok: checker')
    ).toEqual([{ line: 1, text: '-- bad em-dash \u2014 here' }]);
    expect(findBannedDashLines('-- bad en-dash \u2013 here')).toEqual([
      { line: 1, text: '-- bad en-dash \u2013 here' },
    ]);
  });

  it('extracts fn_, sp_, trg_, assert_, reliability_, hand_, and CREATE FUNCTION targets and scans nested tests/ directories', () => {
    const fns = extractTouchedFunctions(
      'CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(date,jsonb)\n' +
        'PERFORM smarter_private.reliability_proved_source_resolution(id);\n' +
        'PERFORM public.sp_ca_resolve_settled_financial_alerts_in_pages();\n' +
        'CREATE OR REPLACE FUNCTION smarter_private.custom_audit_helper() RETURNS void'
    );
    expect(fns).toEqual([
      'custom_audit_helper',
      'fn_sp_digest_attention',
      'reliability_proved_source_resolution',
      'sp_ca_resolve_settled_financial_alerts_in_pages',
    ]);
    const tests = findReferencingLawTests(ROOT, ['fn_sp_digest_attention']);
    expect(tests).toContain('tests/the-horse-fleet-measures-its-stuck-horses.law.test.ts');
    // Must also discover nested law tests under tests/law/ or tests/config/
    const nested = findReferencingLawTests(ROOT, ['fn_award_satellite_seat']);
    expect(nested).toContain('tests/law/SatelliteSeatIsBackedByTheSatellitePool.law.test.ts');
    // Bare table reads (without `(`) and unmodified helper calls inside `AS $function$ ... $function$`
    // bodies must not explode the gate into unrelated corpus scans, while top-level routine calls and
    // CREATE FUNCTION/PROCEDURE/VIEW targets are extracted:
    expect(
      extractTouchedFunctions(
        'CREATE OR REPLACE FUNCTION public.fn_target_only() RETURNS void LANGUAGE plpgsql AS $function$\n' +
          'BEGIN PERFORM public.fn_ca_escrow_apply(); END;\n' +
          '$function$;\n' +
          'SELECT tp.user_id FROM public.tournament_players tp JOIN public.hand_atomic_commits h ON true;\n' +
          'PERFORM public.tournament_helper_call(tp.user_id);\n' +
          'CREATE OR REPLACE VIEW public.tournament_players_public AS SELECT 1;'
      )
    ).toEqual(['fn_target_only', 'tournament_helper_call', 'tournament_players_public']);
  });

  it('parses --base, --no-vitest, and --files flags cleanly', () => {
    expect(parseCliArgs([])).toEqual({ dryRun: false, base: 'origin/main', files: null });
    expect(parseCliArgs(['--base', 'HEAD~1', '--no-vitest'])).toEqual({
      dryRun: true,
      base: 'HEAD~1',
      files: null,
    });
    expect(parseCliArgs(['--files', 'a.sql', 'b.sql', '--no-vitest'])).toEqual({
      dryRun: true,
      base: 'origin/main',
      files: ['a.sql', 'b.sql'],
    });
  });

  it('is wired into .husky/pre-push before CA_HEAVY_PATHS and ca_heavy_slot()', () => {
    const hook = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
    const gatePos = hook.indexOf('scripts/ci/check-new-migration-law-invariants.mjs');
    const heavyPathsPos = hook.indexOf('\nCA_HEAVY_PATHS=');
    const slotPos = hook.indexOf('ca_heavy_slot()');
    expect(gatePos).toBeGreaterThan(-1);
    expect(heavyPathsPos).toBeGreaterThan(-1);
    expect(slotPos).toBeGreaterThan(-1);
    expect(gatePos).toBeLessThan(heavyPathsPos);
    expect(gatePos).toBeLessThan(slotPos);
  });

  // The shape 20261208134440 was first pushed with: a probe that runs a watcher
  // over the live production window inside the install transaction.
  const LIVE_CLOCK_PROBE = `BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
CREATE OR REPLACE FUNCTION public.fn_sp_fixture_watch(p_now timestamptz DEFAULT now())
 RETURNS jsonb LANGUAGE plpgsql AS $function$
BEGIN
  RETURN '[]'::jsonb;
END $function$;
-- @probe-for: public.fn_sp_fixture_watch
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_sp_fixture_watch(now());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
`;
  const FIXTURE_CLOCK_PROBE = LIVE_CLOCK_PROBE.replace(
    'public.fn_sp_fixture_watch(now())',
    "public.fn_sp_fixture_watch('1970-01-01 00:00:00+00'::timestamptz)"
  );
  const NAME = '20261208999999_a_fixture_watch_probe.sql';

  it('refuses a probe that calls a watcher with now(), with exactly the reasons CI raises', () => {
    const ci = migrationCostRisks(NAME, LIVE_CLOCK_PROBE);
    expect(ci.length).toBeGreaterThan(0);
    expect(ci.join('\n')).toContain('public.fn_sp_fixture_watch');
    expect(
      installBudgetRefusals([{ file: `supabase/migrations/${NAME}`, sql: LIVE_CLOCK_PROBE }])
    ).toEqual([{ file: `supabase/migrations/${NAME}`, risks: ci }]);
    // A fixture-clock probe passes, and so does a file before the cost cut-over (CI skips it too).
    expect(installBudgetRefusals([{ file: NAME, sql: FIXTURE_CLOCK_PROBE }])).toEqual([]);
    expect(
      installBudgetRefusals([{ file: '20261101000000_old.sql', sql: LIVE_CLOCK_PROBE }])
    ).toEqual([]);
  });

  it("blocks the push end to end: the CLI exits 1 and prints CI's reason; the fixed file passes", () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-gate-'));
    try {
      const file = join(dir, NAME);
      writeFileSync(file, LIVE_CLOCK_PROBE);
      let status = 0;
      let stderr = '';
      try {
        execFileSync(
          process.execPath,
          ['scripts/ci/check-new-migration-law-invariants.mjs', '--no-vitest', '--files', file],
          { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }
        );
      } catch (e) {
        const err = e as { status: number; stderr: string };
        status = err.status;
        stderr = err.stderr;
      }
      expect(status).toBe(1);
      expect(stderr).toContain('does not fit the install budget');
      for (const reason of migrationCostRisks(NAME, LIVE_CLOCK_PROBE))
        expect(stderr).toContain(reason);

      writeFileSync(file, FIXTURE_CLOCK_PROBE);
      const ok = execFileSync(
        process.execPath,
        ['scripts/ci/check-new-migration-law-invariants.mjs', '--no-vitest', '--files', file],
        { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }
      );
      expect(ok).toContain('fit the install budget');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imports the install-budget rule from the module CI uses instead of re-implementing it', () => {
    const gate = readFileSync(
      join(ROOT, 'scripts/ci/check-new-migration-law-invariants.mjs'),
      'utf8'
    );
    expect(gate).toMatch(
      /import \{[^}]*\bmigrationCostRisks\b[^}]*\} from '\.\/migration-cost-shape\.mjs'/
    );
    const ciTest = readFileSync(
      join(ROOT, 'tests/unit/aMigrationFitsTheInstallBudget.test.ts'),
      'utf8'
    );
    expect(ciTest).toContain("from '../../scripts/ci/migration-cost-shape.mjs'");
  });

  it('refuses DO blocks and top-level calls invoking heavy full-day report/watch functions (2026-12-15)', () => {
    const heavySql = `BEGIN;
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_sp_daily_digest('2026-12-13'::date, false);
END;
$probe$;
COMMIT;`;
    expect(findHeavyProbeViolations(heavySql)).toEqual(['fn_sp_daily_digest']);

    expect(
      findHeavyProbeViolations(
        'BEGIN;\nDO LANGUAGE plpgsql $$ BEGIN PERFORM public.fn_ca_free_buy_funding_watch(); END; $$;\nCOMMIT;'
      )
    ).toEqual(['fn_ca_free_buy_funding_watch']);

    expect(
      findHeavyProbeViolations('BEGIN;\nSELECT public.fn_ca_horse_exposure_watch();\nCOMMIT;')
    ).toEqual(['fn_ca_horse_exposure_watch']);

    const commentedOnly = `BEGIN;
DO $probe$
BEGIN
  -- fn_sp_daily_digest is @probe-exempt
  PERFORM public.fn_sp_original_alert_proof(456083);
END;
$probe$;
COMMIT;`;
    expect(findHeavyProbeViolations(commentedOnly)).toEqual([]);
  });

  it('refuses direct DML/DDL on cron.job (including quoted/MERGE/TRUNCATE/search_path) and allows cron.alter_job (2026-12-15)', () => {
    expect(
      findCronJobDirectDmlViolations(
        "BEGIN;\nUPDATE cron.job SET schedule = '13,43 * * * *' WHERE jobname = 'x';\nCOMMIT;"
      )
    ).toEqual(['UPDATE cron.job']);
    expect(
      findCronJobDirectDmlViolations(
        'BEGIN;\nDELETE FROM "cron" . "job" WHERE jobname = \'x\';\nCOMMIT;'
      )
    ).toEqual(['DELETE FROM cron.job']);
    expect(
      findCronJobDirectDmlViolations(
        'BEGIN;\nMERGE INTO cron.job USING s ON true WHEN MATCHED THEN DELETE;\nCOMMIT;'
      )
    ).toEqual(['MERGE INTO cron.job']);
    expect(
      findCronJobDirectDmlViolations('BEGIN;\nTRUNCATE TABLE cron.job_run_details;\nCOMMIT;')
    ).toEqual(['TRUNCATE TABLE cron.job_run_details']);
    expect(
      findCronJobDirectDmlViolations(
        'BEGIN;\nSET LOCAL search_path = cron, public;\nUPDATE job SET active = false;\nCOMMIT;'
      )
    ).toEqual(['UPDATE job (via search_path=cron)']);
    expect(
      findCronJobDirectDmlViolations(
        "BEGIN;\n-- Replaced UPDATE cron.job with cron.alter_job\nPERFORM cron.alter_job(1, schedule := '13,43 * * * *');\nCOMMIT;"
      )
    ).toEqual([]);
  });

  it('strips nested block comments while preserving string literals containing comment tokens', () => {
    const sql =
      "SELECT '/* keep */' AS a; /* outer /* inner */ still comment */ UPDATE cron.job SET active = false;";
    const stripped = stripSqlComments(sql);
    expect(stripped).toContain("'/* keep */'");
    expect(stripped).not.toContain('still comment');
    expect(findCronJobDirectDmlViolations(sql)).toEqual(['UPDATE cron.job']);
  });

  it('refuses all PROCEDURE/ROUTINE proconfig SET forms (trailing SET, non-search_path GUCs, ALTER ROUTINE, nested parens, single-quoted bodies) and enforces in CI (2026-12-15)', () => {
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nALTER PROCEDURE public.sp_drain_daily_challenge_event_outbox(integer, integer, integer) SET search_path = pg_catalog, public;\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findProcedureSetSearchPathViolations(
        "BEGIN;\nALTER ROUTINE public.sp_worker(integer) SET work_mem = '64MB';\nCOMMIT;"
      ).length
    ).toBe(1);
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nEXECUTE format(\'ALTER PROCEDURE %s SET "search_path" = pg_catalog, public\', v_sig);\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nCREATE OR REPLACE PROCEDURE "public"."sp_loop_worker"(p_amt numeric(18,4) DEFAULT 0) LANGUAGE plpgsql SET statement_timeout = \'30s\' AS $p$\nBEGIN\n  COMMIT;\nEND;\n$p$;\nCOMMIT;'
      ).length
    ).toBe(1);
    // Trailing SET after procedure body + single-quoted body
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nCREATE OR REPLACE PROCEDURE public.sp_trailing(p_at timestamptz DEFAULT now()) AS $$ BEGIN ROLLBACK; END; $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findProcedureSetSearchPathViolations(
        "BEGIN;\nCREATE PROCEDURE public.sp_single_quoted() LANGUAGE plpgsql SET search_path = public AS 'BEGIN COMMIT; END;';\nCOMMIT;"
      ).length
    ).toBe(1);
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nCREATE OR REPLACE PROCEDURE public.sp_no_tx_control() LANGUAGE plpgsql SET search_path TO public, pg_temp AS $p$\nBEGIN\n  PERFORM 1;\nEND;\n$p$;\nCOMMIT;'
      )
    ).toEqual([]);
    expect(
      findProcedureSetSearchPathViolations(
        'BEGIN;\nALTER PROCEDURE public.sp_drain_daily_challenge_event_outbox(integer, integer, integer) RESET search_path;\nALTER FUNCTION public.fn_example() SET search_path = pg_catalog, public;\nCOMMIT;'
      )
    ).toEqual([]);

    // Enforce cron.job direct-DML and PROCEDURE proconfig SET bans across
    // every migration from 20261215063000 onward inside required CI.
    const migDir = join(ROOT, 'supabase/migrations');
    const files = readdirSync(migDir)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= '20261215063000')
      .sort();
    for (const f of files) {
      const body = readFileSync(join(migDir, f), 'utf8');
      expect(
        findCronJobDirectDmlViolations(body),
        `${f}: direct DML on cron.job fails under the migration applier role (42501); use cron.alter_job/schedule/unschedule`
      ).toEqual([]);
      expect(
        findProcedureSetSearchPathViolations(body),
        `${f}: PROCEDURE proconfig SET breaks COMMIT/ROLLBACK procedures (2D000)`
      ).toEqual([]);
      if (f >= '20261215200000') {
        expect(
          findHeavyProbeViolations(body),
          `${f}: invokes heavy report/watch function inside migration install budget`
        ).toEqual([]);
        expect(
          findSmarterPrivateSchemaRevokeViolations(body),
          `${f}: revokes USAGE on schema smarter_private without restoring anon+authenticated (breaks PostgREST db_pre_request with 42501)`
        ).toEqual([]);
        expect(
          findSmarterPrivateFunctionPublicExecViolations(body),
          `${f}: defines a smarter_private routine without explicit REVOKE ... FROM PUBLIC`
        ).toEqual([]);
        expect(
          findTournamentPlayersPublicViolations(body),
          `${f}: violates public.tournament_players_public anon-SELECT or non-UNION PostgREST FK contract`
        ).toEqual([]);
      }
    }
  });

  it('refuses revoking schema smarter_private USAGE or tournament_players_public anon SELECT without restoring them (2026-12-15 Sev-0 hardening)', () => {
    expect(
      findSmarterPrivateSchemaRevokeViolations(
        'BEGIN;\nREVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;\nGRANT USAGE ON SCHEMA smarter_private TO service_role;\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findSmarterPrivateSchemaRevokeViolations(
        'BEGIN;\nREVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;\nGRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;\nCOMMIT;'
      )
    ).toEqual([]);

    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nCOMMIT;'
      )
    ).toEqual([
      'CREATE FUNCTION/PROCEDURE smarter_private.new_internal_helper without REVOKE ... FROM PUBLIC',
    ]);
    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nREVOKE ALL ON FUNCTION smarter_private.new_internal_helper() FROM PUBLIC, anon, authenticated;\nCOMMIT;'
      )
    ).toEqual([]);

    expect(
      findTournamentPlayersPublicViolations(
        'BEGIN;\nREVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;\nGRANT SELECT ON public.tournament_players_public TO authenticated, service_role;\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nCOMMIT;'
      )
    ).toEqual([
      'CREATE FUNCTION/PROCEDURE smarter_private.new_internal_helper without REVOKE ... FROM PUBLIC',
    ]);
    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nREVOKE ALL ON FUNCTION smarter_private.new_internal_helper() FROM PUBLIC, anon, authenticated;\nCOMMIT;'
      )
    ).toEqual([]);

    expect(
      findTournamentPlayersPublicViolations(
        'BEGIN;\nCREATE OR REPLACE VIEW public.tournament_players_public AS SELECT 1 UNION ALL SELECT 2;\nCOMMIT;'
      ).length
    ).toBe(1);
    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nCOMMIT;'
      )
    ).toEqual([
      'CREATE FUNCTION/PROCEDURE smarter_private.new_internal_helper without REVOKE ... FROM PUBLIC',
    ]);
    expect(
      findSmarterPrivateFunctionPublicExecViolations(
        'BEGIN;\nCREATE OR REPLACE FUNCTION smarter_private.new_internal_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\nREVOKE ALL ON FUNCTION smarter_private.new_internal_helper() FROM PUBLIC, anon, authenticated;\nCOMMIT;'
      )
    ).toEqual([]);

    expect(
      findTournamentPlayersPublicViolations(
        'BEGIN;\nGRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;\nCOMMIT;'
      )
    ).toEqual([]);
  });

  it('tracks both tournament_move_pause and terminal_closeout_pause in NEXT_HAND_GAP_TRACKED_PHASES (2026-12-15)', () => {
    expect(NEXT_HAND_GAP_TRACKED_PHASES.has('tournament_move_pause')).toBe(true);
    expect(NEXT_HAND_GAP_TRACKED_PHASES.has('terminal_closeout_pause')).toBe(true);
    const dealing = readFileSync(
      join(ROOT, 'server/src/engine/ServerTableEngineDealing.ts'),
      'utf8'
    );
    expect(dealing).toContain("'tournament_move_pause'");
    expect(dealing).toContain("'terminal_closeout_pause'");
  });
});
