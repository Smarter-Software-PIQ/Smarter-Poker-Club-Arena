/**
 * ===========================================================================
 *  OPERATOR PROMO & CASH-OUT HEALTH SUMMARY CARD
 * ===========================================================================
 *
 * Compact read-only overview of open promo grants, locked principal, locked
 * promo profit, 7-day expiring principal, pending cashouts, and AI Horse
 * separation for Club Staff and Union Operators.
 */
import { useCallback, useEffect, useState } from 'react';
import { formatWalletChips } from '../../utils/format';
import {
  fetchPromoOperatorHealth,
  type PromoOperatorHealthSummary,
} from '../../lib/clubMinCashout';

export default function OperatorPromoHealthCard({
  scopeType,
  scopeId,
  title = 'Promo And Cash-Out Health',
}: {
  scopeType: 'club' | 'union';
  scopeId: string | null;
  title?: string;
}) {
  const [summary, setSummary] = useState<PromoOperatorHealthSummary | null>(null);
  const [loading, setLoading] = useState(false);

  const loadHealth = useCallback(async () => {
    if (!scopeId) return;
    setLoading(true);
    try {
      const data = await fetchPromoOperatorHealth(scopeType, scopeId);
      setSummary(data);
    } finally {
      setLoading(false);
    }
  }, [scopeType, scopeId]);

  useEffect(() => {
    setSummary(null);
    if (!scopeId) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const data = await fetchPromoOperatorHealth(scopeType, scopeId);
      if (cancelled) return;
      setSummary(data);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [scopeType, scopeId]);

  if (!scopeId || !summary) return null;

  const isUnion = scopeType === 'union';

  return (
    <section
      className={isUnion ? 'admin-card' : 'settings-section arena-case arena-ops-case'}
      style={
        isUnion ? { padding: '16px 20px', marginBottom: '16px', marginTop: '16px' } : undefined
      }
      data-testid="operator-promo-health-card"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap',
          marginBottom: '10px',
        }}
      >
        <h3 className={isUnion ? 'admin-card-title' : 'arena-section-title'} style={{ margin: 0 }}>
          {title}
        </h3>
        <button
          type="button"
          className={isUnion ? 'admin-btn admin-btn-ghost admin-btn-sm' : 'btn-discard-settings'}
          data-testid="operator-promo-health-refresh"
          disabled={loading}
          onClick={() => void loadHealth()}
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '10px',
        }}
      >
        <div
          style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="health-human-locked-principal"
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>Human Locked Principal</div>
          <div style={{ fontSize: '16px', fontWeight: 700 }}>
            {formatWalletChips(summary.humanLockedPrincipal)}
          </div>
          <div style={{ fontSize: '11px', opacity: 0.7 }}>
            {summary.humanOpenGrants} Open {summary.humanOpenGrants === 1 ? 'Grant' : 'Grants'}
          </div>
        </div>

        <div
          style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="health-human-profit-locked"
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>Human Profit Locked</div>
          <div style={{ fontSize: '16px', fontWeight: 700 }}>
            {formatWalletChips(summary.humanProfitLocked)}
          </div>
          <div style={{ fontSize: '11px', opacity: 0.7 }}>2x Play-Through Gate</div>
        </div>

        <div
          style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="health-human-expiring-7d"
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>Expiring In 7 Days</div>
          <div
            style={{
              fontSize: '16px',
              fontWeight: 700,
              color: summary.humanExpiring7dAmount > 0 ? '#FBBF24' : undefined,
            }}
          >
            {formatWalletChips(summary.humanExpiring7dAmount)}
          </div>
          <div style={{ fontSize: '11px', opacity: 0.7 }}>
            {summary.humanExpiring7dGrants} Human{' '}
            {summary.humanExpiring7dGrants === 1 ? 'Grant' : 'Grants'}
          </div>
        </div>

        <div
          style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="health-pending-cashouts"
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>Pending Cashouts</div>
          <div style={{ fontSize: '16px', fontWeight: 700 }}>
            {formatWalletChips(summary.pendingCashoutsAmount)}
          </div>
          <div style={{ fontSize: '11px', opacity: 0.7 }}>
            {summary.pendingCashoutsCount}{' '}
            {summary.pendingCashoutsCount === 1 ? 'Request' : 'Requests'} In Escrow
          </div>
        </div>

        <div
          style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
          data-testid="health-horse-grants"
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>AI Horse Grants</div>
          <div style={{ fontSize: '16px', fontWeight: 700 }}>{summary.horseOpenGrants}</div>
          <div style={{ fontSize: '11px', opacity: 0.7 }}>
            {formatWalletChips(summary.horseLockedPrincipal)} Locked (Separate)
          </div>
        </div>

        {isUnion && summary.clubsTotal > 0 && (
          <div
            style={{ padding: '10px', border: '1px solid rgba(255,255,255,0.08)' }}
            data-testid="health-club-overrides"
          >
            <div style={{ fontSize: '11px', opacity: 0.75 }}>Club Min Cashout</div>
            <div style={{ fontSize: '16px', fontWeight: 700 }}>
              {summary.clubsCustomMinCashout} Custom
            </div>
            <div style={{ fontSize: '11px', opacity: 0.7 }}>
              {summary.clubsStandardMinCashout} Using Union Standard
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
