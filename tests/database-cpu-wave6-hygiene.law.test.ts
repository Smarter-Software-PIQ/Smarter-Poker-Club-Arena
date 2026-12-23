/**
 * LAW: DATABASE CPU WAVE 6 - COVERING `tournament_tickets`, ZERO-SORT
 *      `venue_live_tables`, SARGABLE SINGLE-PASS `hub_my_games`, ALL-WAVE
 *      CPU INDEX PROTECTION & DOLLAR-QUOTE / INLINE-FK GUARD HARDENING (2026-12-23)
 *
 * Registry: docs/laws.d/tests-database-cpu-wave6-hygiene.md
 *
 * Root causes closed by migration 20261223022500 & Wave 6 law hardening:
 *   1. `public.tournament_tickets` (315,827 PostgREST calls, 111,285 seq scans,
 *      75.14M blocks) lacked a covering `(holder_id, club_id, status) INCLUDE (id, value)`
 *      index for 217,422 player/cashier ticket reads & head counts, and lacked a
 *      generic-plan sargable `(status, redemption_mode, id) INCLUDE (source_tournament_id)
 *      WHERE source_refund_entitlement_id IS NULL AND source_tournament_id IS NOT NULL`
 *      index for 99,877 direct-award ticket scans.
 *   2. `public.venue_live_tables` (96,772 range-sort queries, 836.9s CPU, 52.12M blocks)
 *      had `idx_live_tables_timestamp (scrape_timestamp)` without `id DESC`, forcing
 *      explicit `Sort` nodes on `ORDER BY scrape_timestamp DESC, id DESC`.
 *   3. `public.hub_my_games(uuid)` (`20261222151911`) sequentially scanned
 *      `public.cash_games` on `club_id IN (...) OR union_id IN (...)` due to missing
 *      `idx_cash_games_union_id_fk`, walked historical closed feeder tables due to
 *      non-sargable `coalesce(t.lifecycle, '') <> 'closed'`, and evaluated
 *      `fn_cash_game_open_seats` twice per live table due to unmaterialized `running`.
 *   4. `public.trivia_tournament_horse_actions` (231,180 updates at 34.5% HOT across
 *      3 B-tree indexes) ran at default `fillfactor = 100`.
 *   5. Wave 1-4 CPU hygiene laws relied on hardcoded `$function$` delimiters and
 *      missed statement-bounded inline `CREATE TABLE` / `ADD COLUMN` `REFERENCES`
 *      and lacked `DROP INDEX` protection across the 56 Wave 1-5 CPU indexes.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM CI module
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
// @ts-expect-error plain ESM CI module
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
// @ts-expect-error plain ESM CI module
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
// @ts-expect-error plain ESM CI module
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
// @ts-expect-error plain ESM CI module
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
// @ts-expect-error plain ESM CI module
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
// @ts-expect-error plain ESM CI module
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';
// @ts-expect-error plain ESM CI module
import { tableSizeAndLockFindings } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';
// @ts-expect-error plain ESM CI module
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { undeclaredNotNullPredicates } from './a-partial-index-never-names-a-not-null-column.law.test';
import {
  extractSqlFunctionParts,
  scanUnindexedParentFks,
  stripSqlComments,
} from './helpers/sqlCpuHygieneParsers';

const HOT_PARENTS = ['clubs', 'profiles', 'tournaments', 'tables', 'hand_history'] as const;
const WAVE2_PARENTS = [
  'cash_games',
  'ca_promo_profit_event_generations',
  'accounting_notifications',
] as const;

const ROOT = join(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase', 'migrations');
const ENFORCE_FROM = '20261223022500';
const MIG_W6 = '20261223022500_cpu_wave6_tickets_venues_hub_games_and_fillfactor.sql';

export const PROTECTED_ALL_WAVE_CPU_INDEXES = [
  // Wave 1
  'idx_accounting_conversations_sender_conv',
  'idx_accounting_conversations_recipient_conv',
  'idx_union_clubs_club_id',
  'idx_clubs_live_non_retired',
  'idx_operational_alert_events_source_alert_last_received',
  'idx_cash_games_lightning_cluster',
  'idx_rake_records_tournament_id_fk',
  'idx_tournaments_restart_source_id_fk',
  'idx_tables_tournament_id_fk',
  'idx_tournament_refund_entitlements_source_sat_fk',
  'idx_chip_transactions_to_user_id_fk',
  'idx_chip_transactions_from_user_id_fk',
  'idx_action_audit_logs_target_user_id_fk',
  // Wave 2
  'idx_tables_cluster_id_fk',
  'idx_ca_promo_profit_head_components_gen_fk',
  'idx_ca_promo_profit_tourn_hand_sources_gen_fk',
  'idx_ca_promo_profit_earning_sources_gen_fk',
  'idx_ca_promo_profit_obligation_earnings_gen_fk',
  'idx_ca_promo_profit_event_gens_prior_gen_fk',
  'idx_club_wallet_transactions_actor_id_fk',
  'idx_game_management_events_recipient_id_fk',
  'idx_trivia_tourn_horse_actions_tourn_round',
  'idx_engine_maint_break_log_ended_at',
  'idx_tournaments_bounty_only_pko_watch',
  'idx_social_messages_conv_unread_live',
  'idx_push_outbox_accounting_notif_id_fk',
  // Wave 3
  'idx_financial_alerts_unresolved_cover',
  'idx_cron_execution_log_job_started_status_cover',
  'idx_tournament_rake_settlements_attribution_gaps',
  'idx_table_seats_live_horse_table',
  'idx_vlv_poker_eligible_scraped',
  'idx_vlv_eligible_checked_at',
  'idx_vlv_eligible_type_published',
  'idx_vlv_eligible_source_published',
  'idx_poker_news_slug',
  'idx_poker_news_category_published',
  'idx_cash_games_club_id_fk',
  // Wave 4
  'idx_tournaments_completed_id',
  'idx_tables_live_floor_by_club',
  'idx_tables_live_floor_by_union',
  'idx_tables_club_recent_floor',
  'idx_tables_union_recent_floor',
  'idx_social_likes_user_created_at',
  'idx_tsmr_user_id',
  // Wave 5
  'idx_profiles_username',
  'idx_profiles_email',
  'idx_profiles_email_lower',
  'idx_profiles_is_horse_id',
  'idx_profiles_id_text_is_horse',
  'idx_poker_news_pub_published_at',
  'idx_poker_news_pub_cat_published_at',
  'idx_poker_news_pub_views_published_at',
  'idx_poker_news_source_pub_published_at',
  'idx_poker_news_source_scraped_at',
  'idx_accounting_conversations_conv_full_cover',
  'idx_free_buy_redemptions_live_tourn',
  // Wave 6
  'idx_tournament_tickets_holder_club_status_val',
  'idx_tournament_tickets_direct_award_status_mode_id',
  'idx_venue_live_tables_scrape_ts_id_desc',
  'idx_venue_live_tables_slug_scrape_ts_id_desc',
  'idx_cash_games_union_id_fk',
  'idx_tables_cluster_active_open',
];

export function findWave6SqlRegressionViolations(sql: string): string[] {
  const cleaned = stripSqlComments(sql);
  const hits: string[] = [];

  for (const idx of PROTECTED_ALL_WAVE_CPU_INDEXES) {
    const dropRe = new RegExp(
      `\\bDROP\\s+INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?(?:(?:public|smarter_private)\\.)?${idx}\\b`,
      'i'
    );
    if (dropRe.test(cleaned)) {
      hits.push(`drops protected Wave 1-6 CPU index ${idx}`);
    }
  }

  for (const tbl of ['trivia_tournament_horse_actions']) {
    const resetRe = new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?${tbl}\\s+RESET\\s*\\([^)]*\\bfillfactor\\b`,
      'i'
    );
    const ff100Re = new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?${tbl}\\s+SET\\s*\\([^)]*\\bfillfactor\\s*=\\s*(?:9[1-9]|100)\\b`,
      'i'
    );
    if (resetRe.test(cleaned) || ff100Re.test(cleaned)) {
      hits.push(`reverts HOT-update fillfactor protection on public.${tbl}`);
    }
  }

  for (const { header, body } of extractSqlFunctionParts(cleaned, '(?:public\\.)?hub_my_games')) {
    if (!/\bSECURITY\s+INVOKER\b/i.test(header)) {
      hits.push('hub_my_games drops SECURITY INVOKER');
    }
    if (!/\brunning\s+AS\s+MATERIALIZED\s*\(/i.test(body)) {
      hits.push(
        'hub_my_games omits `running AS MATERIALIZED` (guards single-pass fn_cash_game_open_seats evaluation)'
      );
    }
    if (!/\bt\.cluster_id\s+IS\s+NOT\s+NULL\b/i.test(body)) {
      hits.push(
        'hub_my_games omits `t.cluster_id IS NOT NULL` partial-index sargability predicate for idx_tables_cluster_active_open'
      );
    }
  }

  return hits;
}

describe('LAW: Supabase CPU Wave 6 - tickets/venue indexes, materialized hub_my_games, all-wave index protection & guard parser hardening', () => {
  const sqlW6 = readFileSync(join(MIG_DIR, MIG_W6), 'utf8');

  it('static regression detectors reject dropping Wave 1-6 indexes, unmaterialized hub_my_games, custom dollar-quote bypasses, and inline unindexed FKs', () => {
    const badSql = `
      DROP INDEX CONCURRENTLY IF EXISTS public.idx_tables_cluster_id_fk;
      DROP INDEX IF EXISTS public.idx_tournament_tickets_holder_club_status_val;
      ALTER TABLE public.trivia_tournament_horse_actions SET (fillfactor = 100);
      CREATE OR REPLACE FUNCTION public.hub_my_games(p_user_id uuid)
      RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER AS $$
        WITH running AS (SELECT 1 AS tables, 1 AS seats)
        SELECT jsonb_build_object('tables', (SELECT tables FROM running), 'seats', (SELECT seats FROM running));
      $$;
    `;
    expect(findWave6SqlRegressionViolations(badSql)).toHaveLength(5);
    expect(findWave6SqlRegressionViolations(sqlW6)).toEqual([]);

    // Verify extractSqlFunctionParts parses $$, $fn$, $body$, and $function$ dollar-quote tags identically
    expect(
      extractSqlFunctionParts(
        `CREATE OR REPLACE FUNCTION public.fn_demo(p uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1; $$;`,
        '(?:public\\.)?fn_demo'
      )
    ).toHaveLength(1);
    expect(
      extractSqlFunctionParts(
        `CREATE OR REPLACE FUNCTION public.fn_demo(p uuid) RETURNS void LANGUAGE sql AS $fn$ SELECT 1; $fn$;`,
        '(?:public\\.)?fn_demo'
      )
    ).toHaveLength(1);

    // Verify scanUnindexedParentFks catches inline CREATE TABLE and ALTER TABLE ADD COLUMN REFERENCES without crossing statement semicolons
    expect(
      scanUnindexedParentFks(
        `CREATE TABLE public.new_child_events (id uuid PRIMARY KEY, tournament_id uuid NOT NULL REFERENCES public.tournaments(id));`,
        HOT_PARENTS
      )
    ).toHaveLength(1);
    expect(
      scanUnindexedParentFks(
        `ALTER TABLE public.new_child_events ADD COLUMN profile_id uuid REFERENCES public.profiles(id);`,
        HOT_PARENTS
      )
    ).toHaveLength(1);
    expect(
      scanUnindexedParentFks(
        `CREATE TABLE public.pk_child_events (profile_id uuid PRIMARY KEY REFERENCES public.profiles(id));`,
        HOT_PARENTS
      )
    ).toEqual([]);
    expect(
      scanUnindexedParentFks(
        `CREATE TABLE public.cluster_child (id uuid PRIMARY KEY, game_id uuid REFERENCES public.cash_games(id));`,
        WAVE2_PARENTS
      )
    ).toHaveLength(1);
  });

  it('Wave 6 migration (20261223022500) passes all static transaction, cost, probe, security, lock, pin, nullable, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_W6, sqlW6)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W6, sqlW6)).toEqual([]);
    expect(missingProbes(sqlW6)).toEqual([]);
    expect(lintMigration(sqlW6, MIG_W6)).toEqual([]);
    expect(findBannedDashLines(sqlW6)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sqlW6)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_W6,
        sqlW6,
        new Map([
          ['public.tables', 88751],
          ['public.trivia_tournament_horse_actions', 5397],
          ['public.cash_games', 752],
          ['public.venue_live_tables', 163],
          ['public.tournament_tickets', 144],
        ])
      )
    ).toEqual([]);
    expect(replacesMd5Pins(sqlW6)).toHaveLength(1);
    expect(undeclaredNotNullPredicates(sqlW6)).toEqual([]);
    const proofs = declaredProofs(sqlW6);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration >= 20261223022500 obeys all Wave 6 CPU class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files).toContain(MIG_W6);
    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');
      expect(findWave6SqlRegressionViolations(sql), file).toEqual([]);
    }
  });

  it('executes native PostgreSQL 17 fails-before / passes-after harness cleanly', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-database-cpu-wave6-hygiene.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PG17_CPU_WAVE6_HYGIENE_PROOF_OK');
  }, 120_000);
});
