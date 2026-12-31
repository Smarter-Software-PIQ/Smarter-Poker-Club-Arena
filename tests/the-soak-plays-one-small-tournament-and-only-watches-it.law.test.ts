/**
 * THE SOAK PLAYS ONE SMALL TOURNAMENT, AND ONLY WATCHES IT (2026-12-31).
 *
 * On 2026-12-30 an 83-table tournament was restarted in a loop for forty
 * minutes (docs/changelog/2026-12-30-nightly-35k-restart-loop.md). The release
 * that served it was certified on the Backup, and that certificate had never
 * seen a tournament hand: 313 soak hands, all cash, tournamentJudgedSamples 0.
 *
 * Every certification now plays one real ten-table tournament inside the soak
 * it already runs, through the doors production uses, and writes what it did
 * into the certificate as `tournamentObservation`. This law keeps three things
 * true while that is observe-only:
 *
 *   1. it adds no time and no step after the certificate is printed;
 *   2. nothing it answers can reach the verdict: it is created before the
 *      settle minute, read after every judge, and neither function can fail;
 *   3. while it plays, the two judges that would grade its hands report them
 *      as observed only, and with no soak tournament they judge as before.
 *
 * Behaviour: tests/operations/soak-tournament-observation.py (the real bash,
 * database and Docker replaced). The doors themselves:
 * scripts/ci/test-soak-tournament-on-production-schema.py on production's
 * schema, in .github/workflows/soak-tournament-production-schema.yml.
 *
 * Registry: docs/laws.d/tests-the-soak-plays-one-small-tournament-and-only-watches-it.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');
const engine = read('server/standby/standby-engine.sh');
const trials = read('server/standby/standby-trials.sh');
const certify = engine.slice(engine.indexOf('cmd_certify() {'), engine.indexOf('TRIALS_FILE='));
const between = (source: string, from: string, to: string): string => {
  const start = source.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  const end = source.indexOf(to, start);
  expect(end, to).toBeGreaterThan(start);
  return source.slice(start, end);
};
const startFn = between(trials, 'soak_tournament_start() {', '\n# What the event did between');
const observeFn = between(
  trials,
  'soak_tournament_observe() {',
  '\ntrial_lightning_invariants() {'
);
const startSql = between(startFn, "<<'SQL_SOAK_TOURNAMENT_START'", '\nSQL_SOAK_TOURNAMENT_START');
const observeSql = between(
  observeFn,
  "<<'SQL_SOAK_TOURNAMENT_OBSERVE'",
  '\nSQL_SOAK_TOURNAMENT_OBSERVE'
);

describe('the soak plays one small tournament and only watches it', () => {
  it('is created inside the settle minute the soak already waited, so it adds no time', () => {
    const settle = certify.indexOf('settle_started=$(date +%s)');
    const start = certify.indexOf('tournament_fixture=$(soak_tournament_start)');
    const left = certify.indexOf('settle_left=$(( 60 - ( $(date +%s) - settle_started ) ))');
    const sleep = certify.indexOf('if [ "$settle_left" -gt 0 ]; then sleep "$settle_left"; fi');
    const soak = certify.indexOf('soak_started=$(date +%s)');
    expect(settle).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(settle);
    expect(left).toBeGreaterThan(start);
    expect(sleep).toBeGreaterThan(left);
    expect(soak).toBeGreaterThan(sleep);
    // The fixed minute is gone: it is the same minute, less what creation took.
    expect(certify).not.toMatch(/^\s*sleep 60$/m);
    // A short soak plays none, and one variable switches it off.
    expect(certify).toContain(
      'if [ "$soak" -ge 600 ] && [ "${STANDBY_SOAK_TOURNAMENT:-on}" != off ] && declare -F soak_tournament_start >/dev/null; then'
    );
  });

  it('is read after every judge and before the print, and never for the verdict', () => {
    const observe = certify.indexOf('tournament_observation=$(soak_tournament_observe ');
    for (const judge of [
      'hand_gap_check=$(check_soak_hand_gap_delay ',
      'memory_growth_check=$(judge_soak_memory_growth ',
      'latency_regression_check=$(judge_soak_latency_regression ',
      'lightning_invariants_check=$(check_lightning_eviction_invariants)',
      'qualify-tournament-freeze-fixes.py "$sha"',
      'lifecycle_check=$(check_engine_lifecycle_logs ',
      'mark_copy_spent "$sha" "$(printf',
    ]) {
      const at = certify.indexOf(judge);
      expect(at, judge).toBeGreaterThan(-1);
      expect(observe, judge).toBeGreaterThan(at);
    }
    // Before the prune, which is before the print: nothing follows the certificate.
    expect(certify.indexOf('prune_standby_docker_cache "$sha"')).toBeGreaterThan(observe);
    expect(certify.indexOf('print(json.dumps(doc))')).toBeGreaterThan(observe);
    expect(certify).toContain('"tournamentObservation": json.loads(sys.argv[15]),');
    // Every line of cmd_certify that names the tournament: none records a
    // reason, changes the verdict or returns.
    const lines = certify
      .split('\n')
      .filter((line) =>
        /tournament_(fixture|observation)|soak_tournament_|SOAK_OBSERVED/.test(line)
      )
      .filter((line) => !/^\s*#/.test(line));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    for (const line of lines) {
      expect(line, line).not.toMatch(/\brecord\b|verdict=|\breturn\b|\bexit\b|reasons\+=/);
    }
    // A failed call leaves a value, never an error.
    expect(certify).toContain(
      "tournament_fixture=$(soak_tournament_start) || tournament_fixture=''"
    );
    expect(certify).toContain(
      'tournament_observation=$(soak_tournament_observe "$tournament_fixture" "${soak_started:-0}" "$soak_ended") || tournament_observation=\'\''
    );
    expect(certify).toContain('|| tournament_observation=\'{"status": "unreadable"}\'');
  });

  it('judges tournament hands as before unless the soak tournament itself is playing', () => {
    // The one switch, set in one place, only for an event that was created and entered.
    const sets = [...certify.matchAll(/^\s*SOAK_OBSERVED_TOURNAMENT_KIND=(\S+)$/gm)].map(
      (m) => m[1]
    );
    expect(sets).toEqual(['tournament']);
    expect(
      between(certify, 'if soak_tournament_started "$tournament_fixture"; then', 'else')
    ).toContain('SOAK_OBSERVED_TOURNAMENT_KIND=tournament');
    expect(certify).toContain("SOAK_OBSERVED_TOURNAMENT_KIND=''");
    // Both judges read it from their caller and default to judging everything.
    expect(engine).toContain(
      'SOAK_OBSERVED_TOURNAMENT_KIND="${SOAK_OBSERVED_TOURNAMENT_KIND:-}" python3 - "$raw" <<\'PY_HAND_GAP\''
    );
    expect(engine).toContain(
      'SOAK_OBSERVED_TOURNAMENT_KIND="${SOAK_OBSERVED_TOURNAMENT_KIND:-}" python3 - "$soak" "$samples_file" "$gate_mode" <<\'PY_LATENCY_REGRESSION\''
    );
    expect(engine).toContain(
      "cells = [c for c in cells if not (OBSERVED_KIND and c['kind'] == OBSERVED_KIND)]"
    );
    expect(engine).toContain('if tourney_p95_med is not None and OBSERVE_TOURNAMENT:');
    // The thresholds themselves did not move.
    expect(engine).toContain('TOURNAMENT_P95_FAIL_MS = 3000.0');
    expect(engine).toContain('HARD_CEILING_MS = 5000');
  });

  it('enters through the doors production uses and leaves nothing behind', () => {
    expect(startSql).toContain('public.fn_create_tournament(v_club, jsonb_build_object(');
    expect(startSql).toContain('public.fn_register_horse_for_tournament(%L, %L)');
    expect(startSql).toContain('public.fn_ca_house_board_allows_automation(c.id)');
    expect(startSql).toContain('public.fn_can_create_games(v_club, u.id)');
    // No row of the event is written by hand: the only writes are a temporary
    // table and the one-use sign-in, removed in the same transaction.
    const writes = [...startSql.matchAll(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+([a-z_.]+)/g)].map(
      (m) => `${m[1]} ${m[2]}`
    );
    expect(new Set(writes)).toEqual(
      new Set([
        'INSERT INTO auth.sessions',
        'DELETE FROM auth.sessions',
        'INSERT INTO pg_temp.soak_registrations',
      ])
    );
    expect(startSql.indexOf('DELETE FROM auth.sessions WHERE id = v_session;')).toBeGreaterThan(
      startSql.indexOf('INSERT INTO auth.sessions')
    );
    expect(startSql).not.toMatch(/session_replication_role|DISABLE TRIGGER|daily_window_policy/);
    // A started event cannot be cancelled, so a second one is never added beside it;
    // one that never started is cancelled through the engine's own cancellation.
    expect(startSql).toContain("'previous_fixture_unfinished'");
    expect(startSql).toContain('PERFORM public.atomic_cancel_tournament(p.id, NULL);');
    expect(observeFn).toContain('PERFORM public.atomic_cancel_tournament(v_tid, NULL);');
    // The observation only reads.
    expect(observeSql).not.toMatch(/\b(INSERT|UPDATE|DELETE|PERFORM|CALL|DO)\b/);
    // Bounded: every statement has a timeout, and entries stop before the start.
    expect(startSql).toContain("SET statement_timeout = '60s';");
    expect(startSql).toContain("SET statement_timeout = '10s';");
    expect(startSql).toContain('AND clock_timestamp() < to_timestamp(%s) THEN');
    expect(observeSql).toContain("SET statement_timeout = '30s';");
  });

  it('cannot fail its caller', () => {
    for (const [name, body] of [
      ['soak_tournament_start', startFn],
      ['soak_tournament_observe', observeFn],
    ] as const) {
      const code = body
        .replace(/<<'(SQL_[A-Z_]+)'[\s\S]*?\n\1\n/g, '\n')
        .split('\n')
        .filter((line) => !/^\s*#/.test(line));
      // Outside the embedded SQL and Python, the only return is zero.
      const returns = code.filter((line) => /^\s*return\b/.test(line)).map((line) => line.trim());
      expect(returns.length, name).toBeGreaterThanOrEqual(1);
      expect(new Set(returns), name).toEqual(new Set(['return 0']));
      expect(code.join('\n'), name).not.toMatch(/\bexit [1-9]|\bdie\b/);
    }
  });

  it('passes its behaviour harness', () => {
    const result = spawnSync(
      'python3',
      ['-B', resolve(ROOT, 'tests/operations/soak-tournament-observation.py')],
      { encoding: 'utf8', timeout: 300_000 }
    );
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stderr).toContain('Ran 16 tests');
  }, 310_000);

  it('proves its doors on the newest capture of production, on every change to them', () => {
    const workflow = parse(read('.github/workflows/soak-tournament-production-schema.yml'));
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
    expect(workflow.on.pull_request.paths).toEqual(
      expect.arrayContaining([
        'server/standby/standby-trials.sh',
        'server/standby/standby-engine.sh',
        'scripts/ci/test-soak-tournament-on-production-schema.py',
      ])
    );
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    const steps = workflow.jobs.proof.steps
      .map((step: { run?: string }) => step.run ?? '')
      .join('\n');
    expect(steps).toContain('python3 -B scripts/ci/test-soak-tournament-on-production-schema.py');
    expect(steps).toContain('window-rehearsal-schema');
    expect(steps).not.toMatch(/secrets\./);
  });

  it('changes no file of the release-control projection', async () => {
    const { releaseControlChanges, controlLists } =
      await import('../scripts/ci/release-control-paths.mjs');
    expect(controlLists().fallback).toBeUndefined();
    expect(
      releaseControlChanges([
        { path: 'server/standby/standby-engine.sh' },
        { path: 'server/standby/standby-trials.sh' },
        { path: 'scripts/ci/test-soak-tournament-on-production-schema.py' },
        { path: '.github/workflows/soak-tournament-production-schema.yml' },
        { path: 'tests/operations/soak-tournament-observation.py' },
      ])
    ).toEqual([]);
    // The two files this change edits are the two a certification already
    // installs from main: no new file has to reach the Backup host.
    const backup = read('.github/workflows/backup-engine.yml');
    expect(backup).toContain(
      'show $CONTROL_SHA:server/standby/standby-engine.sh > /usr/local/sbin/standby-engine'
    );
    expect(backup).toContain(
      'show $CONTROL_SHA:server/standby/standby-trials.sh > /usr/local/share/club-arena-standby/standby-trials.sh'
    );
  });
});
