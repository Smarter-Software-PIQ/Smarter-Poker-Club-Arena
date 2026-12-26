/**
 * A MISSED ADD-ON IS HEARD (2026-12-25).
 *
 * The engine counts the Horses an add-on break leaves behind; a person buys from the page and was
 * counted nowhere. The real collector script counts each such person once, and one is enough.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

describe('a person who missed an add-on they asked for in time is heard', () => {
  const root = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'addon-missed-'));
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
  *client_error_events*code=eq.ADDON_NOT_SERVED*) printf '%s' "$ADDON_ROWS" ;;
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
        ADDON_ROWS: rows,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('counts people, not attempts', () => {
    const out = collect(JSON.stringify([{ user_id: 'a' }, { user_id: 'a' }, { user_id: 'b' }]));
    expect(out).toMatch(/^poker_tournament_addon_people_missed_15m 2$/m);
    expect(out).toMatch(/^poker_tournament_addon_people_collect_ok 1$/m);
    expect(collect('[]')).toMatch(/^poker_tournament_addon_people_missed_15m 0$/m);
  });

  it('an answer it cannot read is not a zero', () => {
    const out = collect('not json');
    expect(out).not.toMatch(/^poker_tournament_addon_people_missed_15m /m);
    expect(out).toMatch(/^poker_tournament_addon_people_collect_ok 0$/m);
  });
});
