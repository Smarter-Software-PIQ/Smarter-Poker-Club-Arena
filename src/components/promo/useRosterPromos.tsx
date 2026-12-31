import { useMemo, useState } from 'react';
import { useRequestedPromoRead } from '../../hooks/useRequestedPromoRead';
import {
  promoFilters,
  readPromoDirectory,
  type PromoFlag,
} from '../../services/PromoDirectoryService';
import './PromoOperations.css';

const labels: Record<PromoFlag, string> = {
  active: 'Promo',
  fees: 'Fees',
  near: 'Near',
  eligible: 'Ready',
  expiring: '48h',
  review: 'Held',
};
const priority: PromoFlag[] = ['review', 'expiring', 'near', 'fees', 'eligible', 'active'];
type Filter = PromoFlag | 'unverified' | '';

export function useRosterPromos<T extends { user_id: string; can_view_financials: boolean }>(
  clubId: string | null,
  scope: string,
  members: T[],
  more: boolean,
  loadMore: () => void
) {
  const ids = useMemo(
    () =>
      clubId
        ? members
            .filter((row) => row.can_view_financials)
            .map((row) => row.user_id)
            .sort()
        : [],
    [members, clubId]
  );
  const [version, reset] = useState(0);
  const key = JSON.stringify([scope, clubId, ids, version]);
  const [selection, setSelection] = useState<{ key: string; filter: Filter }>();
  const { result, request } = useRequestedPromoRead(
    key,
    (id: string, signal) => readPromoDirectory(id, ids, signal),
    'RosterPromos.read'
  );
  const badges = !result?.loading ? result?.value?.badges : undefined;
  const filter = badges && selection?.key === key ? selection.filter : '';
  const rows = useMemo(
    () =>
      !filter
        ? members
        : members.filter((row) => {
            const badge = badges?.get(row.user_id);
            return (
              badge && (filter === 'unverified' ? !badge.verified : badge.verified && badge[filter])
            );
          }),
    [members, badges, filter]
  );
  function label(id: string) {
    const badge = badges?.get(id);
    if (!badge) return;
    if (!badge.verified) return 'Check';
    const flag = filter && filter !== 'unverified' ? filter : priority.find((k) => badge[k]);
    return flag ? labels[flag] : 'Past';
  }
  const controls =
    clubId && ids.length > 0 ? (
      <div className="promo-operations">
        <button type="button" disabled={result?.loading} onClick={() => void request(clubId)}>
          {result?.loading
            ? 'Checking Promo Status…'
            : result
              ? 'Refresh Promo Filters'
              : 'Check Promo Filters'}
        </button>
        {result && (
          <button type="button" onClick={() => reset((v) => v + 1)}>
            Hide Promo Status
          </button>
        )}
        {result?.error && <small role="alert">Could Not Verify Promo Status. Try Again.</small>}
        {badges && (
          <>
            <select
              aria-label="Filter By Promo Status"
              value={filter}
              onChange={(event) => setSelection({ key, filter: event.target.value as Filter })}
            >
              <option value="">All Loaded Players</option>
              {Object.entries(promoFilters).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              <option value="unverified">Verification Required</option>
            </select>
            <small role="status">
              {filter ? rows.length + ' Matching · ' : ''}Checked {ids.length} Loaded Players At{' '}
              {new Date(result!.value!.computedAt).toLocaleTimeString()}. Near Means Up To 10% Of
              Fees Left. Expiring Soon Means Within 48 Hours.
            </small>
            {more && (
              <button type="button" onClick={loadMore}>
                Load More And Reset Promo Filters
              </button>
            )}
          </>
        )}
      </div>
    ) : null;
  return { rows, label, filter, controls, open: !!result };
}
