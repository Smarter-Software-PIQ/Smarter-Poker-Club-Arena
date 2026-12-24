import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: MONEY TRIPWIRE USES DATA-DRIVEN EXCLUDED-CATEGORY REGISTRY, PERSISTS
 * TOP-5 CATEGORIES, AND MONITORS HORSE_FUNDING_VELOCITY AS ALERT-ONLY (2026-12-24).
 *
 * Hardens `public.fn_ca_money_tripwire(timestamptz, boolean)` after the
 * 2026-12-23 horse_funding freeze incident:
 *   1. Exempts `platform_outflow` categories from the FREEZE through the
 *      data-driven registry table
 *      `smarter_private.ca_money_tripwire_excluded_categories` (seeded with
 *      `horse_funding`, service_role-only SELECT), on the club_treasury to
 *      player_wallet route alone. They still count for the ALERT
 *      (20261223231017).
 *   2. Persists `top_categories` (top 5 `{category, total}` ordered DESC) along
 *      with `top_category` / `top_category_total` inside `platform_outflow`
 *      evidence JSONB and keeps `top category %s: %s chips` in both alert
 *      summary and freeze reason.
 *   3. Adds the alert-only `horse_funding_velocity` signal
 *      (`MoneyTripwireHorseFundingVelocity`, default 5,000,000 chips / 60m)
 *      which NEVER calls `fn_ca_emergency_money_freeze_open`.
 *   4. Preserves transient SQLSTATE propagation (`40P01`, `40001`, `55P03`,
 *      `57014`), service-only privileges, `@replaces-md5`, `@live-proof`, and
 *      the unwinding `@probe-for` block.
 */

const MIG =
  'supabase/migrations/20261224035139_money_tripwire_category_registry_horse_velocity_and_top5.sql';
const sql = readFileSync(MIG, 'utf8');
const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire(');
const fnEnd = sql.indexOf('$function$;', fnStart);
const body = sql.slice(fnStart, fnEnd);
const code = (s: string) => s.replace(/--[^\n]*/g, '');

describe('money tripwire category registry, top_categories, and alert-only horse_funding_velocity', () => {
  it('declares live-proof, exact replaces-md5, unwinding probe-for, and service-only privileges', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '10s';/);
    expect(sql).toMatch(/^-- @live-proof: .+horse_funding_velocity.+top_categories.+/m);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_money_tripwire\(timestamptz, boolean\)=889d68e7a2f636e1a50711c7ef6f4dee$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_money_tripwire$/m);
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
    expect(sql).toContain(
      'REVOKE ALL ON TABLE smarter_private.ca_money_tripwire_excluded_categories FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT SELECT ON TABLE smarter_private.ca_money_tripwire_excluded_categories TO service_role;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) TO service_role;'
    );
  });

  it('creates and seeds smarter_private.ca_money_tripwire_excluded_categories and the velocity setting', () => {
    expect(sql).toContain(
      'CREATE TABLE IF NOT EXISTS smarter_private.ca_money_tripwire_excluded_categories'
    );
    expect(sql).toContain("'horse_funding'");
    expect(sql).toContain('ON CONFLICT (category) DO NOTHING');
    expect(sql).toContain("'horse_funding_velocity_warn_chips'");
    expect(sql).toContain('5000000');
    expect(sql).toContain('ON CONFLICT (key) DO NOTHING');
    expect(sql).toContain(
      "CHECK (signal IN ('account_credit', 'fan_in', 'platform_outflow', 'replay', 'horse_funding_velocity'))"
    );
  });

  it('reads the registry on the club bank route in the platform_outflow sum, top_categories, and by_route', () => {
    const cleanBody = code(body);
    const registryChecks =
      cleanBody.match(
        /l\.from_type = 'club_treasury' AND l\.to_type = 'player_wallet'\s+AND EXISTS \(SELECT 1 FROM smarter_private\.ca_money_tripwire_excluded_categories ex\s+WHERE ex\.category = coalesce\(l\.category, ''\)\)/g
      ) ?? [];
    expect(registryChecks.length).toBe(3);
    expect(cleanBody).toContain('IF v_all_sum > v_warn THEN');
  });

  it('persists top_categories (LIMIT 5), top_category, top_category_total, and keeps top category text in summary and reason', () => {
    const cleanBody = code(body);
    expect(cleanBody).toContain("'top_categories', v_top_categories");
    expect(cleanBody).toContain(
      "'top_category', coalesce(v_top_categories -> 0 ->> 'category', 'unknown')"
    );
    expect(cleanBody).toContain(
      "'top_category_total', coalesce((v_top_categories -> 0 ->> 'total')::numeric, 0)"
    );
    expect(cleanBody).toMatch(/ORDER BY sum\(l\.amount\) DESC\s+LIMIT 5/);
    expect(cleanBody).toContain('(top category %s: %s chips).');
    expect(cleanBody).toContain('(top category %s: %s chips, signal platform_outflow');
  });

  it('monitors horse_funding_velocity as alert-only and never opens the emergency freeze', () => {
    const cleanBody = code(body);
    expect(cleanBody).toContain("'signal', 'horse_funding_velocity'");
    expect(cleanBody).toContain("'tier', 'alert'");
    expect(cleanBody).toContain(
      "WHEN 'horse_funding_velocity' THEN 'MoneyTripwireHorseFundingVelocity'"
    );
    expect(cleanBody).toContain("l.from_type IN ('club_treasury', 'union_wallet')");
    expect(cleanBody).toContain("l.to_type = 'player_wallet'");
    expect(cleanBody).toContain("l.category = 'horse_funding'");
    expect(cleanBody).toContain(
      "coalesce((s ->> 'horse_funding_velocity_warn_chips')::numeric, 5000000)"
    );

    const freezeCalls = cleanBody.match(/fn_ca_emergency_money_freeze_open\(/g) ?? [];
    expect(freezeCalls.length).toBe(1);
    const freezeAt = cleanBody.indexOf('fn_ca_emergency_money_freeze_open(');
    const gateAt = cleanBody.lastIndexOf(
      "IF h ->> 'signal' = 'platform_outflow' AND h ->> 'tier' = 'freeze'",
      freezeAt
    );
    expect(gateAt).toBeGreaterThan(0);
    expect(cleanBody.slice(gateAt, freezeAt)).not.toContain('horse_funding_velocity');
  });

  it('propagates transient concurrency SQLSTATEs in EXCEPTION WHEN OTHERS and never references is_horse', () => {
    const cleanBody = code(body);
    expect(cleanBody).toContain("IF SQLSTATE IN ('40P01', '40001', '55P03', '57014') THEN");
    expect(cleanBody.toLowerCase()).not.toContain('is_horse');
  });
});
