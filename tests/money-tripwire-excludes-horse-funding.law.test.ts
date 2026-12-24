import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 2026-12-23: routine horse treasury top-ups (`chip_ledger.category =
// 'horse_funding'`, 2,355,159.70 chips in 60m) tripped the 2,000,000
// `platform_outflow` freeze threshold and froze the platform for 43 minutes.
// This law pins that `platform_outflow` excludes `horse_funding` and reports
// the top contributing category directly in its alert summary and freeze reason.

const MIG =
  'supabase/migrations/20261223203638_money_tripwire_excludes_horse_funding_from_platform_outflow.sql';
const sql = readFileSync(MIG, 'utf8');

describe('money tripwire excludes routine horse_funding from platform_outflow', () => {
  it('declares live-proof, replaces-md5, probe-for, and service-only privileges', () => {
    expect(sql).toMatch(/^-- @live-proof: .+horse_funding.+/m);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_money_tripwire\(timestamptz, boolean\)=9e3060a9fb9653e6b4596789cff313b8$/m
    );
    expect(sql).toMatch(/^-- @probe-for: public\.fn_ca_money_tripwire$/m);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_money_tripwire(timestamptz, boolean) TO service_role;'
    );
  });

  it('excludes horse_funding in both platform_outflow sum and by_route breakdown', () => {
    const matches = sql.match(/AND coalesce\(l\.category, ''\) <> 'horse_funding'/g) ?? [];
    expect(matches.length).toBe(2);
  });

  it('names the top contributing category in both the alert summary and freeze reason', () => {
    expect(sql).toContain('(top category %s: %s chips).');
    expect(sql).toContain('(top category %s: %s chips, signal platform_outflow');
  });
});
