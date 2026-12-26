/**
 * ===========================================================================
 *  OPERATOR PROMO & CASH-OUT HEALTH SUMMARY CARD (PHASE 2 TRACK B)
 * ===========================================================================
 *
 * Overview of open promo grants, locked principal, locked promo profit,
 * clickable 7-day expiring human drill-down (linking to per-player forensic
 * drawer), Promo ROI breakdown by source bucket, one-click Audit CSV export,
 * promo cashouts due on the payout day, and pending cashouts for Club Staff &
 * Union Operators. Figures leave horses out, and no text here may say so: the
 * word "Human" never reaches the reader. #SmarterDesign: chrome readouts and ledger rows.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { formatWalletChips } from '../../utils/format';
import {
  fetchPromoOperatorHealth,
  type PromoOperatorHealthSummary,
} from '../../lib/clubMinCashout';
import {
  formatAuditExportCsv,
  readExpiringHumans,
  readPromoAuditExport,
  readPromoCashoutsDue,
  readPromoRoiSummary,
  readPromoWhoDeposits,
  triggerCsvDownload,
  type ExpiringHumanPlayer,
  type PromoCashoutsDue,
  type PromoRoiBucketKey,
  type PromoRoiSummary,
  type PromoWhoDeposits,
} from '../../services/PromoOperatorAnalyticsService';
import PlayerPromoForensicDrawer from './PlayerPromoForensicDrawer';
import PromoWhoDepositsPanel from './PromoWhoDepositsPanel';
import '../lobby/ArenaWorkspace.css';
import './OperatorPromoHealthCard.css';

// The cashout queue itself, unchanged, opened only when the owner asks for it.
const AgentCashoutPanel = lazy(() => import('../agent/AgentCashoutPanel'));

const REPORT_DAYS = [7, 30] as const;
type ReportDays = (typeof REPORT_DAYS)[number];

/** A payout day is a Chicago day, whatever the viewer's own time zone. */
const payoutDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/Chicago',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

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
  const [whoDeposits, setWhoDeposits] = useState<PromoWhoDeposits | null>(null);
  const [roiDays, setRoiDays] = useState<ReportDays>(30);
  const roiGeneration = useRef(0);

  // Promo cashouts waiting for the payout day (one club; a union has no queue)
  const [due, setDue] = useState<PromoCashoutsDue | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);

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

  const loadDue = useCallback(async () => {
    if (scopeType === 'club' && scopeId) setDue(await readPromoCashoutsDue(scopeId));
  }, [scopeType, scopeId]);

  useEffect(() => {
    roiGeneration.current += 1;
    setDue(null);
    setQueueOpen(false);
    setRoiDays(30);
    setSummary(null);
    setExpiringOpen(false);
    setExpiringPlayers([]);
    setRoiOpen(false);
    setRoiSummary(null);
    setWhoDeposits(null);
    setForensicTarget(null);
    if (!scopeId) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const data = await fetchPromoOperatorHealth(scopeType, scopeId);
      if (cancelled) return;
      setSummary(data);
      setLoading(false);
      if (scopeType !== 'club') return;
      const waiting = await readPromoCashoutsDue(scopeId);
      if (!cancelled) setDue(waiting);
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

  const loadRoi = async (days: ReportDays) => {
    if (!scopeId) return;
    // Two quick taps: only the last window asked for may land.
    const generation = ++roiGeneration.current;
    setRoiDays(days);
    setRoiLoading(true);
    // Each part stands on its own: one that cannot be read never hides the other.
    void readPromoWhoDeposits(scopeType, scopeId, days).then((who) => {
      if (generation === roiGeneration.current) setWhoDeposits(who);
    });
    const data = await readPromoRoiSummary(scopeType, scopeId, days);
    if (generation !== roiGeneration.current) return;
    setRoiSummary(data);
    setRoiLoading(false);
  };

  const handleToggleRoi = () => {
    const next = !roiOpen;
    setRoiOpen(next);
    if (next) void loadRoi(roiDays);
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

  return (
    <section
      className={
        isUnion
          ? 'arena-case promo-health'
          : 'settings-section arena-case arena-ops-case promo-health'
      }
      data-testid="operator-promo-health-card"
    >
      <h3 className="arena-section-title">{title}</h3>
      <div className="arena-switch">
        <button
          type="button"
          data-testid="operator-promo-roi-toggle"
          aria-expanded={roiOpen}
          onClick={handleToggleRoi}
        >
          {roiOpen ? 'Hide Promo Report' : 'Promo Report'}
        </button>
        <button
          type="button"
          data-testid="operator-promo-export-csv"
          disabled={exportBusy}
          onClick={() => void handleExportCsv()}
        >
          {exportBusy ? 'Exporting...' : 'Export CSV'}
        </button>
        <button
          type="button"
          data-testid="operator-promo-health-refresh"
          disabled={loading}
          onClick={() => {
            void loadHealth();
            void loadDue();
          }}
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      <div className="promo-health__meters">
        <div className="arena-meter" data-testid="health-human-locked-principal">
          <span className="promo-health__label">Promo Chips Locked</span>
          <strong>{formatWalletChips(summary.humanLockedPrincipal)}</strong>
          <small>
            {summary.humanOpenGrants} Open {summary.humanOpenGrants === 1 ? 'Grant' : 'Grants'}
          </small>
        </div>

        <div className="arena-meter" data-testid="health-human-profit-locked">
          <span className="promo-health__label">Promo Winnings Locked</span>
          <strong>{formatWalletChips(summary.humanProfitLocked)}</strong>
          <small>4x / 2x Play-Through Gate</small>
        </div>

        <button
          type="button"
          className="arena-meter promo-health__tile"
          aria-expanded={expiringOpen}
          data-testid="health-human-expiring-7d"
          onClick={() => void handleToggleExpiringDrilldown()}
        >
          <span className="promo-health__label">
            Expiring In 7 Days {expiringOpen ? '(Hide)' : '(Drill Down)'}
          </span>
          <strong data-tone={summary.humanExpiring7dAmount > 0 ? 'live' : undefined}>
            {formatWalletChips(summary.humanExpiring7dAmount)}
          </strong>
          <small>
            {summary.humanExpiring7dGrants}{' '}
            {summary.humanExpiring7dGrants === 1 ? 'Grant' : 'Grants'}
          </small>
        </button>

        <div className="arena-meter" data-testid="health-pending-cashouts">
          <span className="promo-health__label">Pending Cashouts</span>
          <strong>{formatWalletChips(summary.pendingCashoutsAmount)}</strong>
          <small>
            {summary.pendingCashoutsCount}{' '}
            {summary.pendingCashoutsCount === 1 ? 'Request' : 'Requests'} In Escrow
          </small>
        </div>

        {isUnion && summary.clubsTotal > 0 && (
          <div className="arena-meter" data-testid="health-club-overrides">
            <span className="promo-health__label">Club Min Cashout</span>
            <strong>{summary.clubsCustomMinCashout} Custom</strong>
            <small>{summary.clubsStandardMinCashout} Using Union Standard</small>
          </div>
        )}
      </div>

      {expiringOpen && (
        <div className="promo-health__section" data-testid="health-expiring-drilldown">
          <h4>Promo Chips Expiring In 7 Days</h4>
          {expiringLoading ? (
            <p>Loading Expiring Promo Chips...</p>
          ) : expiringPlayers.length === 0 ? (
            <p>No Promo Chips Expire Within 7 Days.</p>
          ) : (
            expiringPlayers.map((player) => (
              <button
                key={`${player.clubId}:${player.userId}`}
                type="button"
                className="arena-ledger-row promo-health__row"
                data-testid={`expiring-human-row-${player.userId}`}
                onClick={() => setForensicTarget({ clubId: player.clubId, userId: player.userId })}
              >
                <span>
                  <strong>{player.displayName}</strong>
                  <small>
                    {player.username ? `@${player.username} - ` : ''}
                    {player.clubName}
                  </small>
                </span>
                <span className="promo-health__figure">
                  <strong>{formatWalletChips(player.remainingPrincipal)} Chips</strong>
                  <small>
                    {player.openGrants} {player.openGrants === 1 ? 'Grant' : 'Grants'},{' '}
                    {player.hoursRemaining}h Left - Inspect Ledger
                  </small>
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {due && (
        <div className="promo-health__section" data-testid="promo-cashouts-due">
          <h4>
            Promo Cashouts Due
            {due.count > 0 && <small>{formatWalletChips(due.total)} Chips Owed</small>}
          </h4>
          {due.count === 0 ? (
            <p>No Promo Cashouts Are Waiting.</p>
          ) : (
            <>
              {due.requests.map((request) => (
                <div
                  key={request.cashoutId}
                  className="arena-ledger-row promo-health__row"
                  data-testid={`promo-cashout-due-${request.cashoutId}`}
                >
                  <span>
                    <strong>{request.playerName}</strong>
                    <small>Payout Opens {payoutDate(request.payoutOpensAt)}</small>
                  </span>
                  <span className="promo-health__figure">
                    <strong>{formatWalletChips(request.amount)} Chips</strong>
                    {request.linkedAccounts && <small data-tone="alert">Linked Accounts</small>}
                    {request.sharedAddressOnly && <small>Shared Internet Address</small>}
                  </span>
                </div>
              ))}
              {due.count > due.requests.length && (
                <p>
                  Showing The First {due.requests.length} Of {due.count} Requests.
                </p>
              )}
              <div className="arena-switch">
                <button
                  type="button"
                  className="promo-health__primary"
                  aria-expanded={queueOpen}
                  data-testid="promo-cashouts-open-queue"
                  onClick={() => setQueueOpen((open) => !open)}
                >
                  {queueOpen ? 'Hide Cashout Queue' : 'Open Cashout Queue'}
                </button>
              </div>
              {queueOpen && scopeId && (
                <Suspense fallback={<p>Opening The Cashout Queue...</p>}>
                  <AgentCashoutPanel
                    clubId={scopeId}
                    arena
                    onCashoutProcessed={() => {
                      void loadHealth();
                      void loadDue();
                    }}
                  />
                </Suspense>
              )}
            </>
          )}
        </div>
      )}

      {roiOpen && (
        <div className="promo-health__section" data-testid="health-promo-roi-section">
          <h4>Promo Report</h4>
          <div className="arena-switch" role="group" aria-label="Report Window">
            {REPORT_DAYS.map((days) => (
              <button
                key={days}
                type="button"
                aria-pressed={roiDays === days}
                data-testid={`promo-report-${days}d`}
                onClick={() => void loadRoi(days)}
              >
                Last {days} Days
              </button>
            ))}
          </div>
          {roiLoading ? (
            <p>Loading Promo Report...</p>
          ) : !roiSummary ? (
            <p>Promo Report Unavailable.</p>
          ) : (
            <>
              <div className="promo-health__meters">
                <div className="arena-meter">
                  <span className="promo-health__label">Promo Chips Given</span>
                  <strong>{formatWalletChips(roiSummary.totalGranted)}</strong>
                  {roiSummary.outcome && (
                    <small>
                      To {roiSummary.outcome.promoPlayers}{' '}
                      {roiSummary.outcome.promoPlayers === 1 ? 'Player' : 'Players'}
                    </small>
                  )}
                </div>
                {roiSummary.outcome && (
                  <>
                    <div className="arena-meter" data-testid="promo-report-fees-paid">
                      <span className="promo-health__label">Fees Those Players Paid</span>
                      <strong data-tone="live">
                        {formatWalletChips(roiSummary.outcome.feesPaid)}
                      </strong>
                      <small>All Their Play, Not Only Promo Chips</small>
                    </div>
                    <div className="arena-meter" data-testid="promo-report-returned">
                      <span className="promo-health__label">Returned To The Fund</span>
                      <strong>{formatWalletChips(roiSummary.outcome.returnedToFund)}</strong>
                      <small>Expired Or Taken Back</small>
                    </div>
                    <div className="arena-meter" data-testid="promo-report-cashed-out">
                      <span className="promo-health__label">Promo Cashed Out</span>
                      <strong>{formatWalletChips(roiSummary.outcome.promoCashedOut)}</strong>
                      <small>Paid Under The Payout Day Rule</small>
                    </div>
                    <div className="arena-meter" data-testid="promo-report-depositors">
                      <span className="promo-health__label">Became Depositors</span>
                      <strong>{roiSummary.outcome.becameDepositors}</strong>
                      <small>First Deposit After Promo Chips</small>
                    </div>
                  </>
                )}
                <div className="arena-meter">
                  <span className="promo-health__label">All Approved Cashouts</span>
                  <strong>{formatWalletChips(roiSummary.totalCashoutsApproved)}</strong>
                  <small>
                    {Math.round(roiSummary.netCashoutRatio * 100)}% Of Promo Chips Given
                  </small>
                </div>
              </div>
              {whoDeposits && (
                <PromoWhoDepositsPanel
                  figures={whoDeposits}
                  labels={ROI_BUCKET_LABELS}
                  onInspect={(clubId, userId) => setForensicTarget({ clubId, userId })}
                />
              )}
              {roiSummary.buckets.map((row) => (
                <div
                  key={row.bucket}
                  className="arena-ledger-row promo-health__source"
                  data-testid={`roi-bucket-row-${row.bucket}`}
                >
                  <strong>
                    {ROI_BUCKET_LABELS[row.bucket]}
                    <small>
                      {row.humanPlayers} {row.humanPlayers === 1 ? 'Player' : 'Players'}
                    </small>
                  </strong>
                  <dl>
                    {(
                      [
                        ['Given', row.granted],
                        ['Still Locked', row.openLocked],
                        ['Unlocked', row.unlocked],
                        ['Expired', row.expiredReclaimed],
                        ['Spent', row.spent],
                        ['Fee Target', row.estimatedFeeTarget],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{formatWalletChips(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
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
