/**
 * A VERSIONED APP RPC IS A DOOR, NOT AN UNRUN CHECK (2026-12-11)
 *
 * reward_integrity_snapshot_v1 (World Hub Rewards admin API reader) opened
 * drift incidents orphaned-checks:2026-12-10 and :2026-12-11 because its name
 * contains "integrity". The same false incident opened on 2026-11-25 for two
 * trivia_*_v1 RPCs. fn_ca_orphaned_checks now treats any name ending in
 * _v<digits> that does not start with fn_ as an app door, so the next World
 * Hub product cannot reopen it, while a Club Arena fn_ check stays watched.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const ROOT = files.find((f) => f.endsWith('_a_versioned_app_rpc_is_a_door_not_an_unrun_check.sql'));

function newestDefining(needle: RegExp): string {
  let found = '';
  for (const f of files) {
    const sql = readFileSync(join(DIR, f), 'utf8');
    if (needle.test(sql)) found = sql;
  }
  return found;
}

const DETECTOR = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_orphaned_checks\(\)/;
const VERSIONED_DOOR = "AND (p.proname LIKE 'fn\\_%' OR p.proname !~ '_v[0-9]+$')";

// The predicate the migration adds, evaluated the way Postgres evaluates it.
function isCandidateAfterDoorRule(name: string): boolean {
  return name.startsWith('fn_') || !/_v[0-9]+$/.test(name);
}

describe('a versioned app RPC is a door, not an unrun check', () => {
  it('ships as a migration', () => {
    expect(ROOT).toBeDefined();
  });

  it('the newest definition of the detector carries the versioned-door rule and keeps every older rule', () => {
    const sql = newestDefining(DETECTOR);
    expect(sql).toContain(VERSIONED_DOOR);
    expect(sql).toContain("p.proname ~ '(conservation|_check$|_audit$|_watch$|integrity)'");
    expect(sql).toContain("p.proname !~ '^(trivia_|pnm_)'");
    expect(sql).toContain('p_session_id');
    expect(sql).toContain('fn_ca_conservation_sweep');
    expect(sql).toContain('public.ca_check_sweep_exemptions');
  });

  it('a World Hub versioned RPC is not a candidate, a Club Arena fn_ check always is', () => {
    expect(isCandidateAfterDoorRule('reward_integrity_snapshot_v1')).toBe(false);
    expect(isCandidateAfterDoorRule('trivia_integrity_review_queue_v1')).toBe(false);
    expect(isCandidateAfterDoorRule('some_future_product_audit_v12')).toBe(false);
    expect(isCandidateAfterDoorRule('fn_ca_ledger_conservation_v2')).toBe(true);
    expect(isCandidateAfterDoorRule('fn_rake_spec_self_check')).toBe(true);
    expect(isCandidateAfterDoorRule('ca_stats_witness_audit')).toBe(true);
  });

  it('names the reward RPC in the exemption register with its reason', () => {
    const sql = readFileSync(join(DIR, ROOT as string), 'utf8');
    expect(sql).toMatch(/INSERT INTO public\.ca_check_sweep_exemptions[\s\S]*'reward_integrity_snapshot_v1'/);
    expect(sql).toContain('ON CONFLICT (proname) DO NOTHING');
  });

  it('stays service_role only', () => {
    const sql = readFileSync(join(DIR, ROOT as string), 'utf8');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks() FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks() TO service_role;');
  });
});
