/**
 * THE SERVER'S FEATURE PRICES, READ INTO THE BUNDLED TABLE.
 *
 * Apart from VIPService on purpose: the shell loads VIPService with the first
 * paint, and only a screen that prints a price needs this read.
 */
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import { FEATURE_PRICING, type FeaturePrice, type VIPFeature } from './VIPService';

/**
 * Features the server has confirmed it will actually sell, once
 * `loadFeaturePricing()` has run. Empty means "not checked yet", which is NOT
 * the same as "nothing is for sale" — see `isPurchasable`.
 */
const serverPriced = new Set<string>();
let pricingLoadedAt = 0;
/** Matches the marketplace catalog TTL so one tab cannot hold a stale price. */
const PRICING_TTL_MS = 300_000;

/**
 * True unless the server has told us this feature has no price row.
 *
 * Fails OPEN before the first successful load, because refusing to show a
 * price everywhere just because a fetch has not returned yet is a worse lie
 * than showing the cached one. Fails CLOSED once we know the server's list.
 */
export function isPurchasable(feature: string): boolean {
  return serverPriced.size === 0 || serverPriced.has(feature);
}

type PricingRow = {
  feature: string;
  diamond_cost: number;
  diamond_cost_without_vip: number | null;
  monthly_free_without_vip: number | null;
  usage_type: string;
};

const isUsageType = (v: unknown): v is FeaturePrice['usageType'] =>
  v === 'per_use' || v === 'per_session' || v === 'permanent';

/**
 * Re-read `feature_pricing` and patch FEATURE_PRICING in place so every
 * consumer that already holds the object starts telling the truth.
 *
 * `feature_pricing` is world-readable (RLS policy `feature_pricing_public_select`,
 * roles anon + authenticated, USING true), so this needs no privileged route.
 *
 * Drift is REPORTED, not swallowed: a price that silently disagreed with the
 * charge is exactly the defect this function exists to end, and a self-healing
 * cache that heals in silence hides how long the storefront was lying.
 */
export async function loadFeaturePricing(force = false): Promise<Record<VIPFeature, FeaturePrice>> {
  if (!force && pricingLoadedAt && Date.now() - pricingLoadedAt < PRICING_TTL_MS) {
    return FEATURE_PRICING;
  }
  try {
    const { data, error } = await supabase
      .from('feature_pricing')
      .select(
        'feature, diamond_cost, diamond_cost_without_vip, monthly_free_without_vip, usage_type'
      );
    if (error) throw error;
    const rows = (data || []) as PricingRow[];
    // A successful request that returned nothing is not evidence that nothing
    // is for sale. Keep the cached table rather than blanking the storefront.
    if (rows.length === 0) return FEATURE_PRICING;

    serverPriced.clear();
    const drift: string[] = [];
    for (const row of rows) {
      const key = String(row.feature);
      serverPriced.add(key);
      const local = (FEATURE_PRICING as Record<string, FeaturePrice | undefined>)[key];
      if (!local) continue; // server sells more than this union knows (card backs)
      const cost = Number(row.diamond_cost);
      if (Number.isFinite(cost) && cost !== local.cost) {
        drift.push(`${key}: displayed ${local.cost}, server charges ${cost}`);
        local.cost = cost;
      }
      // NULL means one price for everyone, as fn_feature_price reads it.
      const without = Number(row.diamond_cost_without_vip ?? row.diamond_cost);
      if (Number.isFinite(without) && without !== local.costWithoutVip) {
        drift.push(
          `${key}: displayed ${local.costWithoutVip} without VIP, server charges ${without}`
        );
        local.costWithoutVip = without;
      }
      const free = Number(row.monthly_free_without_vip ?? 0);
      if (Number.isFinite(free) && free !== (local.monthlyFreeWithoutVip ?? 0)) {
        drift.push(
          `${key}: displayed ${local.monthlyFreeWithoutVip ?? 0} free without VIP, server gives ${free}`
        );
        local.monthlyFreeWithoutVip = free;
      }
      if (isUsageType(row.usage_type) && row.usage_type !== local.usageType) {
        drift.push(`${key}: displayed ${local.usageType}, server uses ${row.usage_type}`);
        local.usageType = row.usage_type;
      }
    }
    for (const key of Object.keys(FEATURE_PRICING)) {
      // A key that is never offered is not advertised, so its absence is right.
      if (!serverPriced.has(key) && FEATURE_PRICING[key as VIPFeature].sold !== false) {
        drift.push(
          `${key}: advertised at ${FEATURE_PRICING[key as VIPFeature].costWithoutVip}, not for sale`
        );
      }
    }
    pricingLoadedAt = Date.now();
    if (drift.length > 0) {
      reportError(
        new Error(`feature pricing drift: ${drift.join('; ')}`),
        'VIPService.loadFeaturePricing'
      );
    }
    return FEATURE_PRICING;
  } catch (err) {
    // The cached table stays in force. It is correct as of the last audit, so
    // it is the best available answer when the read fails.
    reportError(err, 'VIPService.loadFeaturePricing_failed');
    return FEATURE_PRICING;
  }
}

/** Test seam: forget what the server said so the next load re-reads it. */
export function __resetFeaturePricingCache(): void {
  serverPriced.clear();
  pricingLoadedAt = 0;
}
