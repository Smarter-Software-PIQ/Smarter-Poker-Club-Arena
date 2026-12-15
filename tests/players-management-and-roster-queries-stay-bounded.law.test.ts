/**
 * PLAYERS MANAGEMENT AND ROSTER QUERIES STAY BOUNDED (2026-12-14).
 *
 * After Supabase downsized from 4XL (64 GB RAM) to 2XL (32 GB RAM / 8 GB
 * shared_buffers), KINGS CLUB Player Management began hitting the 8-second
 * PostgREST statement_timeout ("Could Not Load The Roster"). Live EXPLAIN
 * ANALYZE proved five root causes:
 *
 *   1. ca_club_member_fee_totals' `share` CTE scanned all lifetime rows in
 *      4.4 GB / 21M-row public.rake_attributions via non-covering
 *      idx_rake_attributions_player_id (10,699 random disk reads -> 49.8s cold /
 *      17.2s warm). Whole UTC days already live in ca_club_rake_daily_user; only
 *      partial boundary days ever need rake_attributions.
 *   2. ca_club_members_win_loss invoked ca_club_roster_access,
 *      ca_club_member_jackpot_money, and ca_club_member_tournament_money per
 *      user (up to 300+ queries per 100-player batch -> 1.35s-5.5s).
 *   3. fn_can_read_club_member_data called fn_club_cashier_scope twice per row,
 *      and fn_club_is_in_downline invoked nested SECURITY DEFINER
 *      fn_cashier_member_is_active on every recursive hop.
 *   4. Missing covering indexes on ca_club_rake_daily_user,
 *      ca_club_member_tournament_fee_daily, and member_record_daily_facts forced
 *      thousands of random heap reads (2.64s + 1.56s) on every roster load.
 *   5. Missing partial index on tables (club_id) WHERE tournament_id IS NULL
 *      AND settings->>'night_parked' = 'true' caused StableHandExecutor.unparkTables
 *      to scan 7,416+ closed tables per club 3,656+ times (1.55M ms total DB time).
 *
 * This law pins the latest definition of each reader and the presence of all
 * four covering/partial indexes across the migration corpus so none of these
 * regressions can be reintroduced.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';

type Migration = { file: string; sql: string };

function migrations(): Migration[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));
}

function latestFunctionBody(files: Migration[], signature: string): string {
  const escaped = signature.replace('.', '\\.');
  const createRe = new RegExp(`create\\s+or\\s+replace\\s+function\\s+${escaped}\\s*\\(`, 'i');
  const hits = files.filter((m) => createRe.test(m.sql));
  expect(hits.length, `${signature} must be defined in migrations`).toBeGreaterThan(0);
  const latest = hits[hits.length - 1].sql;
  const start = latest.search(createRe);
  const rest = latest.slice(start);
  const end = rest.indexOf('$function$;');
  expect(
    end,
    `${signature} in ${hits[hits.length - 1].file} must end with $function$;`
  ).toBeGreaterThan(0);
  return rest.slice(0, end);
}

function indexStillPresent(files: Migration[], indexName: string): boolean {
  let present = false;
  const createRe = new RegExp(
    `create\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${indexName}\\b`,
    'i'
  );
  const dropRe = new RegExp(
    `drop\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+exists\\s+)?(?:public\\.)?${indexName}\\b`,
    'i'
  );
  for (const { sql } of files) {
    if (createRe.test(sql)) present = true;
    if (dropRe.test(sql)) present = false;
  }
  return present;
}

describe('players management and roster queries stay bounded', () => {
  const all = migrations();

  it('keeps ca_club_member_fee_totals reading whole share days from ca_club_rake_daily_user and materializing share CTEs', () => {
    const body = latestFunctionBody(all, 'public.ca_club_member_fee_totals');
    expect(body).toContain('share AS MATERIALIZED');
    expect(body).toContain('tournament_share AS MATERIALIZED');
    expect(body).toContain('JOIN public.ca_club_rake_daily_user d');
    // Partial boundary days still read rake_attributions with an upper bound, never unbounded lifetime scans.
    expect(body).toContain('JOIN public.rake_attributions ra');
    expect(body).toContain("date_trunc('day', r.effective_from AT TIME ZONE 'UTC')");
  });

  it('keeps ca_club_members_win_loss set-based without per-user N+1 function calls', () => {
    const body = latestFunctionBody(all, 'public.ca_club_members_win_loss');
    expect(body).not.toMatch(/\bca_club_roster_access\s*\(/i);
    expect(body).not.toMatch(/\bca_club_member_jackpot_money\s*\(/i);
    expect(body).not.toMatch(/\bca_club_member_tournament_money\s*\(/i);
    expect(body).toContain('r.user_id = ANY(v_allowed_ids)');
    expect(body).toContain('l.to_entity_id = ANY(v_allowed_ids)');
    expect(body).toContain('l.from_entity_id = ANY(v_allowed_ids)');
  });

  it('keeps fn_can_read_club_member_data single-scope and fn_club_is_in_downline free of nested SECURITY DEFINER hop calls', () => {
    const canRead = latestFunctionBody(all, 'public.fn_can_read_club_member_data');
    expect(canRead).toContain('CASE public.fn_club_cashier_scope(p_club_id)');
    const scopeCalls = canRead.match(/fn_club_cashier_scope\s*\(/gi) ?? [];
    expect(scopeCalls.length).toBe(1);

    const downline = latestFunctionBody(all, 'public.fn_club_is_in_downline');
    expect(downline).not.toMatch(/\bfn_cashier_member_is_active\s*\(/i);
  });

  it('retains all four covering and partial indexes for Players Management and night-parked table reads', () => {
    for (const idx of [
      'idx_ca_club_rake_daily_user_cover',
      'idx_ca_club_member_tournament_fee_daily_cover',
      'idx_member_record_daily_facts_club_user_cover',
      'idx_tables_club_cash_night_parked',
    ]) {
      expect(indexStillPresent(all, idx), `index ${idx} must remain present`).toBe(true);
    }
  });
});
