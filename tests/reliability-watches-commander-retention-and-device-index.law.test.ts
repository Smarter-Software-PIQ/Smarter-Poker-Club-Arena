import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20270102153000_harden_cron_watch_alert_propagation_commander_retention_and_slow_rpc_watch.sql'
);

describe('reliability watches, Commander retention, and anti-cheat device index hardening', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('is strictly non-engine so it installs immediately without waiting for an engine cutover', () => {
    expect(engineObjectsChanged(sql)).toEqual([]);
    expect(isNonEngineMigration(sql)).toBe(true);
  });

  it('builds a concurrent lower(device_id) expression index on anti_cheat_device_sightings', () => {
    expect(sql).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_anti_cheat_device_sightings_lower_device_user\s+ON public\.anti_cheat_device_sightings\s*\(lower\(device_id\),\s*user_id\)/
    );
  });

  it('archives cold commander_audit_logs non-destructively without attempting DELETE on the append-only table', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.commander_prune_ephemeral_telemetry'
    );
    const end = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_cron_failure_watch');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = sql.slice(start, end);
    expect(body).not.toMatch(/DELETE\s+FROM\s+public\.commander_audit_logs\b/i);
    expect(body).toMatch(/INSERT\s+INTO\s+public\.commander_audit_logs_archive\b/i);
    expect(body).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM public\.commander_audit_logs_archive\b/i);
  });

  it('stops fn_ca_cron_failure_watch from re-opening resolved historical failures until a newer failure occurs', () => {
    const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_cron_failure_watch');
    const end = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_mark_operational_alert_verified_fixed'
    );
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = sql.slice(start, end);
    expect(body).toContain("di.closure_basis IN ('operator', 'verified_remeasured')");
    expect(body).toContain(
      'di.resolved_at >= COALESCE(day.latest_failed_at, day.last_finished_at)'
    );
    expect(body).toContain('d.start_time > di.resolved_at');
  });

  it('propagates verified_fixed across sibling operational_alert_events sharing an incident_key and locks all RPC grants to service_role', () => {
    expect(sql).toContain("'propagated_from_event_id', p_event_id");
    expect(sql).toContain("'propagated_count', v_propagated");
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_slow_rpc_statement_watch');
    for (const sig of [
      'public.commander_prune_ephemeral_telemetry(integer, integer, integer)',
      'public.fn_ca_cron_failure_watch()',
      'public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)',
      'public.fn_ca_slow_rpc_statement_watch(bigint, numeric)',
    ]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${sig}`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${sig}`);
    }
  });
});
