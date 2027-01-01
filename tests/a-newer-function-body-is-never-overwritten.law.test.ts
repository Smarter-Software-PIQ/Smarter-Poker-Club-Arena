/**
 * A NEWER FUNCTION BODY IS NEVER OVERWRITTEN BY AN OLDER VERSION (incident
 * 316ed735, 2026-11-19).
 *
 * Migrations install in merge order, not version order. 20261119180800 was
 * lower-versioned than 20261119183127 but merged after it, redefined
 * public.fn_ca_alarm_drill from an older body, and production silently lost
 * the drill's run record, so the cron watch kept re-raising a fixed failure.
 * These laws pin:
 *
 *   1. the merge gate refuses a NEW migration that defines or rewrites a
 *      function a higher-versioned base migration already defines, and would
 *      have refused 20261119180800;
 *   2. a migration defining only functions no newer file defines passes;
 *   3. the gate is wired into main() and fails the run;
 *   4. the drill records its completed run in the newest migration that
 *      touches it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  definedFunctions,
  definedObjects,
  isMoneyFunction,
  missingPreimagePinProblems,
  redefinitionOrderProblems,
} from '../scripts/ci/check-new-migration-version-collisions.mjs';
import { replacesMd5Pins, stalePinGuardSQL } from '../scripts/ci/migration-stale-pins.mjs';
import { classifyMigration } from '../scripts/ci/recording-only.mjs';
import {
  extractLatestFunctionBody,
  normalizeSqlBody,
  sqlBodyMd5,
} from '../scripts/ci/verify-alarm-drill-and-cron-watch.mjs';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const allParsed = files.map((name) => {
  const sql = read(name);
  return { name, sql, functions: definedFunctions(sql) };
});
const base = (except: string) => allParsed.filter((f) => f.name !== except);

describe('a newer function body is never overwritten by an older version', () => {
  it('names created, replaced and anchored-edit functions while ignoring comments', () => {
    const fns = definedFunctions(
      'CREATE OR REPLACE FUNCTION public.a_one(x int) ...\n' +
        'CREATE FUNCTION smarter_private.b_two() ...\n' +
        '-- CREATE OR REPLACE FUNCTION public.commented_out()\n' +
        '/* CREATE OR REPLACE FUNCTION public.block_commented_out() */\n' +
        "EXECUTE replace(pg_get_functiondef('public.c_three(uuid)'::regprocedure), 'x', 'y');"
    );
    expect([...fns].sort()).toEqual(['public.a_one', 'public.c_three', 'smarter_private.b_two']);
  });

  it('would have refused 20261119180800, which overwrote both the drill and cron watch of 20261119183127', () => {
    const f = '20261119180800_harden_rake_lock_timeout_cron_watch_and_drill.sql';
    const baseAt183127 = base(f).filter((b) => b.name.split('_', 1)[0] <= '20261119183127');
    const problems = redefinitionOrderProblems(f, read(f), baseAt183127);
    expect(problems.join('\n')).toContain('public.fn_ca_alarm_drill');
    expect(problems.join('\n')).toContain('public.fn_ca_cron_failure_watch');
    expect(problems.join('\n')).toContain(
      '20261119183127_the_drill_skips_protected_clubs_proven_jobs_clear.sql'
    );
  });

  it('lets a migration through when no newer file defines its functions', () => {
    const v = '99999999999999_x.sql';
    expect(
      redefinitionOrderProblems(
        v,
        'CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill() ...',
        base(v)
      )
    ).toEqual([]);
  });

  it('a verified recording is exempt: it is never installed, so it cannot overwrite', () => {
    const gate = readFileSync(
      join(ROOT, 'scripts/ci/check-new-migration-version-collisions.mjs'),
      'utf8'
    );
    const loop = gate.slice(gate.indexOf('const overwrites = [];'));
    // The exemption sits before the overwrite checks, and only a "recorded" answer earns it.
    expect(
      loop.indexOf("if (classifyMigration(path).state === 'recorded') continue;")
    ).toBeGreaterThan(0);
    expect(
      loop.indexOf("if (classifyMigration(path).state === 'recorded') continue;")
    ).toBeLessThan(loop.indexOf('redefinitionOrderProblems(file, sql, baseFiles)'));
    // The two Midway recordings are what it was written for: recorded, and
    // still older than the Nightly 35K migration that redefines the catalog.
    for (const f of [
      '20261210160620_midway_schedule_keeps_the_sunday_200_and_adds_a_daily_2_30_pm_deep_stack.sql',
      '20261210163403_the_sunday_200_satellites_run_again.sql',
    ]) {
      expect(classifyMigration(`supabase/migrations/${f}`).state).toBe('recorded');
      // A newer file redefines the catalog after each recording (first
      // 20261212225327, then every later catalog change), so the bare gate
      // names one; which one moves each time the catalog changes again.
      const problems = redefinitionOrderProblems(f, read(f), base(f)).join('\n');
      const newer = [...problems.matchAll(/newer-versioned (\d{14})_\S+\.sql/g)].map((m) => m[1]);
      expect(newer.length).toBeGreaterThan(0);
      for (const v of newer) expect(v >= '20261212225327' && v > f.slice(0, 14)).toBe(true);
    }
    // New work keeps the rule: an unrecorded file with the same body is not exempt.
    expect(
      classifyMigration('supabase/migrations/99999999999999_not_a_recording.sql').state
    ).not.toBe('recorded');
  });

  it('the merge gate runs the check and fails on it', () => {
    const gate = readFileSync(
      join(ROOT, 'scripts/ci/check-new-migration-version-collisions.mjs'),
      'utf8'
    );
    expect(gate).toContain('redefinitionOrderProblems(file, sql, baseFiles)');
    expect(gate).toContain('missingPreimagePinProblems(sql, baseFiles)');
    expect(gate).toContain('if (overwrites.length > 0) process.exit(1);');
  });

  it('the newest migration touching the drill keeps its run record and generic delete-trigger exclusion', () => {
    const newest = allParsed.filter((f) => f.functions.has('public.fn_ca_alarm_drill')).pop()!;
    const sql = newest.sql;
    expect(sql).toContain('INSERT INTO public.ca_detector_runs (detector, detail)');
    expect(sql).toContain('pg_catalog.pg_trigger');
    expect(sql).toContain('pg_catalog.pg_get_functiondef(t.tgfoid)');
  });

  it('the newest migration touching the cron watch keeps both proven-job clearing and immediate weekly priority', () => {
    const newest = allParsed
      .filter((f) => f.functions.has('public.fn_ca_cron_failure_watch'))
      .pop()!;
    const sql = newest.sql;
    expect(sql).toContain('SELECT 1 FROM public.ca_detector_runs pr');
    expect(sql).toContain("COALESCE((pr.detail->>'pass')::boolean, true)");
    expect(sql).toContain('day.runs_7d = 1');
    expect(sql).toContain(
      'ORDER BY ((day.runs_24h = 0 OR day.runs_7d = 1) AND day.last_finished_failed) DESC'
    );
  });

  it('refuses lower-versioned overwrites of views, triggers, and cron.schedule jobs', () => {
    const newerBase = [
      {
        name: '20261120220000_newer.sql',
        functions: new Set<string>(),
        objects: definedObjects(
          'CREATE OR REPLACE VIEW public.v_example AS SELECT 1;\n' +
            'CREATE TRIGGER trg_guard BEFORE DELETE ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.f();\n' +
            "SELECT cron.schedule('ca-example-job', '0 * * * *', $$SELECT 1$$);"
        ),
      },
    ];
    const olderSql =
      'CREATE OR REPLACE VIEW public.v_example AS SELECT 2;\n' +
      'CREATE TRIGGER trg_guard BEFORE DELETE ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.g();\n' +
      "SELECT cron.schedule('ca-example-job', '0 * * * *', $$SELECT 2$$);";
    const problems = redefinitionOrderProblems('20261120210000_older.sql', olderSql, newerBase);
    expect(problems.join('\n')).toContain('view:public.v_example');
    expect(problems.join('\n')).toContain('trigger:public.club_members.trg_guard');
    expect(problems.join('\n')).toContain('cron:ca-example-job');
  });

  it('parses -- @replaces-md5 preimage pins and wires them into stalePinGuardSQL', () => {
    const src =
      '-- @replaces-md5: public.fn_ca_cron_failure_watch()=0123456789abcdef0123456789abcdef\n' +
      'BEGIN;\nSELECT 1;\nCOMMIT;\n';
    expect(replacesMd5Pins(src)).toEqual([
      {
        signature: 'public.fn_ca_cron_failure_watch()',
        md5: '0123456789abcdef0123456789abcdef',
      },
    ]);
    const guarded = stalePinGuardSQL('20261120222900_example.sql', src, src);
    expect(guarded).toContain('$ca_replaces_md5_check$');
    expect(guarded).toContain('migration_preimage_mismatch');
  });

  it('extracts and normalizes watched guard bodies', () => {
    const latestWatch = extractLatestFunctionBody(DIR, 'public.fn_ca_cron_failure_watch');
    expect(latestWatch?.file).toBe(
      '20261122145848_cutover_readiness_classification_resolution_and_cron_recover.sql'
    );
    expect(normalizeSqlBody('/* c */ SELECT 1 -- x\n  + 2')).toBe('SELECT 1 + 2');
    expect(sqlBodyMd5('/* c */ SELECT 1 -- x\n  + 2')).toHaveLength(32);
  });

  it('requires -- @replaces-md5 when replacing a watched guard function', () => {
    const unpinned =
      'CREATE OR REPLACE FUNCTION public.fn_ca_cron_failure_watch() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;';
    expect(missingPreimagePinProblems(unpinned, base('99999999999999_x.sql')).join('\n')).toContain(
      'replaces watched guard public.fn_ca_cron_failure_watch without -- @replaces-md5'
    );
    const pinned =
      '-- @replaces-md5: public.fn_ca_cron_failure_watch()=0123456789abcdef0123456789abcdef\n' +
      unpinned;
    expect(missingPreimagePinProblems(pinned, base('99999999999999_x.sql'))).toEqual([]);
  });

  it('refuses a money function rebuilt from a saved copy that names no live body (2026-12-30)', () => {
    // The two that were caught: production ran edits no saved copy held.
    const today = '20261230212842_a_money_check_that_stops_starting_is_heard.sql';
    const before = base(today).filter((f) => f.name < today);
    for (const [fn, copy] of [
      ['fn_ca_guard_integrity_check', '20260831160515_ca_zero_drift_phase1_watchdogs.sql'],
      [
        'fn_ca_resolve_cleared_incidents',
        '20260920183008_the_board_can_close_and_silence_is_never_a_fix.sql',
      ],
    ]) {
      const sql = read(copy);
      const stale = sql.slice(sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`));
      const refusal = missingPreimagePinProblems(stale, before).join('\n');
      expect(refusal).toContain(`replaces money function public.${fn} without -- @replaces-md5`);
      expect(refusal).toContain('pg_get_functiondef');
    }
    // The migration that repaired them named both live bodies, and passes.
    expect(missingPreimagePinProblems(read(today), before)).toEqual([]);
  });

  it('knows money functions by name and by the names production lists', () => {
    for (const fn of [
      'public.fn_ca_promo_fee_events',
      'public.sp_ca_promo_profit_hourly_sweep',
      'public.atomic_distribute_rake',
      'public.fn_ca_midway_burnin_gate',
      'public.atomic_table_buyin',
      'public.fn_register_for_tournament_request',
      'public.fn_ca_raise_drift_incident',
    ])
      expect(isMoneyFunction(fn), fn).toBe(true);
    for (const fn of ['public.fn_ca_horse_option_pairs', 'public.fn_club_invite_claim'])
      expect(isMoneyFunction(fn), fn).toBe(false);
  });

  it('asks a brand new money function for nothing, and a listed or procedural one for its pin', () => {
    const make = (kind: string, fn: string) => `CREATE OR REPLACE ${kind} public.${fn}() AS $$ $$;`;
    expect(missingPreimagePinProblems(make('FUNCTION', 'fn_brand_new_rake_x'), allParsed)).toEqual(
      []
    );
    // Listed from production, so it exists even where no file defines it.
    expect(
      missingPreimagePinProblems(make('FUNCTION', 'fn_invoice_reminders_due'), [])
    ).toHaveLength(1);
    expect(
      missingPreimagePinProblems(
        make('PROCEDURE', 'sp_ca_promo_profit_hourly_sweep'),
        base('99999999999999_x.sql')
      )
    ).toHaveLength(1);
    // An anchored edit carries its own live anchor.
    expect(
      missingPreimagePinProblems(
        "SELECT replace(pg_get_functiondef('public.atomic_table_buyin(uuid)'::regprocedure),'a','b');",
        allParsed
      )
    ).toEqual([]);
  });

  it('wires live watched-guard body drift detection into check-cron-health.mjs and fn_ca_cron_health', () => {
    const cronHealthScript = readFileSync(join(ROOT, 'scripts/ci/check-cron-health.mjs'), 'utf8');
    expect(cronHealthScript).toContain('fn_ca_watched_guard_hashes');
    expect(cronHealthScript).toContain('if (guardDrifts.length > 0) process.exit(1);');
    const latestHealth = extractLatestFunctionBody(DIR, 'public.fn_ca_cron_health');
    expect(latestHealth?.file).toBe(
      '20261121153438_cron_health_proven_jobs_and_watched_guard_hashes.sql'
    );
    expect(latestHealth?.body).toContain('public.ca_detector_runs pr');
    expect(latestHealth?.body).toContain("coalesce((pr.detail->>'pass')::boolean, true)");
  });
});
