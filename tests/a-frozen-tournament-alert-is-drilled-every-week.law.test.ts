import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A frozen tournament alert is drilled every week.
 *
 * The alerts built after the Nightly 35K froze on 2026-12-30 were each proven
 * once, by the probe of the migration that installed them. Migration
 * 20261231081035 adds public.fn_ca_alert_route_drill(), run by the weekly job
 * ca-alert-route-drill-weekly: it sends synthetic alerts down the real owner
 * alert route, checks the bell and the Messenger message the route writes,
 * unwinds every row, and records a real alert for the agents (never the
 * owner) when a check fails. This law pins the drill and the links of the
 * chain the drill does not send through: the rule file's labels, the rule
 * fixture and Alertmanager's route to the intake endpoint.
 * tests/unit/aFrozenTournamentAlertIsDrilledEveryWeek.pg.test.ts runs the
 * drill on PostgreSQL against the production images.
 *
 * Registry: docs/laws.d/tests-a-frozen-tournament-alert-is-drilled-every-week.md
 */
const root = resolve(__dirname, '..');
const dir = resolve(root, 'supabase/migrations');
const VERSION = '20261231081035';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const PAGED = [
  'TournamentRestartLoop',
  'TournamentDatabaseLaneStarved',
  'TournamentBustsNotRecorded',
];

describe('a frozen tournament alert is drilled every week', () => {
  it('is one transaction with live proofs and a probe that runs the drill', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(6);
    expect(sql).toContain('-- @probe-for: public.fn_ca_alert_route_drill');
    expect(sql).toContain('v_run := public.fn_ca_alert_route_drill();');
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('sends through the function the intake writer calls, shaped as Alertmanager sends it', () => {
    expect(sql).toContain(
      "v_id := public.fn_record_operational_alert(\n      'alertmanager', 'alert-route-drill:' || v_stamp || ':1', 'TournamentRestartLoop', 'firing', 'critical',"
    );
    // The intake's batch writer is a loop over that same function.
    expect(read('tests/fixtures/alert-route-drill/fn_record_operational_alerts.sql')).toContain(
      'v_ids := array_append(v_ids, public.fn_record_operational_alert('
    );
    // Every alert the drill records is addressed to the fleet, as the intake addresses it.
    expect(
      sql.match(
        /\|\| jsonb_build_object\('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'\)/g
      )
    ).toHaveLength(7);
    expect(sql).toContain("'receiver', 'codex-inbox'");
    for (const alert of [...PAGED, 'PokerSettlementBlocked'])
      expect(sql).toContain(`fn_ca_owner_page_kind('alertmanager', '${alert}', 'critical')`);
    expect(sql).toContain(
      "fn_ca_owner_page_kind('financial-alerts-backfill', 'fn_ca_bust_backlog_page', 'critical')"
    );
  });

  it('checks the bell and the Messenger message the route wrote', () => {
    expect(sql).toContain("n.title = 'Tournament Is Frozen'");
    expect(sql).toContain("n.data->>'inbox_id' = v_id::text");
    expect(sql).toContain("m.request_id = md5('owner-real-alert:' || v_id::text)::uuid");
    expect(sql).toContain('m.conversation_id = v_conversation AND m.sender_id = v_sender');
    expect(sql).toContain('v_bells IS DISTINCT FROM v_recipients');
    // notifications.created_at defaults to now(), the start of the transaction, so a
    // row is never newer than a clock read inside it. Compared with v_t0 the drill
    // found no bell on production and held every newer migration (2026-12-31), while
    // the stand-in table stamped rows with clock_timestamp() and passed.
    expect(sql).not.toMatch(/created_at >=? v_t0/);
    expect(sql.match(/n\.created_at = now\(\)/g)).toHaveLength(2);
    expect(read('tests/fixtures/alert-route-drill/stubs.sql')).toMatch(
      /TABLE public\.notifications \([^;]*created_at timestamptz DEFAULT now\(\)/
    );
  });

  it('unwinds every row it sent, pass or fail, and checks that nothing remains', () => {
    expect(sql).toContain("RAISE EXCEPTION 'alert-route-drill-unwind' USING ERRCODE = c_unwind;");
    expect(sql).toContain("WHEN SQLSTATE 'ZD001' THEN NULL;");
    // The unwinding raise is the last statement of the block the arms run in.
    const block = sql.slice(sql.indexOf('-- 3 to 7.'), sql.indexOf("WHEN SQLSTATE 'ZD001'"));
    expect(block.trim().endsWith('EXCEPTION')).toBe(true);
    expect(block).toContain('-- 7. A blocked settlement');
    expect(sql).toContain("'drill_left_nothing'");
    expect(sql).toMatch(
      /^-- @live-proof: \(SELECT count\(\*\) FROM public\.operational_alert_events WHERE source IN \('alertmanager', 'financial-alerts-backfill'\) AND event_key >= 'alert-route-drill:' AND event_key < 'alert-route-drilm' AND event_key LIKE 'alert-route-drill:%'\) = 0$/m
    );
  });

  it('raises a real alert for the agents when a check fails, and never pages the owner with it', () => {
    expect(sql).toContain("'AlertRouteDrillFailed', 'firing', 'critical',");
    expect(sql).toMatch(
      /^-- @live-proof: public\.fn_ca_owner_page_kind\('alert-route-drill', 'AlertRouteDrillFailed', 'critical'\) IS NULL$/m
    );
    // No later mapping may route the drill's own failure to the owner.
    for (const [name, text] of [[file!, sql] as const, ...later])
      expect(text, name).not.toMatch(/p_source = ''?alert-route-drill''?/);
  });

  it('runs weekly, outside the daily window, the hourly break and prime time', () => {
    expect(sql).toContain(
      "SELECT cron.schedule('ca-alert-route-drill-weekly', '23 16 * * 2', 'SELECT public.fn_ca_alert_route_drill();');"
    );
    expect(read('docs/attestation/cron-roster.tsv')).toContain(
      '\nca-alert-route-drill-weekly\t23 16 * * 2\n'
    );
    for (const [name, text] of later)
      expect(text, name).not.toMatch(/cron\.unschedule\('ca-alert-route-drill-weekly'\)/);
  });

  it('keeps the links the drill does not send through: rule labels, rule fixture, Alertmanager route', () => {
    const rules = read('infra/monitoring/tournament-rules.yml');
    const fixture = read('tests/monitoring/tournament-frozen.test.yml');
    for (const alert of PAGED) {
      const rule = rules.slice(rules.indexOf(`- alert: ${alert}\n`));
      const labels = rule.slice(rule.indexOf('labels:'), rule.indexOf('annotations:'));
      expect(rules, alert).toContain(`- alert: ${alert}\n`);
      expect(labels, alert).toContain('severity: critical');
      expect(labels, alert).toContain('component: tournament');
      expect(fixture, alert).toContain(`alertname: ${alert}\n`);
    }
    expect(fixture).toMatch(/exp_labels:\n\s+severity: critical\n\s+component: tournament/);
    const alertmanager = read('infra/monitoring/alertmanager.yml');
    const route = alertmanager.slice(alertmanager.indexOf('- component="tournament"'));
    expect(route.slice(0, route.indexOf('continue:'))).toContain('receiver: codex-inbox');
    const receiver = alertmanager.slice(alertmanager.indexOf('- name: codex-inbox'));
    expect(receiver.slice(0, receiver.indexOf('send_resolved'))).toContain(
      'url: https://smarter.poker/api/internal/alertmanager-page'
    );
  });
});
