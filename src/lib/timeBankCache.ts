import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';
import type { masterBus } from '../core/MasterBus';

export const DEFAULT_TIME_BANK_ALLOWANCE_CACHE_TTL_MS = 30_000;
export const DEFAULT_TIME_BANK_ALLOWANCE_CACHE_MAX = 32;
export const DEFAULT_TIME_BANK_DIAMOND_COST_CACHE_TTL_MS = 300_000;

export interface TimeBankAllowanceValue {
  unlimited: boolean;
  secs: number | null;
}

interface CachedTimeBankAllowance extends TimeBankAllowanceValue {
  fetchedAt: number;
}

interface CachedTimeBankDiamondCost {
  /** The member price, and the price without VIP: one feature_pricing row. */
  cost: number;
  costWithoutVip: number;
  fetchedAt: number;
}

export interface TimeBankCacheOptions {
  allowanceTtlMs?: number;
  allowanceMax?: number;
  diamondCostTtlMs?: number;
}

export interface TimeBankCache {
  invalidateAllowance: (userId: string | null | undefined) => void;
  clearAll: () => void;
  readAllowance: (requestedUserId: string) => Promise<TimeBankAllowanceValue | null>;
  /** One time bank's price for this viewer. */
  readDiamondCost: (isVip: boolean) => Promise<number | null>;
  resetForTests: () => void;
}

export function createTimeBankCache(options: TimeBankCacheOptions = {}): TimeBankCache {
  const allowanceTtlMs = options.allowanceTtlMs ?? DEFAULT_TIME_BANK_ALLOWANCE_CACHE_TTL_MS;
  const allowanceMax = options.allowanceMax ?? DEFAULT_TIME_BANK_ALLOWANCE_CACHE_MAX;
  const diamondCostTtlMs = options.diamondCostTtlMs ?? DEFAULT_TIME_BANK_DIAMOND_COST_CACHE_TTL_MS;

  const timeBankAllowanceCache = new Map<string, CachedTimeBankAllowance>();
  const timeBankAllowanceInFlight = new Map<string, Promise<TimeBankAllowanceValue | null>>();
  let cachedTimeBankDiamondCost: CachedTimeBankDiamondCost | null = null;
  let inFlightTimeBankDiamondCost: Promise<CachedTimeBankDiamondCost | null> | null = null;

  function invalidateAllowance(userId: string | null | undefined): void {
    if (!userId) return;
    timeBankAllowanceCache.delete(userId);
    timeBankAllowanceInFlight.delete(userId);
  }

  function clearAll(): void {
    timeBankAllowanceCache.clear();
    timeBankAllowanceInFlight.clear();
  }

  async function readAllowance(requestedUserId: string): Promise<TimeBankAllowanceValue | null> {
    const cached = timeBankAllowanceCache.get(requestedUserId);
    if (cached && Date.now() - cached.fetchedAt < allowanceTtlMs) {
      return { unlimited: cached.unlimited, secs: cached.secs };
    }
    const existing = timeBankAllowanceInFlight.get(requestedUserId);
    if (existing) return existing;

    let request: Promise<TimeBankAllowanceValue | null> | null = null;
    request = (async () => {
      try {
        let response = await supabase.rpc('fn_time_bank_allowance_v2', {
          p_user_ids: [requestedUserId],
        });
        if (response.error) {
          const code = String((response.error as { code?: string }).code ?? '');
          const message = String(response.error.message ?? '');
          const v2Unavailable =
            code === 'PGRST202' ||
            code === '42883' ||
            /fn_time_bank_allowance_v2[\s\S]*(not found|does not exist|schema cache)/i.test(
              message
            ) ||
            /(not found|does not exist|schema cache)[\s\S]*fn_time_bank_allowance_v2/i.test(
              message
            );
          if (!v2Unavailable) return null;
          response = await supabase.rpc('fn_time_bank_allowance', {
            p_user_ids: [requestedUserId],
          });
        }
        if (response.error || !response.data) return null;
        const row = Array.isArray(response.data) ? response.data[0] : response.data;
        const allowance = row as {
          is_lifetime?: boolean;
          unlimited_activations?: boolean;
          extra_seconds?: number;
        };
        const unlimited =
          allowance?.is_lifetime === true && allowance?.unlimited_activations === true;
        const rawSecs = Number(allowance?.extra_seconds);
        const secs = Number.isFinite(rawSecs) ? rawSecs : null;
        if (timeBankAllowanceInFlight.get(requestedUserId) === request) {
          timeBankAllowanceCache.delete(requestedUserId);
          if (timeBankAllowanceCache.size >= allowanceMax) {
            const oldest = timeBankAllowanceCache.keys().next().value;
            if (oldest !== undefined) timeBankAllowanceCache.delete(oldest);
          }
          timeBankAllowanceCache.set(requestedUserId, {
            unlimited,
            secs,
            fetchedAt: Date.now(),
          });
        }
        return { unlimited, secs };
      } catch {
        return null;
      } finally {
        if (timeBankAllowanceInFlight.get(requestedUserId) === request) {
          timeBankAllowanceInFlight.delete(requestedUserId);
        }
      }
    })();

    timeBankAllowanceInFlight.set(requestedUserId, request);
    return request;
  }

  async function readDiamondCost(isVip: boolean): Promise<number | null> {
    const price = await readPrice();
    if (!price) return null;
    return isVip ? price.cost : price.costWithoutVip;
  }

  async function readPrice(): Promise<CachedTimeBankDiamondCost | null> {
    if (
      cachedTimeBankDiamondCost !== null &&
      Date.now() - cachedTimeBankDiamondCost.fetchedAt < diamondCostTtlMs
    ) {
      return cachedTimeBankDiamondCost;
    }
    if (inFlightTimeBankDiamondCost) return inFlightTimeBankDiamondCost;
    let request: Promise<CachedTimeBankDiamondCost | null> | null = null;
    request = (async () => {
      try {
        const { data, error } = await supabase
          .from('feature_pricing')
          .select('diamond_cost, diamond_cost_without_vip')
          .eq('feature', 'time_bank_seconds')
          .maybeSingle();
        if (error) {
          reportError(error, 'TablePage.timeBankPricing');
          return null;
        }
        const row = data as {
          diamond_cost?: number;
          diamond_cost_without_vip?: number | null;
        } | null;
        const cost = Number(row?.diamond_cost);
        // NULL means one price for everyone, as fn_feature_price reads it.
        const costWithoutVip = Number(row?.diamond_cost_without_vip ?? row?.diamond_cost);
        if (cost >= 0 && costWithoutVip >= 0) {
          cachedTimeBankDiamondCost = { cost, costWithoutVip, fetchedAt: Date.now() };
          return cachedTimeBankDiamondCost;
        }
        return null;
      } catch {
        return null;
      } finally {
        if (inFlightTimeBankDiamondCost === request) {
          inFlightTimeBankDiamondCost = null;
        }
      }
    })();
    inFlightTimeBankDiamondCost = request;
    return request;
  }

  function resetForTests(): void {
    timeBankAllowanceCache.clear();
    timeBankAllowanceInFlight.clear();
    cachedTimeBankDiamondCost = null;
    inFlightTimeBankDiamondCost = null;
  }

  return {
    invalidateAllowance,
    clearAll,
    readAllowance,
    readDiamondCost,
    resetForTests,
  };
}

/**
 * Registers module-level MasterBus invalidators for a TimeBankCache so VIP
 * upgrades, off-table time-bank purchases, and account switches/logouts
 * invalidate cached allowances even when no TablePage is currently mounted.
 */
export function wireTimeBankCacheBusInvalidators(
  cache: Pick<TimeBankCache, 'invalidateAllowance' | 'clearAll'>,
  bus: Pick<typeof masterBus, 'subscribe'> | null | undefined
): () => void {
  if (!bus || typeof bus.subscribe !== 'function') return () => {};
  const stopEntitlements = bus.subscribe('ENTITLEMENTS_CHANGED', (event) => {
    const payload = event?.payload;
    if (!payload) return;
    if (payload.category === 'time_bank' || payload.category === 'vip') {
      cache.invalidateAllowance(payload.userId);
    }
  });
  const stopAuth = bus.subscribe('AUTH_STATE_CHANGED', () => {
    cache.clearAll();
  });
  return () => {
    stopEntitlements();
    stopAuth();
  };
}
