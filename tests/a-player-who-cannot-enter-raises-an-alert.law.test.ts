/**
 * A PLAYER WHO CANNOT ENTER RAISES AN ALERT (2026-12-24).
 *
 * The client reports a Sign Up card nobody could use
 * (tests/a-player-who-cannot-enter-is-heard.law.test.tsx). The real collector
 * script counts the players behind those reports here, and the alert reads them.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

describe('the report reaches the operational alerts', () => {
  const root = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'entry-card-'));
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
  *client_error_events*) printf '%s' "$ENTRY_ROWS" ;;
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
        ENTRY_ROWS: rows,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts players, not reports', () => {
    const out = collect(
      JSON.stringify([
        { user_id: 'a', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'a', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'b', code: 'ENTRY_CARD_REOPENED' },
        { user_id: 'a', code: 'ENTRY_CONFIRM_HIDDEN' },
      ])
    );
    expect(out).toMatch(/^poker_entry_card_reopened_users_10m 2$/m);
    expect(out).toMatch(/^poker_entry_confirm_hidden_users_10m 1$/m);
    expect(out).toMatch(/^poker_entry_card_collect_ok 1$/m);
  });

  it('a failed read never prints a zero and never takes the money gauges down', () => {
    const out = collect('{"message":"permission denied"}');
    expect(out).toMatch(/^poker_money_undeclared_triggers 0$/m);
    expect(out).toMatch(/^poker_entry_card_collect_ok 0$/m);
    expect(out).not.toMatch(/^poker_entry_(card_reopened|confirm_hidden)_users/m);
  });

  it('one hidden Confirm, or three reopened cards, raises the alert', () => {
    const rules = readFileSync(join(root, 'infra/monitoring/alert-rules.yml'), 'utf8');
    expect(rules).toMatch(
      /alert: PlayersCouldNotEnterTournament\s+expr: \|\s+poker_entry_confirm_hidden_users_10m >= 1\s+or\s+poker_entry_card_reopened_users_10m >= 3\s/
    );
  });
});
