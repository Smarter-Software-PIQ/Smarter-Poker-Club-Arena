import { useCallback, useEffect } from 'react';
import * as PromoPlayThroughService from '../services/PromoPlayThroughService';
import { useRequestedPromoRead } from './useRequestedPromoRead';

export function usePromoPlayThrough(
  clubId: string | null | undefined,
  userId: string | undefined,
  cashoutRequested = false,
  autoRefresh = false
) {
  const read = useCallback(
    async (_input: undefined, signal: AbortSignal) => {
      try {
        const refresh = PromoPlayThroughService.refreshMyPromoPlayThrough;
        if (typeof refresh === 'function') {
          return await refresh(clubId!, signal);
        }
      } catch (err) {
        if (signal.aborted) throw err;
      }
      return await PromoPlayThroughService.readMyPromoPlayThrough(clubId!, signal);
    },
    [clubId]
  );
  const { result, request } = useRequestedPromoRead(
    JSON.stringify([clubId, userId]),
    read,
    'usePromoPlayThrough.read'
  );
  const reload = useCallback(() => {
    if (clubId && userId) return request(undefined);
  }, [clubId, userId, request]);

  const shouldAutoLoad = cashoutRequested || autoRefresh;
  useEffect(() => {
    if (!shouldAutoLoad) return;
    let current = true;
    queueMicrotask(() => {
      if (current) void reload();
    });
    return () => {
      current = false;
    };
  }, [shouldAutoLoad, reload]);

  const summary = result?.value ?? null;
  return {
    summary,
    requested: result !== null,
    loading: result?.loading ?? false,
    error: result?.error ?? false,
    refreshedLive: summary?.refreshed_live ?? false,
    computedAt: summary?.computed_at ?? null,
    reload,
  };
}
