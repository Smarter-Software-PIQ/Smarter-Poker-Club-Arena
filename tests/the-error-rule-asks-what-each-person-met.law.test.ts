/**
 * THE ERROR RULE ASKS WHAT EACH PERSON MET (2026-12-24).
 *
 * The morning summary of 2026-12-23 reported 2,886 client errors against an
 * average of 1,377. Twice as many people had come and each met fewer errors. A
 * total cannot tell a busy day from a broken one, so the rule compares errors a
 * person and names a fault that newly reaches many people.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const reportError = vi.fn();
let rows: Record<string, unknown>[] = [];
vi.mock('../src/lib/supabase', () => ({
  supabase: { from: () => ({ select: async () => ({ data: rows, error: null }) }) },
}));
vi.mock('../src/utils/errorReporter', () => ({
  reportError: (...a: unknown[]) => reportError(...a),
}));

const MIG = resolve(__dirname, '../supabase/migrations');
const sql = readFileSync(
  resolve(MIG, '20261224221525_the_error_rule_asks_what_each_person_met.sql'),
  'utf8'
);
const rule = sql.slice(sql.indexOf('$new$'), sql.lastIndexOf('$new$'));

describe('the error rule', () => {
  it('divides by people on both sides and never compares two totals', () => {
    expect(rule).toMatch(/r\.errors::numeric \/ r\.people > .*\* r\.week_errors \/ r\.week_people/);
    expect(rule).toMatch(
      /f\.errors::numeric \/ t\.people >= .*\* f\.week_errors \/ t\.week_people/
    );
    expect(rule).not.toMatch(/client_error_spike_ratio|avg7\b(?!')/);
  });
  it('counts a person once a day, and never an automated browser', () => {
    expect(rule).toMatch(/count\(DISTINCT \(d, who\)\) FILTER \(WHERE NOT today\) AS week_people/);
    expect(rule).toMatch(/automated IS NOT TRUE/);
  });
  it('names a fault by where it happened, and only one that reached many people', () => {
    expect(rule).toMatch(
      /COALESCE\(NULLIF\(source, ''\), NULLIF\(code, ''\), error_name, 'unknown'\) AS fault/
    );
    expect(rule).toMatch(/client_error_fault_people', 10\) AND f\.people >= t\.people \* 0\.15/);
  });
  it('no later migration brings the total back', () => {
    for (const name of readdirSync(MIG).filter(
      (n) => n > '20261224221525_z' && n.endsWith('.sql')
    )) {
      expect(readFileSync(resolve(MIG, name), 'utf8'), name).not.toMatch(
        /client_error_spike_ratio/
      );
    }
  });
});

describe('a price the app never offers is not drift', () => {
  afterEach(() => {
    vi.resetModules();
    reportError.mockClear();
  });
  const load = async (skip: string[] = []) => {
    const { FEATURE_PRICING } = await import('../src/services/VIPService');
    rows = Object.entries(FEATURE_PRICING)
      .filter(([k, p]) => p.sold !== false && !skip.includes(k))
      .map(([feature, p]) => ({
        feature,
        diamond_cost: p.cost,
        diamond_cost_without_vip: p.costWithoutVip,
        monthly_free_without_vip: p.monthlyFreeWithoutVip ?? 0,
        usage_type: p.usageType,
      }));
    const loader = await import('../src/services/featurePricingLoader');
    loader.__resetFeaturePricingCache();
    await loader.loadFeaturePricing();
  };
  it('the table and the theme and club keys agree, so nothing is reported', async () => {
    await load();
    expect(reportError).not.toHaveBeenCalled();
  });
  it('an item that is offered and cannot be bought is still reported', async () => {
    await load(['emoji_pack']);
    expect(String(reportError.mock.calls[0]?.[0])).toMatch(
      /emoji_pack: advertised at 200, not for sale/
    );
  });
});
