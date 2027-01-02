import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20270102153000_cron_watch_alert_propagation_commander_prune_and_rpc.sql'
);

describe('reliability watches, Commander retention, and anti-cheat device index hardening', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('is strictly non-engine so it installs immediately without waiting for an engine cutover', () => {
    expect(engineObjectsChanged(sql)).toEqual([]);
    expect(isNonEngineMigration(sql)).toBe(true);
  });

  it('builds concurrent indexes on anti_cheat_device_sightings lower(device_id) and commander_audit_logs (created_at)', () => {
    expect(sql).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_anti_cheat_device_sightings_lower_device_user\s+ON public\.anti_cheat_device_sightings\s*\(lower\(device_id\),\s*user_id\)/
    );
    expect(sql).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_audit_logs_created_at\s+ON public\.commander_audit_logs\s*\(created_at\)/
    );
  });

  it('archives cold commander_audit_logs non-destructively with constant timestamp parameter for index range scans', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.commander_prune_ephemeral_telemetry'
    );
    const end = sql.indexOf('DO $edit_cron_failure_watch$');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = sql.slice(start, end);
    expect(body).not.toMatch(/DELETE\s+FROM\s+public\.commander_audit_logs\b/i);
    expect(body).toMatch(/INSERT\s+INTO\s+public\.commander_audit_logs_archive\b/i);
    expect(body).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM public\.commander_audit_logs_archive\b/i);
    expect(body).toContain('v_now timestamptz := clock_timestamp();');
    expect(body).not.toMatch(/WHERE\s+[^\n]*clock_timestamp\(\)/i);
  });

  it('stops fn_ca_cron_failure_watch from re-opening resolved historical failures and declares its guard redefinition', () => {
    const start = sql.indexOf('DO $edit_cron_failure_watch$');
    const end = sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_mark_operational_alert_verified_fixed'
    );
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = sql.slice(start, end);
    expect(body).toContain("di.closure_basis IN ('operator', 'verified_remeasured')");
    expect(body).toContain('di.resolved_at >= COALESCE(');
    expect(body).toContain('d.start_time > di.resolved_at');
    expect(body).toContain(
      "SELECT public.fn_ca_declare_guard_redefinition('fn_ca_cron_failure_watch'"
    );
  });

  it('propagates verified_fixed via indexable investigation_status predicate across sibling alerts and locks RPC grants', () => {
    expect(sql).not.toContain('COALESCE(s.investigation_status');
    expect(sql).toContain("s.investigation_status IN ('new', 'investigating')");
    expect(sql).toContain("'propagated_from_event_id', p_event_id");
    expect(sql).toContain("'propagated_count', v_propagated");
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_slow_rpc_statement_watch');
    expect(sql).toContain("'ca-slow-rpc-statement-watch'");
    expect(sql).toContain("'27 * * * *'");
    const roster = readFileSync(resolve(process.cwd(), 'docs/attestation/cron-roster.tsv'), 'utf8');
    expect(roster).toContain('ca-slow-rpc-statement-watch\t27 * * * *');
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
