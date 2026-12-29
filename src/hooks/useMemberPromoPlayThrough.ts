import { readMemberPromoTiming } from '../services/memberPromoTiming';
import { useCallback, useMemo } from 'react';
import { useAuthUser } from './useAuthUser';
import { readMemberPromoPlayThrough } from '../services/PromoPlayThroughService';
import { readClubMinCashoutSetting } from '../lib/clubMinCashout';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { useRequestedPromoRead } from './useRequestedPromoRead';

export function useMemberPromoPlayThrough(
  clubId: string | null,
  userIds: readonly string[],
  includeCashoutMinimum = false
) {
  const { user } = useAuthUser();
  const ids = JSON.stringify([...new Set(userIds)].sort());
  const allowedIds = useMemo<readonly string[]>(() => JSON.parse(ids), [ids]);
  const read = useCallback(
    async (requestedIds: readonly string[], signal: AbortSignal) => {
      const [members, minimum] = await Promise.all([
        readMemberPromoPlayThrough(clubId!, requestedIds, signal),
        includeCashoutMinimum
          ? runWithRequestDeadline(
              (requestSignal) => readClubMinCashoutSetting(clubId!, requestSignal),
              { signal }
            ).catch(() => null)
          : null,
      ]);
      const timing =
        requestedIds.length === 1 && members[requestedIds[0]]
          ? await readMemberPromoTiming(requestedIds[0], signal).catch(() => null)
          : null;
      return { members, timing, minCashout: minimum?.minCashout ?? null };
    },
    [clubId, includeCashoutMinimum]
  );
  const { result, request } = useRequestedPromoRead(
    JSON.stringify([clubId, user?.id, ids, includeCashoutMinimum]),
    read,
    'useMemberPromoPlayThrough.read'
  );

  const checkMember = useCallback(
    (id: string) => {
      if (clubId && user?.id && allowedIds.includes(id)) return request([id]);
    },
    [clubId, user?.id, allowedIds, request]
  );
  const reload = useCallback(() => {
    if (clubId && user?.id && allowedIds.length) return request(allowedIds);
  }, [clubId, user?.id, allowedIds, request]);
  return {
    timing: result?.value?.timing ?? null,
    members: result?.value?.members,
    minCashout: result?.value?.minCashout ?? null,
    requested: result !== null,
    requestedIds: result?.input ?? [],
    loading: result?.loading ?? false,
    error: result?.error ?? false,
    checkMember,
    reload,
  };
}
