/**
 * LAW: the feeder question reads only the newest fleet heartbeat.
 *
 * After an engine break no heartbeat is recent. fn_cash_hourly_feeder_admissible
 * filtered on clock_timestamp() under its LIMIT, so it read every heartbeat ever
 * kept, once per game, and the first cash pass after 7 breaks in one day was
 * cancelled at 8 seconds (2026-12-25). Migration 20261225011619 takes the newest
 * row first. scripts/ci/test-the-feeder-question-reads-only-the-newest-fleet-
 * heartbeat.py proves it on PostgreSQL; this file runs on every pull request and
 * keeps the pieces connected.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const NAME = 'the-feeder-question-reads-only-the-newest-fleet-heartbeat';
const MIGRATION = '20261225011619_the_feeder_question_reads_only_the_newest_fleet_heartbeat.sql';

/** A heartbeat read whose age filter sits under its own ORDER BY ... LIMIT. */
const UNBOUNDED =
  /FROM\s+(?:public\.)?ca_horse_fleet_heartbeat\b(?:(?!\bFROM\b|;)[\s\S])*?\bWHERE\b(?:(?!\bFROM\b|;)[\s\S])*?clock_timestamp\(\)(?:(?!\bFROM\b|;)[\s\S])*?\bLIMIT\b/i;
const withoutComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

describe('the feeder question reads only the newest fleet heartbeat', () => {
  it('takes the newest row first and tests its age after', () => {
    const sql = read(`supabase/migrations/${MIGRATION}`);
    const next = withoutComments(sql);
    expect(next).toMatch(/ORDER BY newest\.beat_at DESC\s+LIMIT 1\) h\s+WHERE h\.beat_at >/);
    expect(next).not.toMatch(UNBOUNDED);
  });

  it('knows the shape that broke', () => {
    const was = read('supabase/migrations/20261207060332_the_ruled_half_games_always_run.sql');
    expect(withoutComments(was)).toMatch(UNBOUNDED);
  });

  it('no later migration reads the heartbeats that way again', () => {
    const later = readdirSync(join(ROOT, 'supabase/migrations')).filter(
      (name) => name > MIGRATION && name.endsWith('.sql')
    );
    for (const name of later)
      expect(withoutComments(read(`supabase/migrations/${name}`)), name).not.toMatch(UNBOUNDED);
  });

  it('the PostgreSQL proof runs on a pull request that changes it', () => {
    const workflow = read(`.github/workflows/${NAME}.yml`);
    expect(workflow).toContain('pull_request:');
    expect(workflow).toContain(`python3 -B scripts/ci/test-${NAME}.py`);
    expect(read(`scripts/ci/test-${NAME}.py`)).toContain(MIGRATION);
  });

  it('a pass lost just after a break raises an alert the break cannot mute', () => {
    const rules = read('infra/monitoring/alert-rules.yml');
    const from = rules.indexOf('- alert: ClusterPassLostAfterBreak');
    expect(from).toBeGreaterThan(0);
    const rule = rules.slice(from, rules.indexOf('- alert:', from + 10));
    expect(rule).toContain('sum(increase(poker_cluster_pass_errors_total[5m])) > 0');
    expect(rule).toContain('and on() max_over_time(poker_maintenance_break_active[10m]) == 1');
    expect(rule).not.toContain('unless');
    expect(read('scripts/ci/test-fleet-throughput.sh')).toContain(
      'cash-pass-after-a-break.test.yml'
    );
  });
});
