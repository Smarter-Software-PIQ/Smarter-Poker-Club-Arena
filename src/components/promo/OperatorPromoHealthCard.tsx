/**
 * ===========================================================================
 *  OPERATOR PROMO & CASH-OUT HEALTH SUMMARY CARD (PHASE 2 TRACK B)
 * ===========================================================================
 *
 * Overview of open promo grants, locked principal, locked promo profit,
 * clickable 7-day expiring human drill-down (linking to per-player forensic
 * drawer), Promo ROI breakdown by source bucket, one-click Audit CSV export,
 * pending cashouts, and AI Horse separation for Club Staff & Union Operators.
 */
import { useCallback, useEffect, useState } from 'react';
import { formatWalletChips } from '../../utils/format';
import {
  fetchPromoOperatorHealth,
  type PromoOperatorHealthSummary,
} from '../../lib/clubMinCashout';
import {
  formatAuditExportCsv,
  readExpiringHumans,
  readPromoAuditExport,
  readPromoRoiSummary,
  triggerCsvDownload,
  type ExpiringHumanPlayer,
  type PromoRoiBucketKey,
  type PromoRoiSummary,
} from '../../services/PromoOperatorAnalyticsService';
import PlayerPromoForensicDrawer from './PlayerPromoForensicDrawer';

const ROI_BUCKET_LABELS: Readonly<Record<PromoRoiBucketKey, string>> = {
  freeroll: 'Freeroll',
  leaderboard: 'Leaderboard',
  wheel_arcade: 'Wheel / Arcade',
  promo_ticket: 'Promo Ticket',
  club_union_promo: 'Club / Union Promo',
  agent_promo: 'Agent Promo',
};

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

  // Expiring-in-7d clickable drill-down
  const [expiringOpen, setExpiringOpen] = useState(false);
  const [expiringLoading, setExpiringLoading] = useState(false);
  const [expiringPlayers, setExpiringPlayers] = useState<ExpiringHumanPlayer[]>([]);

  // Per-player forensic drawer target
  const [forensicTarget, setForensicTarget] = useState<{ clubId: string; userId: string } | null>(
    null
  );

  // Promo ROI breakdown tab
  const [roiOpen, setRoiOpen] = useState(false);
  const [roiLoading, setRoiLoading] = useState(false);
  const [roiSummary, setRoiSummary] = useState<PromoRoiSummary | null>(null);

  // CSV export
  const [exportBusy, setExportBusy] = useState(false);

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
    setExpiringOpen(false);
    setExpiringPlayers([]);
    setRoiOpen(false);
    setRoiSummary(null);
    setForensicTarget(null);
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

  const handleToggleExpiringDrilldown = async () => {
    if (!scopeId) return;
    const next = !expiringOpen;
    setExpiringOpen(next);
    if (!next) return;
    setExpiringLoading(true);
    try {
      const rows = await readExpiringHumans(scopeType, scopeId, 7, 50);
      setExpiringPlayers(rows);
    } finally {
      setExpiringLoading(false);
    }
  };

  const handleToggleRoi = async () => {
    if (!scopeId) return;
    const next = !roiOpen;
    setRoiOpen(next);
    if (!next) return;
    setRoiLoading(true);
    try {
      const data = await readPromoRoiSummary(scopeType, scopeId, 30);
      setRoiSummary(data);
    } finally {
      setRoiLoading(false);
    }
  };

  const handleExportCsv = async () => {
    if (!scopeId || exportBusy) return;
    setExportBusy(true);
    try {
      const payload = await readPromoAuditExport(scopeType, scopeId, 30);
      if (!payload) return;
      const csv = formatAuditExportCsv(payload);
      triggerCsvDownload(csv, `${scopeType}-promo-audit-${scopeId.slice(0, 8)}.csv`);
    } finally {
      setExportBusy(false);
    }
  };

  if (!scopeId || !summary) return null;

  const isUnion = scopeType === 'union';
  const btnClass = isUnion ? 'admin-btn admin-btn-ghost admin-btn-sm' : 'btn-discard-settings';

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
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={btnClass}
            data-testid="operator-promo-roi-toggle"
            onClick={() => void handleToggleRoi()}
          >
            {roiOpen ? 'Hide Promo ROI' : 'Promo ROI (30d)'}
          </button>
          <button
            type="button"
            className={btnClass}
            data-testid="operator-promo-export-csv"
            disabled={exportBusy}
            onClick={() => void handleExportCsv()}
          >
            {exportBusy ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            type="button"
            className={btnClass}
            data-testid="operator-promo-health-refresh"
            disabled={loading}
            onClick={() => void loadHealth()}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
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
          role="button"
          tabIndex={0}
          style={{
            padding: '10px',
            border: expiringOpen
              ? '1px solid rgba(251, 191, 36, 0.7)'
              : '1px solid rgba(255,255,255,0.14)',
            cursor: 'pointer',
          }}
          data-testid="health-human-expiring-7d"
          onClick={() => void handleToggleExpiringDrilldown()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void handleToggleExpiringDrilldown();
            }
          }}
        >
          <div style={{ fontSize: '11px', opacity: 0.75 }}>
            Expiring In 7 Days {expiringOpen ? '(Hide)' : '(Drill Down)'}
          </div>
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

      {expiringOpen && (
        <div
          style={{
            marginTop: '12px',
            padding: '10px',
            border: '1px solid rgba(251, 191, 36, 0.35)',
          }}
          data-testid="health-expiring-drilldown"
        >
          <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
            Humans With Promo Principal Expiring In 7 Days
          </div>
          {expiringLoading ? (
            <div style={{ fontSize: '12px', opacity: 0.75 }}>Loading Expiring Human Grants...</div>
          ) : expiringPlayers.length === 0 ? (
            <div style={{ fontSize: '12px', opacity: 0.75 }}>
              No Human Players Have Promo Principal Expiring Within 7 Days.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {expiringPlayers.map((player) => (
                <button
                  key={`${player.clubId}:${player.userId}`}
                  type="button"
                  data-testid={`expiring-human-row-${player.userId}`}
                  onClick={() =>
                    setForensicTarget({ clubId: player.clubId, userId: player.userId })
                  }
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '8px',
                    flexWrap: 'wrap',
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 8px',
                    background: 'rgba(255,255,255,0.03)',
                    color: 'inherit',
                    border: '1px solid rgba(255,255,255,0.08)',
                    cursor: 'pointer',
                    fontSize: '12px',
                  }}
                >
                  <span>
                    <strong>{player.displayName}</strong>
                    {player.username ? ` (@${player.username})` : ''} - {player.clubName}
                  </span>
                  <span>
                    <strong>{formatWalletChips(player.remainingPrincipal)} Chips</strong> (
                    {player.openGrants} {player.openGrants === 1 ? 'Grant' : 'Grants'},{' '}
                    {player.hoursRemaining}h Left) - Inspect Ledger
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {roiOpen && (
        <div
          style={{
            marginTop: '12px',
            padding: '10px',
            border: '1px solid rgba(255,255,255,0.1)',
          }}
          data-testid="health-promo-roi-section"
        >
          <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '8px' }}>
            Promo ROI Breakdown (Last 30 Days - Humans Only)
          </div>
          {roiLoading ? (
            <div style={{ fontSize: '12px', opacity: 0.75 }}>Loading Promo ROI Analytics...</div>
          ) : !roiSummary ? (
            <div style={{ fontSize: '12px', opacity: 0.75 }}>Promo ROI Analytics Unavailable.</div>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  gap: '16px',
                  flexWrap: 'wrap',
                  fontSize: '12px',
                  marginBottom: '8px',
                }}
              >
                <span>
                  Total Granted: <strong>{formatWalletChips(roiSummary.totalGranted)}</strong>
                </span>
                <span>
                  Approved Cashouts:{' '}
                  <strong>{formatWalletChips(roiSummary.totalCashoutsApproved)}</strong>
                </span>
                <span>
                  Net Cashout Ratio:{' '}
                  <strong>{Math.round(roiSummary.netCashoutRatio * 100)}%</strong>
                </span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                  <thead>
                    <tr
                      style={{
                        textAlign: 'left',
                        borderBottom: '1px solid rgba(255,255,255,0.12)',
                      }}
                    >
                      <th style={{ padding: '4px 6px' }}>Source</th>
                      <th style={{ padding: '4px 6px' }}>Players</th>
                      <th style={{ padding: '4px 6px' }}>Granted</th>
                      <th style={{ padding: '4px 6px' }}>Open Locked</th>
                      <th style={{ padding: '4px 6px' }}>Unlocked</th>
                      <th style={{ padding: '4px 6px' }}>Expired</th>
                      <th style={{ padding: '4px 6px' }}>Spent</th>
                      <th style={{ padding: '4px 6px' }}>Fee Target</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roiSummary.buckets.map((row) => (
                      <tr
                        key={row.bucket}
                        data-testid={`roi-bucket-row-${row.bucket}`}
                        style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}
                      >
                        <td style={{ padding: '4px 6px', fontWeight: 600 }}>
                          {ROI_BUCKET_LABELS[row.bucket]}
                        </td>
                        <td style={{ padding: '4px 6px' }}>{row.humanPlayers}</td>
                        <td style={{ padding: '4px 6px' }}>{formatWalletChips(row.granted)}</td>
                        <td style={{ padding: '4px 6px' }}>{formatWalletChips(row.openLocked)}</td>
                        <td style={{ padding: '4px 6px' }}>{formatWalletChips(row.unlocked)}</td>
                        <td style={{ padding: '4px 6px' }}>
                          {formatWalletChips(row.expiredReclaimed)}
                        </td>
                        <td style={{ padding: '4px 6px' }}>{formatWalletChips(row.spent)}</td>
                        <td style={{ padding: '4px 6px' }}>
                          {formatWalletChips(row.estimatedFeeTarget)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {forensicTarget && (
        <PlayerPromoForensicDrawer
          clubId={forensicTarget.clubId}
          userId={forensicTarget.userId}
          onClose={() => setForensicTarget(null)}
        />
      )}
    </section>
  );
}
