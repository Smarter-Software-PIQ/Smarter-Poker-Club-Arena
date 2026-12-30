import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isNonEngineMigration, engineObjectsChanged } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_REL =
  'supabase/migrations/20261230213000_wave3_prune_fk_index_low_chips_and_fleet_health.sql';
const MIGRATION_SQL = readFileSync(resolve(process.cwd(), MIGRATION_REL), 'utf8');

describe('Wave 3: prune FK index, low-chips open-user index, and fleet health summary', () => {
  it('stays strictly non-engine so it can ship without waiting for an engine cutover', () => {
    expect(isNonEngineMigration(MIGRATION_SQL)).toBe(true);
    expect(engineObjectsChanged(MIGRATION_SQL)).toEqual([]);
  });

  it('indexes operational_source_intake.deliveries(inbox_event_id) concurrently with indisvalid guard', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_source_intake_deliveries_inbox_event_id\s+ON operational_source_intake\.deliveries\s*\(inbox_event_id\)\s+WHERE inbox_event_id IS NOT NULL/i
    );
    expect(MIGRATION_SQL).toMatch(
      /-- @nullable: operational_source_intake\.deliveries\.inbox_event_id/
    );
    expect(MIGRATION_SQL).toMatch(/indisvalid/);
  });

  it('indexes public.ca_promo_play_through_grants(user_id, club_id) concurrently for open grants', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_play_through_grants_open_user\s+ON public\.ca_promo_play_through_grants\s*\(user_id,\s*club_id\)\s+INCLUDE\s*\(cycle_started_at,\s*granted_at\)\s+WHERE closed_at IS NULL/i
    );
  });

  it('extends fn_ca_minute_watch_health_summary with slow_watches and failing_cron_jobs in ok verdict', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE OR REPLACE FUNCTION public\.fn_ca_minute_watch_health_summary\(\)/
    );
    expect(MIGRATION_SQL).toMatch(/last_duration_ms\s*>\s*5000/);
    expect(MIGRATION_SQL).toMatch(/cron\.job_run_details/);
    expect(MIGRATION_SQL).toMatch(/'slow_watches',\s*v_slow/);
    expect(MIGRATION_SQL).toMatch(/'failing_cron_jobs',\s*v_failing_crons/);
    expect(MIGRATION_SQL).toMatch(/jsonb_array_length\(v_slow\)\s*=\s*0/);
    expect(MIGRATION_SQL).toMatch(/jsonb_array_length\(v_failing_crons\)\s*=\s*0/);
    expect(MIGRATION_SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_minute_watch_health_summary\(\) FROM PUBLIC, anon, authenticated;/
    );
    expect(MIGRATION_SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_ca_minute_watch_health_summary\(\) TO service_role;/
    );
  });
});
