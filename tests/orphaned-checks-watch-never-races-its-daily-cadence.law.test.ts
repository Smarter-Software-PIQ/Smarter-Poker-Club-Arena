/**
 * LAW - ORPHANED CHECKS WATCH NEVER RACES ITS DAILY CADENCE (2026-12-11)
 *
 * On 2026-12-11 at 06:18:00.203Z (23ms past 24h), ca-incident-escalation-tick
 * retired open incident 778d0d84 (fn_ca_orphaned_checks_watch) as
 * aged_out_unverified at the exact second ca-orphaned-checks-daily (18 6 * * *)
 * ran and filed duplicate incident e1bedf07 under 'orphaned-checks:2026-12-11'.
 *
 * This law pins the three permanent fixes in
 * 20261211175214_orphaned_checks_watch_never_races_its_daily_cadence.sql and
 * every later migration that redefines fn_ca_orphaned_checks_watch():
 *   1. ca_detector_registry.auto_resolve_hours >= 72 (3x daily 24h cadence).
 *   2. fn_ca_orphaned_checks_watch() uses stable dedupe_key 'orphaned-checks'
 *      (never rotating by CURRENT_DATE).
 *   3. Closing its financial_alerts mirror records a non-empty resolution,
 *      keeps service_role-only EXECUTE, and moves no chips.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261211175214_orphaned_checks_watch_never_races_its_daily_cadence.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const root = readFileSync(join(DIR, ROOT), 'utf8');

function newestDefining(needle: RegExp): { file: string; sql: string } {
  const from = files.indexOf(ROOT);
  expect(from, `${ROOT} exists in supabase/migrations`).toBeGreaterThanOrEqual(0);
  let found = { file: ROOT, sql: root };
  for (const f of files.slice(from)) {
    const sql = readFileSync(join(DIR, f), 'utf8');
    if (needle.test(sql)) found = { file: f, sql };
  }
  return found;
}

describe('orphaned checks watch never races its daily cadence (2026-12-11)', () => {
  it('sets auto_resolve_hours to at least 72h (3x daily cadence) for fn_ca_orphaned_checks_watch', () => {
    const later = newestDefining(
      /UPDATE\s+public\.ca_detector_registry[\s\S]*?fn_ca_orphaned_checks_watch/
    );
    const match = later.sql.match(/auto_resolve_hours\s*=\s*(\d+)/);
    expect(match, `${later.file} sets numeric auto_resolve_hours`).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(72);
  });

  it('uses a stable dedupe_key without CURRENT_DATE rotation and records mirror resolution', () => {
    const later = newestDefining(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_orphaned_checks_watch\(\)/
    );
    const fnStart = later.sql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_ca_orphaned_checks_watch()'
    );
    const fnEnd = later.sql.indexOf('$function$;', fnStart);
    const body = later.sql.slice(fnStart, fnEnd);

    expect(body).toContain("'orphaned-checks',");
    expect(body).not.toContain('CURRENT_DATE');
    expect(body).toContain("WHERE source = 'fn_ca_orphaned_checks_watch' AND resolved_at IS NULL");
    expect(body).toContain(
      "WHERE source = 'drift_incident:fn_ca_orphaned_checks_watch' AND NOT resolved"
    );
    expect(body).toContain('resolution = COALESCE(resolution,');
  });

  it('preserves preimage check, service_role-only grant, live-proof, and moves no chips', () => {
    expect(root).toContain("IS DISTINCT FROM 'c9fa6dc23311081f1ef7128e3bba0071'");
    expect(root).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks_watch() FROM PUBLIC, anon, authenticated;'
    );
    expect(root).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks_watch() TO service_role;'
    );
    expect(root).toMatch(/^-- @live-proof: .*auto_resolve_hours = 72/m);
    expect(root).not.toMatch(/INSERT INTO public\.chip_ledger/i);
    expect(root).not.toMatch(
      /UPDATE public\.(club_members|union_wallets|wallets|tournament_escrow)\b/i
    );
  });
});
