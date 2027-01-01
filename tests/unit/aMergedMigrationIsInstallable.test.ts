/**
 * A MERGED MIGRATION IS ONE THE APPLIER WILL TAKE (2026-10-26).
 *
 * The merger dispatches every migration a PR adds (dispatch-merged-migrations.sh),
 * and apply-merged-migration.yml installs it. On 2026-10-25 two merged files
 * were dispatched and refused, and nothing owned them afterwards:
 *
 * - 20261025143717_digest_counts_original_alerts_rather_than_source_updates
 *   (run 40215906092): its `-- @live-proof:` comments followed COMMIT;, which
 *   the applier refuses (the 2026-10-19 packaging ruling). Nothing at merge
 *   time had asked the applier's question.
 * - 20261025233013_registered_add_on_breaks_are_sixty_seconds (run
 *   40252376234): dispatched into an announced engine maintenance window and
 *   refused at once, though the window releases in minutes.
 *
 * These cases pin the repair: one shared shape rule for the merge check and
 * the applier, and a bounded wait for a refusal that releases on its own.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

import { classifyMigration } from '../../scripts/ci/recording-only.mjs';
import { migrationTransactionShape } from '../../scripts/ci/migration-transaction-shape.mjs';
import { assertOrdinaryMigrationBudget } from '../../scripts/ci/migration-session-identity.mjs';
import { ordinaryMigrationBudgetMs } from '../../scripts/ci/migration-install-budget.mjs';
import { undeclaredNotNullPredicates } from '../helpers/partialIndexPredicates';

const ROOT = resolve(__dirname, '../..');
const DIR = join(ROOT, 'supabase/migrations');
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');

/** From here on, every migration on this branch must be one the applier takes. */
const CHECKED_FROM = '20261019000000';
/**
 * Unwrapped files from that period that were installed by another route
 * before the merge check existed. Each is already in production; none is ever
 * dispatched to the applier again. Never add a name here: wrap the file.
 */
const INSTALLED_BEFORE_THE_CHECK = new Set([
  '20261022014819_ca_orphaned_certification_account_sweep.sql',
  '20261022021302_remove_ca_orphaned_certification_account_sweep.sql',
  '20261022145452_a_diamond_bounty_paid_during_a_rebuy_reaches_the_winner_s_wa.sql',
  '20261022163616_anti_cheat_multi_account_v2_true_multi_accounts_only.sql',
  '20261022170343_anti_cheat_multi_account_v2_collapse_before_join.sql',
  '20261022172522_a_bust_backlog_pages_within_four_minutes.sql',
  '20261022173217_anti_cheat_multi_account_v2_use_ip_index.sql',
  '20261022173330_hourly_slots_after_the_daily_reset_are_not_breaks.sql',
  '20261022190328_the_small_sunrise_and_midnight_bounties_spawn_again.sql',
  '20261022190338_late_registration_never_seats_onto_a_table_being_broken.sql',
  '20261022191059_spin_sweep_finds_recent_spins_by_an_index.sql',
  '20261022220915_anti_cheat_multi_account_v3_device_hands_auto_ranges.sql',
  '20261023024134_the_jackpot_drop_goes_10_main_30_backup_60_promo.sql',
  '20261023030641_only_the_midway_union_jackpot_drops_10_30_60.sql',
  '20261023031034_the_pool_policy_is_read_only_to_the_service_role.sql',
  '20261023072007_the_horse_roster_is_the_top_performers_and_plo_is_the_best_o.sql',
  '20261023123901_the_promo_bank_check_counts_chips_moved_into_promo_from_the_.sql',
  '20261023160921_benched_horses_play_tournaments_and_only_the_roster_plays_ca.sql',
  '20261023160959_cash_game_stake_cap_allows_one_two_for_every_variant.sql',
  '20261023175018_the_lightning_pilot_club_is_exempt_from_the_horse_cash_roste.sql',
  '20261023175910_plo_roster_horses_play_plo_cash.sql',
  '20261023182203_the_horse_roster_sizes_itself_to_the_floor_and_keeps_its_hor.sql',
  '20261023192030_plo_low_stakes_open_to_the_roster_on_the_floor_sized_roster.sql',
  '20261024223153_woowoo_half_earned_rake_credited_to_kingfish.sql',
]);

/**
 * Byte-exact RECORDINGS of SQL production already ran (2026-10-31). These were
 * installed through the Supabase MCP during the platform-health programme with
 * statements that carried no BEGIN/COMMIT, and a recording must hash to the
 * ledger's own bytes (scripts/ci/recording-only.mjs), so wrapping the file would
 * make it a different migration. Each is pinned to its manifest row below; none
 * is ever dispatched to the applier - production answers ALREADY-APPLIED. This
 * set is closed: a new migration is wrapped, never added here.
 */
const RECORDED_UNWRAPPED_2026_10_31 = new Set([
  '20261031172116_operational_alerts_route_to_production_alerts_not_phone.sql',
  '20261031172724_closed_diamond_arena_alerts_are_intended_state.sql',
  '20261031172826_closed_arena_intent_covers_liveness_findings_only.sql',
  '20261031182341_a_stopped_table_is_caught_in_sixty_seconds.sql',
  '20261031182400_owner_holds_are_not_overdue_or_stopped_play.sql',
  '20261031182445_schedule_table_stall_watch_every_ten_seconds.sql',
  '20261031183410_lightning_latency_alerts_resolve_with_hysteresis.sql',
  '20261031184258_informational_diamond_journal_and_adjustment_approval_notices_arrive_closed.sql',
  '20261031190452_stall_watch_knows_waits_staleness_and_custody.sql',
  '20261031190637_stall_watch_restart_is_not_stale.sql',
  '20261031191120_mirror_alert_receipts_and_resolved_twins_are_informational.sql',
  '20261031191337_signup_audit_checks_auth_triggers_by_name.sql',
  '20261031192524_digest_phase4_health_and_security_keys.sql',
  '20261031202221_restart_gate_records_breaks_since_restart_certified_and_second_break.sql',
  '20261031202222_engine_deploy_exit_paths_are_recorded_for_every_run.sql',
  '20261031202225_stall_watch_maintenance_is_bounded.sql',
  '20261031203954_close_proven_street_integrity_false_positives_2026_10_31.sql',
]);

describe('a merged migration is one the applier will take', () => {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= CHECKED_FROM)
    .sort();

  it('checks a real, non-empty set of recent files', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it.each(
    files.filter(
      (f) =>
        !INSTALLED_BEFORE_THE_CHECK.has(f) &&
        !RECORDED_UNWRAPPED_2026_10_31.has(f) &&
        classifyMigration(`supabase/migrations/${f}`, { repo: ROOT }).manifestMatched !== true
    )
  )('%s', (file) => {
    const shape = migrationTransactionShape(file, read(file));
    expect(shape.ok ? 'installable' : shape.reason).toBe('installable');
  });

  // Existing installed recordings stay byte exact. The qualified long-running
  // settlement/accounting/thaw sources all predate this boundary; new ordinary
  // migrations must preserve the same bound the installer enforces.
  it.each(files.filter((f) => f.slice(0, 14) >= '20261106000000'))(
    'preserves the ordinary transaction budget before merging %s',
    (file) => {
      const sql = read(file);
      if (/^-- @install-window: daily-maintenance\s*$/m.test(sql)) return;
      // 12 s, or the declared budget of an admitted offline file
      // (migration-install-budget.mjs) - the same question the installer asks.
      expect(() =>
        assertOrdinaryMigrationBudget(sql, ordinaryMigrationBudgetMs(file, sql))
      ).not.toThrow();
    }
  );

  it('pins every 2026-10-31 unwrapped recording to its byte-exact manifest row', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts/ci/recorded-migrations.manifest.json'), 'utf8')
    ) as { recordings: Array<{ file: string; md5: string }> };
    for (const file of RECORDED_UNWRAPPED_2026_10_31) {
      const row = manifest.recordings.find((r) => r.file === `supabase/migrations/${file}`);
      expect(row, file).toBeDefined();
      expect(
        createHash('md5')
          .update(readFileSync(join(DIR, file)))
          .digest('hex'),
        file
      ).toBe(row?.md5);
      expect(migrationTransactionShape(file, read(file)).ok, file).toBe(false);
    }
  });

  it('keeps the grandfathered list closed: every name is a real, unwrapped file', () => {
    for (const file of INSTALLED_BEFORE_THE_CHECK) {
      expect(migrationTransactionShape(file, read(file)).ok, file).toBe(false);
    }
  });
});

describe('the shared shape rule', () => {
  it('accepts the corrected 20261025143717, its proofs moved inside the envelope', () => {
    const file = '20261025143717_digest_counts_original_alerts_rather_than_source_updates.sql';
    const sql = read(file);
    expect(migrationTransactionShape(file, sql).ok).toBe(true);
    expect(sql.split('\n').filter((l) => l.startsWith('-- @live-proof:'))).toHaveLength(3);
  });

  it('refuses a comment after COMMIT;, as the applier always has (2026-10-19 ruling)', () => {
    const shape = migrationTransactionShape(
      'x.sql',
      'BEGIN;\nSELECT 1;\nCOMMIT;\n-- @live-proof: true\n'
    );
    expect(shape.ok).toBe(false);
    expect(
      migrationTransactionShape('x.sql', '-- @live-proof: true\nBEGIN;\nSELECT 1;\nCOMMIT;\n').ok
    ).toBe(true);
  });

  it('still refuses a statement after COMMIT;', () => {
    const shape = migrationTransactionShape('x.sql', 'BEGIN;\nSELECT 1;\nCOMMIT;\nSELECT 2;\n');
    expect(shape.ok).toBe(false);
  });

  it('refuses a file with two transactions inside, as the applier would (20261227002853)', () => {
    const one = 'BEGIN;\nDO $a$ BEGIN\n  PERFORM 1;\nEND $a$;\nCOMMIT;\n';
    expect(migrationTransactionShape('one.sql', one).ok).toBe(true);
    const two = migrationTransactionShape('two.sql', `${one}\nBEGIN;\nSELECT 1;\nCOMMIT;\n`);
    expect(two.ok ? '' : two.reason).toContain('holds 2 COMMIT; statements');
    // Unified with migration-installer-claim-shape.mjs: catches COMMIT WORK, END, ROLLBACK, DO COMMIT too.
    expect(
      migrationTransactionShape('work.sql', 'BEGIN;\nSELECT 1;\nCOMMIT WORK;\nBEGIN;\nCOMMIT;\n').ok
    ).toBe(false);
    expect(
      migrationTransactionShape('end.sql', 'BEGIN;\nSELECT 1;\nEND;\nBEGIN;\nCOMMIT;\n').ok
    ).toBe(false);
    expect(
      migrationTransactionShape('rb.sql', 'BEGIN;\nSELECT 1;\nROLLBACK;\nBEGIN;\nCOMMIT;\n').ok
    ).toBe(false);
    expect(
      migrationTransactionShape('do_commit.sql', 'BEGIN;\nDO $$ BEGIN COMMIT; END $$;\nCOMMIT;\n')
        .ok
    ).toBe(false);
    // A COMMIT; inside a function body is that body's text, not a second transaction.
    const body =
      'BEGIN;\nCREATE PROCEDURE p() LANGUAGE plpgsql AS $p$ BEGIN\nCOMMIT;\nEND $p$;\nCOMMIT;\n';
    expect(migrationTransactionShape('body.sql', body).ok).toBe(true);
  });

  it('install-time backfills calling fn_send_message_once guard against pre-existing sends (20261227013435)', () => {
    // Incident 20261227013435: an install-time backfill called fn_send_message_once
    // without checking public.messenger_send_requests first; production already had a
    // hand-sent message for that request_id with slightly different copy and refused
    // the install with ERROR 23505: Message Request Conflicts With Previous Send.
    const recent = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= '20261227013435')
      .sort();
    for (const file of recent) {
      const sql = read(file);
      if (/^\s*--\s*SUPERSEDED/im.test(sql)) continue;
      if (!/\bfn_send_message_once\s*\(/i.test(sql)) continue;
      expect(
        sql,
        `${file} calls fn_send_message_once; guard against pre-existing public.messenger_send_requests rows so a re-run or prior send cannot fail with 23505`
      ).toMatch(/\bmessenger_send_requests\b/i);
    }
  });

  it('still refuses a file with no transaction of its own', () => {
    expect(migrationTransactionShape('x.sql', 'SELECT 1;\n').ok).toBe(false);
    expect(migrationTransactionShape('x.sql', 'BEGIN;\nSELECT 1;\n').ok).toBe(false);
  });

  it('keeps the sanctioned CREATE INDEX CONCURRENTLY preamble', () => {
    const file = '20260925205938_the_weekly_rakeback_gate_stops_proving_every_tournament_one_.sql';
    const shape = migrationTransactionShape(file, read(file));
    expect(shape.ok).toBe(true);
    if (shape.ok) expect(shape.indexes.length).toBeGreaterThan(0);
  });

  it('accepts operational_source_intake in CREATE INDEX CONCURRENTLY preamble and partial-index nullable predicate guard while rejecting unapproved schemas', () => {
    const intakeSql = [
      '-- @nullable: deliveries.inbox_event_id',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_source_intake_deliveries_inbox_event_id',
      '  ON operational_source_intake.deliveries (inbox_event_id)',
      '  WHERE inbox_event_id IS NOT NULL;',
      'BEGIN;',
      "SET LOCAL lock_timeout = '3s';",
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');
    const shape = migrationTransactionShape('intake.sql', intakeSql);
    expect(shape.ok).toBe(true);
    if (shape.ok) {
      expect(shape.indexes).toHaveLength(1);
      expect(shape.indexes[0]?.schema).toBe('operational_source_intake');
      expect(shape.indexes[0]?.table).toBe('deliveries');
    }
    expect(undeclaredNotNullPredicates(intakeSql)).toEqual([]);
    expect(
      undeclaredNotNullPredicates(
        intakeSql.replace('-- @nullable: deliveries.inbox_event_id\n', '')
      )
    ).toEqual([
      'idx_operational_source_intake_deliveries_inbox_event_id: deliveries.inbox_event_id',
    ]);

    const unknownSchemaSql = intakeSql.replace(
      'operational_source_intake.deliveries',
      'unapproved_schema.deliveries'
    );
    expect(migrationTransactionShape('bad.sql', unknownSchemaSql).ok).toBe(false);
  });
});

describe('the applier uses that rule and waits out a refusal that releases', () => {
  const applier = readFileSync(join(ROOT, 'scripts/ci/apply-recorded-migration.mjs'), 'utf8');
  const workflow = parse(
    readFileSync(join(ROOT, '.github/workflows/apply-merged-migration.yml'), 'utf8')
  );
  const job = workflow.jobs.apply;
  const run: string = job.steps.find((s: { id?: string }) => s.id === 'apply').run;

  it('asks the same shape question the merge check asks', () => {
    expect(applier).toContain("from './migration-transaction-shape.mjs'");
    expect(applier).toContain('migrationTransactionShape(file, sql)');
    expect(applier).not.toMatch(/COMMIT\\s\*;\\s\*\$\/i\.test\(sql\.trim\(\)\)/);
  });

  it('waits a bounded time on the database answer and sends nothing meanwhile', () => {
    expect(applier).toContain(
      "const DDL_ADMISSION_WAIT_MS = shorterOrDefault('APPLY_DDL_ADMISSION_WAIT_MS', 12 * 60_000);"
    );
    expect(applier).toContain(
      "const DDL_ADMISSION_POLL_MS = shorterOrDefault('APPLY_DDL_ADMISSION_POLL_MS', 15_000);"
    );
    // An override may only shorten the wait, and no workflow sets one.
    expect(applier).toContain('value <= fallback ? value : fallback');
    const workflows = readdirSync(join(ROOT, '.github/workflows'))
      .map((f) => readFileSync(join(ROOT, '.github/workflows', f), 'utf8'))
      .join('\n');
    expect(workflows).not.toContain('APPLY_DDL_ADMISSION_');
    expect(applier).toContain('last = await refusalNow();');
    // A check-only run never waits.
    expect(applier).toContain('DRY_RUN ? refusal : await waitForDdlAdmission(refusal)');
  });

  it('gives the queue and the job room for that wait', () => {
    const queue = Number(/deadline=\$\(\( \$\(date \+%s\) \+ (\d+) \)\)/.exec(run)?.[1]);
    expect(queue).toBeGreaterThanOrEqual(12 * 60);
    expect(run).toContain(`still active after ${queue}s`);
    expect(job['timeout-minutes']).toBe(
      "${{ (inputs.migration || github.event.client_payload.migration) == '20261116230906_data_reconciliation_exposes_original_bbj_contributions_and_a.sql' && 75 || 50 }}"
    );
    expect(50 * 60).toBeGreaterThanOrEqual(queue + 12 * 60 + 5 * 60);
    expect(75 * 60).toBeGreaterThanOrEqual(queue + 12 * 60 + 42 * 60 + 5 * 60);
  });
});
