/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  useVIP — VIP Status Hook for Club Arena
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Provides VIP status checking at entry and feature gating throughout the app.
 */

import {
  useState,
  useEffect,
  useCallback,
  createContext,
  useContext,
  ReactNode,
  useRef,
} from 'react';
import {
  vipService,
  VIPStatus,
  VIPFeature,
  FeatureAccess,
  FEATURE_PRICING,
} from '../services/VIPService';
import {
  heldVipEntitlement,
  readVipEntitlement,
  vipEntitlementNow,
  type VipEntitlement,
} from '../services/vipEntitlement';
import { useAuthUser } from './useAuthUser';
import { reportError } from '../utils/errorReporter';
import { masterBus } from '../core/MasterBus';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

interface VIPContextValue {
  isVIP: boolean;
  status: VIPStatus | null;
  isLoading: boolean;
  checkFeature: (feature: VIPFeature) => Promise<FeatureAccess>;
  useFeature: (feature: VIPFeature) => Promise<{ success: boolean; charged: number }>;
  refreshStatus: () => Promise<void>;
  getFeatureCost: (feature: VIPFeature) => number;
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONTEXT
// ═══════════════════════════════════════════════════════════════════════════════

const VIPContext = createContext<VIPContextValue | null>(null);

// ═══════════════════════════════════════════════════════════════════════════════
// PROVIDER
// ═══════════════════════════════════════════════════════════════════════════════

export function VIPProvider({ children }: { children: ReactNode }) {
  const { user } = useAuthUser();
  const [status, setStatus] = useState<VIPStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Check VIP status on mount and when user changes
  useEffect(() => {
    if (user?.id) {
      checkVIPStatus();
    } else {
      setStatus(null);
      setIsLoading(false);
    }
  }, [user?.id]);

  const checkVIPStatus = useCallback(async () => {
    if (!user?.id) return;

    setIsLoading(true);
    try {
      const vipStatus = await vipService.checkVIPStatus(user.id);
      setStatus(vipStatus);
    } catch (error) {
      /**
       * 2026-08-28: this used to write "not VIP, zero allowance" on ANY
       * failure, so one unreadable query took a paying member's features away
       * mid-session. The service now throws instead of inventing that answer,
       * and the right response to "we could not find out" is to KEEP WHAT WE
       * ALREADY KNEW — a stale true is far better than a fabricated false,
       * and the next call re-checks. Only the very first check on a fresh
       * mount has nothing to keep, and its initial state is already
       * non-VIP-with-zero-limits, so nothing is granted by accident either.
       */
      reportError(error, 'useVIP.Failed_to_check_VIP_status');
    }
    setIsLoading(false);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return undefined;
    return masterBus.subscribe('ENTITLEMENTS_CHANGED', (event) => {
      if (event.payload.userId !== user.id || event.payload.category !== 'vip') return;
      void checkVIPStatus();
    });
  }, [checkVIPStatus, user?.id]);

  const checkFeature = useCallback(
    async (feature: VIPFeature): Promise<FeatureAccess> => {
      if (!user?.id) {
        return {
          hasAccess: false,
          isVIP: false,
          needsPurchase: true,
          diamondCost: FEATURE_PRICING[feature].cost,
        };
      }
      return vipService.checkFeatureAccess(user.id, feature);
    },
    [user?.id]
  );

  const useFeature = useCallback(
    async (feature: VIPFeature): Promise<{ success: boolean; charged: number }> => {
      if (!user?.id) {
        return { success: false, charged: 0 };
      }
      const result = await vipService.useFeature(user.id, feature);
      // Refresh status after using feature
      if (result.success) {
        await checkVIPStatus();
      }
      return result;
    },
    [user?.id, checkVIPStatus]
  );

  const getFeatureCost = useCallback((feature: VIPFeature): number => {
    return FEATURE_PRICING[feature].cost;
  }, []);

  const value: VIPContextValue = {
    isVIP: status?.isVIP ?? false,
    status,
    isLoading,
    checkFeature,
    useFeature,
    refreshStatus: checkVIPStatus,
    getFeatureCost,
  };

  return <VIPContext.Provider value={value}>{children}</VIPContext.Provider>;
}

// ═══════════════════════════════════════════════════════════════════════════════
// HOOK
// ═══════════════════════════════════════════════════════════════════════════════

export function useVIP(): VIPContextValue {
  const context = useContext(VIPContext);
  if (!context) {
    throw new Error('useVIP must be used within a VIPProvider');
  }
  return context;
}

// ═══════════════════════════════════════════════════════════════════════════════
// SIMPLE HOOK (No provider required - for standalone use)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * The signed-in player's entitlement (services/vipEntitlement).
 *
 *   isVIP      the VIP table features are open: VIP, Lifetime, the free first
 *              week or a pass. An expired VIP is not a VIP.
 *   isMember   a paid or Lifetime membership, for what only members have.
 *   known      the server has answered for this player. While false, nothing
 *              is granted and no "Get VIP" is shown.
 *   isLoading  the first answer is still on its way.
 *
 * `enabled` false reads nothing.
 */
export function useVIPStatus(enabled = true) {
  const { user } = useAuthUser();
  const userId = enabled ? user?.id : undefined;
  const [answer, setAnswer] = useState<{ userId?: string; entitlement: VipEntitlement | null }>({
    userId,
    entitlement: heldVipEntitlement(userId),
  });
  const [settledFor, setSettledFor] = useState<string | undefined>(undefined);
  const activeUserIdRef = useRef(userId);
  const requestRef = useRef(0);

  if (activeUserIdRef.current !== userId) {
    activeUserIdRef.current = userId;
    requestRef.current += 1;
  }

  /**
   * A FAILED READ IS NOT A DOWNGRADE (2026-09-05). One retry on a short
   * backoff; if the answer still never arrives, keep what was already known.
   * The first value is unknown, so a first read that fails grants nothing, and
   * a player confirmed once is not un-confirmed by a dropped packet.
   */
  const check = useCallback(
    async (fresh = false) => {
      if (!userId) return;
      const requestId = ++requestRef.current;
      const isCurrent = () =>
        activeUserIdRef.current === userId && requestRef.current === requestId;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const entitlement = await readVipEntitlement(userId, { fresh });
          if (isCurrent()) setAnswer({ userId, entitlement });
          break;
        } catch (e) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
            if (!isCurrent()) return;
            continue;
          }
          if (isCurrent()) reportError(e, 'useVIP.check');
        }
      }
      if (isCurrent()) setSettledFor(userId);
    },
    [userId]
  );

  useEffect(() => {
    if (!userId) return undefined;
    void check();
    const unsubscribe = masterBus.subscribe('ENTITLEMENTS_CHANGED', (event) => {
      if (event.payload.userId === userId && event.payload.category === 'vip') void check(true);
    });
    return () => {
      requestRef.current += 1;
      unsubscribe();
    };
  }, [check, userId]);

  const entitlement =
    (answer.userId === userId ? answer.entitlement : null) ?? heldVipEntitlement(userId);

  // The moment it ends, ask what comes next. Until that answer the held one
  // already includes nothing (vipEntitlementNow).
  const endsAt = entitlement?.endsAt ?? null;
  useEffect(() => {
    if (endsAt === null) return undefined;
    const wait = endsAt - Date.now();
    if (wait <= 0 || wait > 2 ** 31 - 1) return undefined;
    const timer = setTimeout(() => void check(true), wait);
    return () => clearTimeout(timer);
  }, [check, endsAt]);

  const current = entitlement ? vipEntitlementNow(entitlement) : null;
  const refresh = useCallback(() => void check(true), [check]);
  return {
    isVIP: current !== null && current.state !== 'none',
    isMember: current?.isMember ?? false,
    known: current !== null,
    isLoading: Boolean(userId) && current === null && settledFor !== userId,
    refresh,
  };
}
