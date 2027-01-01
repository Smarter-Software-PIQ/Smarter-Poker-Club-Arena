/**
 * ===========================================================================
 *  OPERATOR PROMO & CASH-OUT HEALTH SUMMARY CARD (PHASE 2 TRACK B)
 * ===========================================================================
 *
 * Overview of open promo grants, locked principal, locked promo profit,
 * what the next payout date may cost (each player opens the per-player forensic
 * drawer), Promo ROI breakdown by source bucket, one-click Audit CSV export,
 * promo cashouts due on the payout day, and pending cashouts for Club Staff &
 * Union Operators. Figures leave horses out, and no text here may say so: the
 * word "Human" never reaches the reader. #SmarterDesign: chrome readouts and ledger rows.
 */
import { ClubPromoDashboard } from './ClubPromoDashboard';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { chipCents } from '../../utils/cashierAmount';
import { formatWalletChips } from '../../utils/format';
import {
  fetchPromoOperatorHealth,
  type PromoOperatorHealthSummary,
} from '../../lib/clubMinCashout';
import {
  formatAuditExportCsv,
  readPromoAuditExport,
  readPromoCashoutsDue,
  readPromoPayoutForecast,
  readPromoRoiSummary,
  readPromoWhoDeposits,
  triggerCsvDownload,
  type PromoCashoutsDue,
  type PromoPayoutForecast,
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

const askDay = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    timeZone: 'America/Chicago',
    month: 'long',
    day: 'numeric',
  });

const ROI_BUCKET_LABELS: Readonly<Record<PromoRoiBucketKey, string>> = {
  freeroll: 'Freeroll',
  leaderboard: 'Leaderboard',
  wheel_arcade: 'Wheel / Arcade',
  promo_ticket: 'Promo Ticket',
  club_union_promo: 'Club / Union Promo',
  agent_promo: 'Agent Promo',
};

export default function OperatorPromoHealthCard(props: {
  scopeType: 'club' | 'union';
  scopeId: string | null;
  title?: string;
}) {
  return (
    <OperatorPromoHealthBody key={JSON.stringify([props.scopeType, props.scopeId])} {...props} />
  );
}
function OperatorPromoHealthBody({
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
  const [forecast, setForecast] = useState<PromoPayoutForecast | null>(null);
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
    if (scopeType !== 'club' || !scopeId) return;
    // Each part stands on its own: one that cannot be read never hides the other.
    void readPromoPayoutForecast(scopeId).then(setForecast);
    setDue(await readPromoCashoutsDue(scopeId));
  }, [scopeType, scopeId]);

  useEffect(() => {
    roiGeneration.current += 1;
    setDue(null);
    setForecast(null);
    setQueueOpen(false);
    setRoiDays(30);
    setSummary(null);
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
      void readPromoPayoutForecast(scopeId).then((next) => {
        if (!cancelled) setForecast(next);
      });
      const waiting = await readPromoCashoutsDue(scopeId);
      if (!cancelled) setDue(waiting);
    })();
    return () => {
      cancelled = true;
    };
  }, [scopeType, scopeId]);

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
  const mostOwed = forecast ? forecast.askedTotal + forecast.couldTotal : 0;
  const shortBy = forecast ? chipCents(mostOwed - forecast.feesPaid) : 0;
  const feesCover = forecast !== null && mostOwed > 0 && forecast.feesPaid >= mostOwed;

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

      {!isUnion && <ClubPromoDashboard clubId={scopeId} />}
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

      {forecast && (
        <div className="promo-health__section" data-testid="promo-payout-forecast">
          <h4>
            Next Promo Payout
            <small>{payoutDate(forecast.payoutOpensAt)}</small>
          </h4>
          <div className="promo-health__meters">
            <div className="arena-meter" data-testid="promo-forecast-asked">
              <span className="promo-health__label">Already Asked For</span>
              <strong>{formatWalletChips(forecast.askedTotal)}</strong>
              <small>
                {forecast.askedCount} {forecast.askedCount === 1 ? 'Player' : 'Players'}, Chips Held
              </small>
            </div>
            <div className="arena-meter" data-testid="promo-forecast-could">
              <span className="promo-health__label">Could Still Be Asked For</span>
              <strong>{formatWalletChips(forecast.couldTotal)}</strong>
              <small>
                {forecast.couldCount} {forecast.couldCount === 1 ? 'Player' : 'Players'}, If They
                Stopped Playing Now
              </small>
            </div>
            <div className="arena-meter" data-testid="promo-forecast-fees">
              <span className="promo-health__label">Fees These Players Paid</span>
              <strong data-tone={feesCover ? 'live' : undefined}>
                {formatWalletChips(forecast.feesPaid)}
              </strong>
              <small>
                {mostOwed === 0
                  ? 'Nothing Is Owed Yet'
                  : feesCover
                    ? 'Covers The Whole Payout'
                    : `${formatWalletChips(shortBy)} Less Than The Most You Could Owe`}
              </small>
            </div>
          </div>
          {mostOwed === 0 && <p>No Player Can Cash Out Promo Chips On This Date Yet.</p>}
          {forecast.couldAsk.map((player) => (
            <button
              key={player.playerId}
              type="button"
              className="arena-ledger-row promo-health__row"
              data-testid={`promo-forecast-row-${player.playerId}`}
              onClick={() =>
                scopeId && setForensicTarget({ clubId: scopeId, userId: player.playerId })
              }
            >
              <span>
                <strong>{player.playerName}</strong>
                <small>Paid {formatWalletChips(player.feesPaid)} In Fees</small>
              </span>
              <span className="promo-health__figure">
                <strong>{formatWalletChips(player.amount)} Chips</strong>
                <small>
                  {player.canAskFrom ? `Can Ask From ${askDay(player.canAskFrom)}` : 'Can Ask Now'}
                </small>
              </span>
            </button>
          ))}
          {forecast.blockedCount > 0 && (
            <p data-testid="promo-forecast-blocked">
              {forecast.blockedCount} More{' '}
              {forecast.blockedCount === 1 ? 'Player Holds' : 'Players Hold'}{' '}
              {formatWalletChips(forecast.blockedTotal)} Chips They Cannot Ask For Until Their Promo
              Fees Are Paid.
            </p>
          )}
          {forecast.couldCount > forecast.couldAsk.length && (
            <p>
              Showing The Largest {forecast.couldAsk.length} Of {forecast.couldCount} Players.
            </p>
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
                      <small>Never Played, Given Up Or Taken Back</small>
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
                        ['Can Be Cashed Out', row.unlocked],
                        ['Went Back', row.expiredReclaimed],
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
