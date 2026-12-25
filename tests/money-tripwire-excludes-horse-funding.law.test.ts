import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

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

// The exclusion above also ended the alert: any amount labelled horse_funding
// went unreported. 20261223231017 keeps it out of the freeze only. Behaviour is
// proven on PostgreSQL by tests/sql/money-tripwire-2026-12-11/run.sh.
describe('horse funding still raises an alert', () => {
  const defines = /create\s+or\s+replace\s+function\s+public\.fn_ca_money_tripwire\s*\(/i;
  const file = migrationNames()
    .filter((n) => defines.test(migrationText(n)))
    .at(-1)!;
  const live = migrationText(file)
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ');

  it('counts it for the alert tier and leaves it out of the freeze tier', () => {
    expect(live).toContain('IF v_all_sum > v_warn THEN');
    expect(live).toContain("'tier', CASE WHEN v_out_sum > v_stop THEN 'freeze' ELSE 'alert' END");
    expect(live).not.toContain("AND coalesce(l.category, '') <> 'horse_funding'");
  });

  it('exempts only the club bank to player wallet route from the freeze', () => {
    expect(live).toContain(
      "l.from_type = 'club_treasury' AND l.to_type = 'player_wallet' AND EXISTS (SELECT 1 FROM smarter_private.ca_money_tripwire_excluded_categories ex WHERE ex.category = coalesce(l.category, '')) AND EXISTS (SELECT 1 FROM public.profiles hp WHERE hp.id = l.to_entity_id AND hp.is_horse) AS fund"
    );
    // 2026-12-25: every reading of the routine asks who was paid. A label is not proof.
    expect(live.match(/AS fund\) x/g)).toHaveLength(3);
    expect(live.match(/hp\.is_horse\) AS fund\) x/g)).toHaveLength(3);
  });

  it('runs the PostgreSQL proof in CI', () => {
    const ci = readFileSync('.github/workflows/the-money-tripwire-is-proven.yml', 'utf8');
    expect(ci).toContain('run: bash tests/sql/money-tripwire-2026-12-11/run.sh');
  });
});
