/**
 * ONE PLAYER SHUT OUT IS HEARD (2026-12-24).
 *
 * From 2026-12-21 one player's page refused one Diamond Spins receipt on every visit, 87
 * times over three days, and no alert fired: every rule there was needed ten people. The
 * real collector script counts such a player here and one is enough; and the daily summary
 * names any fault that keeps failing for one person and almost nobody else.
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

describe('a wheel receipt a page cannot read reaches the operational alerts', () => {
  const root = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'wheel-unread-'));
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
  *client_error_events*code=eq.WheelReceiptUnverified*) printf '%s' "$WHEEL_ROWS" ;;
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
        WHEEL_ROWS: rows,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts players, not reports', () => {
    const out = collect(JSON.stringify(['a', 'a', 'b', 'c', null].map((user_id) => ({ user_id }))));
    expect(out).toMatch(/^poker_wheel_receipt_unread_users_60m 3$/m);
    expect(out).toMatch(/^poker_wheel_receipt_unread_collect_ok 1$/m);
  });

  it('a failed read never prints a zero and never takes the money gauges down', () => {
    const out = collect('{"message":"permission denied"}');
    expect(out).toMatch(/^poker_money_undeclared_triggers 0$/m);
    expect(out).toMatch(/^poker_wheel_receipt_unread_collect_ok 0$/m);
    expect(out).not.toMatch(/^poker_wheel_receipt_unread_users/m);
  });

  it('one player is enough', () => {
    const rules = readFileSync(join(root, 'infra/monitoring/alert-rules.yml'), 'utf8');
    expect(rules).toMatch(
      /alert: WheelReceiptUnreadable\s+expr: \|\s+poker_wheel_receipt_unread_users_60m >= 1\s+for: 0m/
    );
  });

  it('the code it counts is the one the page reports, for a spin and for a past spin', () => {
    const service = readFileSync(join(root, 'src/services/DiamondWheelService.ts'), 'utf8');
    expect(service).toContain("this.name = 'WheelReceiptUnverified'");
    expect(service).toContain('throw new WheelReceiptUnverified(error)');
    const reporter = readFileSync(join(root, 'src/utils/errorReporter.ts'), 'utf8');
    expect(reporter).toMatch(/\.name/);
  });
});

describe('the daily summary names a fault that belongs to one person', () => {
  const migrations = resolve(__dirname, '../supabase/migrations');
  const FILE = '20261225021102_one_person_stuck_on_one_fault_is_heard.sql';
  const sql = readFileSync(join(migrations, FILE), 'utf8');
  const rule = sql.slice(sql.indexOf('$new$'), sql.lastIndexOf('$new$'));

  it('on the second day, at twenty times, and only when almost nobody else meets it', () => {
    expect(rule).toMatch(
      /today AND days >= 2 AND times >= public\.fn_sp_setting\('client_error_one_person_times', 20\)/
    );
    expect(rule).toMatch(/people <= public\.fn_sp_setting\('client_error_one_person_people', 3\)/);
    expect(rule).toMatch(/count\(\*\) OVER \(PARTITION BY m\.fault\) AS people/);
    expect(rule).toMatch(/automated IS NOT TRUE/);
  });

  it('no later migration rewrites the summary without it', () => {
    const later = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql') && name > FILE)
      .filter((name) =>
        /FUNCTION\s+public\.fn_sp_digest_attention\s*\(\s*p_day/i.test(
          readFileSync(join(migrations, name), 'utf8')
        )
      )
      .filter(
        (name) =>
          !readFileSync(join(migrations, name), 'utf8').includes('ONE_PERSON_ONE_FAULT_20261225')
      );
    expect(later).toEqual([]);
  });
});
