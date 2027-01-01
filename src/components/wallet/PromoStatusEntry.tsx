import { useMemberPromoPlayThrough } from '../../hooks/useMemberPromoPlayThrough';
import { PromoStatement } from '../club/PromoStatement';
import { PromoStatusPanel } from './PromoStatusPanel';
import './PromoPlayThroughProgress.css';

export function PromoStatusEntry({ clubId, userId }: { clubId: string; userId: string }) {
  const { status, requested, loading, reload } = useMemberPromoPlayThrough(clubId, [userId]);
  return (
    <div className="promo-entry">
      <button
        type="button"
        className="promo-progress__retry"
        disabled={loading}
        onClick={() => void reload()}
      >
        {loading
          ? 'Checking Promo Status...'
          : requested
            ? 'Refresh Promo Status'
            : 'Check Promo Status'}
      </button>
      {requested &&
        !loading &&
        (status ? (
          <PromoStatusPanel status={status}>
            <PromoStatement
              clubId={status.clubId}
              userId={status.userId}
              revision={Date.parse(status.computed_at)}
            />
          </PromoStatusPanel>
        ) : (
          <p role="alert">Verification Required. Promo Status Is Unavailable.</p>
        ))}
    </div>
  );
}
