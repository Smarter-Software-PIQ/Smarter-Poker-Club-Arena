/**
 * A TERMS LOCKOUT RAISES AN ALERT (2026-12-24).
 *
 * The database refused the terms the published client sends for four hours. 21
 * players could not enter, a few an hour, and no alert fired. The real collector
 * script counts them here, and the alert reads that count.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

describe('a terms refusal reaches the operational alerts', () => {
  const root = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'terms-lockout-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(dir, 'engine.env'),
    'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-key\n'
  );
  const money = Object.fromEntries(
    [
      'settlement_failure_rate',
      'settlement_window_hands',
      'settlement_stuck',
      'money_undeclared_triggers',
      'financial_alerts_unresolved',
      'financial_alerts_stale_critical',
      'financial_alerts_distinct_conditions',
      'cron_pg_runs',
      'cron_pg_failures',
      'cron_openclaw_stale',
      'cron_openclaw_worst_silence_minutes',
      'cron_jobs_skipping_all_work',
    ].map((name) => [name, 0])
  );
  writeFileSync(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
case "$*" in
  *fn_monitoring_health_snapshot*) printf '%s' '${JSON.stringify([money])}' ;;
  *client_error_events*Terms%20have%20changed*) printf '%s' "$TERMS_ROWS" ;;
  *) exit 7 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const collect = (rows: string) =>
    execFileSync('bash', [join(root, 'server/scripts/collect-monitoring-health.sh')], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        ENGINE_ENV_FILE: join(dir, 'engine.env'),
        DRY_RUN: '1',
        TERMS_ROWS: rows,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts players, not reports', () => {
    const out = collect(JSON.stringify(['a', 'a', 'b', 'c', null].map((user_id) => ({ user_id }))));
    expect(out).toMatch(/^poker_terms_refused_users_60m 3$/m);
    expect(out).toMatch(/^poker_terms_refused_collect_ok 1$/m);
  });

  it('a failed read never prints a zero and never takes the money gauges down', () => {
    const out = collect('{"message":"permission denied"}');
    expect(out).toMatch(/^poker_money_undeclared_triggers 0$/m);
    expect(out).toMatch(/^poker_terms_refused_collect_ok 0$/m);
    expect(out).not.toMatch(/^poker_terms_refused_users/m);
  });

  it('three refused players in an hour raise a critical alert', () => {
    const rules = readFileSync(join(root, 'infra/monitoring/alert-rules.yml'), 'utf8');
    expect(rules).toMatch(
      /alert: PlayersLockedOutByTerms\s+expr: \|\s+poker_terms_refused_users_60m >= 3\s+for: 0m\s+labels:\s+severity: critical/
    );
  });

  it('the words it counts are the words the newest accept function raises', () => {
    const migrations = join(root, 'supabase/migrations');
    const newest = readdirSync(migrations)
      .filter((name) => /^202(6112|612|7)/.test(name))
      .sort()
      .map((name) => readFileSync(join(migrations, name), 'utf8'))
      .filter((sql) =>
        /CREATE (OR REPLACE )?FUNCTION public\.fn_ca_accept_terms_revision\(/i.test(sql)
      )
      .at(-1);
    expect(newest).toContain('Terms have changed');
  });
});
