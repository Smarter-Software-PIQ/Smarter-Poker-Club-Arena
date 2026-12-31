/**
 *  RAKEBACK PAGE — Player Rakeback Dashboard with Charts
 */

import { cutFixed } from '../utils/format';
import { KINGS_CLUB_UUID } from '../lib/constants';
import KingsWeeklyRakeback from './KingsWeeklyRakeback';
import MeetingToTalk from './MeetingToTalk';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { playerDisplayName } from '../utils/playerDisplayName';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { requestPushNudge } from '../lib/pushNudgePolicy';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { mediaUrl } from '../utils/mediaBase';
import lounge from '../components/lobby/console-art/vegas-lounge.webp';
import chips from '../components/lobby/console-art/chips.webp';
import '../styles/vipRewards.css';
import './RakebackPage.css';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import PageSkeleton from '../components/common/PageSkeleton';
import spadeChip from '../components/lobby/console-art/cash-spade.webp';
import { reportError } from '../utils/errorReporter';
import { ErrorState } from '../components/common/EmptyState';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import {
  getRakebackReadiness,
  nextRakebackBoundary,
  rakebackAccountingDay,
} from '../utils/rakebackReadiness';
import { usePageTitle } from '../hooks/usePageTitle';
import { readClubContextParam } from '../utils/clubScopedPath';
import { resolvePageClubId } from '../utils/resolvePageClubId';

// Periods are accounting calendar dates. Localizing a UTC midnight directly
// displays the previous day to players west of Greenwich.
function formatDate(day: string) {
  return new Date(day).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
interface RakebackPeriod {
  id: string;
  club_id: string;
  period_start: string;
  period_end: string;
  rake_generated: number;
  rakeback_rate: number | null;
  rakeback_earned: number;
  status: 'pending' | 'paid';
}

const PERIOD_COLUMNS =
  'id, user_id, club_id, period_start, period_end, rake_generated, rakeback_rate, rakeback_earned, status';

function rateLabel(rate: number | null | undefined) {
  return typeof rate === 'number' && Number.isFinite(rate)
    ? `${cutFixed(rate * 100, 1)}%`
    : 'Unavailable';
}

export default function RakebackPage() {
  usePageTitle('Rakeback');
  const [historyFirst, setHistoryFirst] = useState(false);
  useVisibilityRefresh(() => loadRakebackData());
  const { user } = useAuthUser();
  const toast = useToast();
  // The club the link named. Its rakeback only; with no club named, every club.
  const { search } = useLocation();
  const clubParam = readClubContextParam(search);
  const meeting = new URLSearchParams(search).get('meeting') === '1';
  const [programClub, setProgramClub] = useState<string | null>(null);

  const [loadedPeriods, setPeriods] = useState<RakebackPeriod[]>([]);
  const [readyPeriod, setReadyPeriod] = useState<RakebackPeriod | null>(null);
  const [dataEpoch, setDataEpoch] = useState<number | null>(null);
  const [readinessAt, setReadinessAt] = useState(Date.now);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const scopeRef = useRef({ userId: user?.id, clubParam, epoch: 0 });
  // Invalidate old continuations immediately when the rendered account or club changes.
  if (scopeRef.current.userId !== user?.id || scopeRef.current.clubParam !== clubParam) {
    scopeRef.current = { userId: user?.id, clubParam, epoch: scopeRef.current.epoch + 1 };
  }
  const loadRakebackDataRef = useRef<(options?: { silent?: boolean }) => void>(() => {});
  const loadingRef = useRef(false);
  const reloadQueuedRef = useRef(false);
  const ownsData = dataEpoch === scopeRef.current.epoch && !!user?.id;
  const ownsDataRef = useRef(ownsData);
  ownsDataRef.current = ownsData;
  const periods = useMemo(() => (ownsData ? loadedPeriods : []), [ownsData, loadedPeriods]);
  const discoveredPeriods = useMemo(
    () => (ownsData && readyPeriod ? [readyPeriod] : []),
    [ownsData, readyPeriod]
  );
  const totalEarned = periods.reduce((sum, p) => sum + (Number(p.rakeback_earned) || 0), 0);
  // A paid period is a rakeback receipt the player is looking at: the moment
  // a notification for the next one is obviously useful. The prompt host
  // decides whether an ask is allowed, and never nudges the owner for
  // receipts (his accounting copies route to Production Alerts).
  const hasRakebackReceipt = periods.some(
    (p) => p.status === 'paid' && (Number(p.rakeback_earned) || 0) > 0
  );
  useEffect(() => {
    if (hasRakebackReceipt) requestPushNudge('rakeback_receipt');
  }, [hasRakebackReceipt]);
  const currentRate = periods[0]?.rakeback_rate;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeRef.current.epoch += 1;
      reloadQueuedRef.current = false;
    };
  }, []);

  const loadRakebackData = async (options?: { silent?: boolean }) => {
    const { userId, clubParam: scopedClub, epoch } = scopeRef.current;
    if (!userId || !mountedRef.current) return;
    if (loadingRef.current) {
      reloadQueuedRef.current = true;
      return;
    }
    const isSilent = options?.silent === true && ownsDataRef.current;
    const ownsRequest = () => mountedRef.current && scopeRef.current.epoch === epoch;
    loadingRef.current = true;
    if (!isSilent) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      // The book is a Pacific calendar; a UTC date opens the window early.
      const accountingToday = rakebackAccountingDay(Date.now());
      const clubId = scopedClub
        ? await resolvePageClubId({ routeClubId: scopedClub, allowFallback: false })
        : null;
      if (!ownsRequest()) return;
      // Never widen to every club because the named one could not be found.
      if (scopedClub && !clubId) throw new Error('Rakeback club could not be resolved');
      const ownPeriods = () => {
        const query = supabase
          .from('rakeback_periods')
          .select(PERIOD_COLUMNS)
          .eq('user_id', userId);
        return clubId ? query.eq('club_id', clubId) : query;
      };
      const [history, eligible] = await Promise.all([
        ownPeriods().order('period_start', { ascending: false }).limit(12),
        ownPeriods()
          .eq('status', 'pending')
          .gt('rakeback_earned', 0)
          .lt('period_end', accountingToday)
          .not('club_id', 'is', null)
          .order('period_start', { ascending: false })
          .limit(1),
      ]);
      if (!ownsRequest()) return;
      if (history.error) throw history.error;
      if (eligible.error) throw eligible.error;
      setProgramClub(clubId ?? null);
      setPeriods(history.data || []);
      setReadyPeriod(eligible.data?.[0] || null);
      setDataEpoch(epoch);
      setLoadError(null);
      setReadinessAt(Date.now());
    } catch (error) {
      if (ownsRequest() && !reloadQueuedRef.current) {
        reportError(error, 'RakebackPage.Failed_to_load_rakeback');
        if (!isSilent) {
          setLoadError('Rakeback Data Could Not Be Refreshed. Please Try Again.');
          toast.error('Failed To Load Rakeback Data.');
        }
      }
    } finally {
      loadingRef.current = false;
      if (reloadQueuedRef.current && mountedRef.current && scopeRef.current.userId) {
        reloadQueuedRef.current = false;
        loadRakebackDataRef.current({ silent: true });
      } else if (ownsRequest()) {
        setLoading(false);
      }
    }
  };
  loadRakebackDataRef.current = loadRakebackData;

  useEffect(() => {
    setPeriods([]);
    setReadyPeriod(null);
    setDataEpoch(null);
    setLoadError(null);
    setReadinessAt(Date.now());
    if (user?.id) loadRakebackDataRef.current();
    else {
      reloadQueuedRef.current = false;
      setLoading(false);
    }
  }, [user?.id, clubParam]);

  // public.rakeback_periods is excluded from supabase_realtime (20260919141903);
  // live refreshes arrive via BALANCE_UPDATED on MasterBus and visibility refresh.

  // Bus listeners: reload when balance changes or settlements complete (visible tab only)
  useEffect(() => {
    if (!user?.id) return;
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        loadRakebackDataRef.current({ silent: true });
      },
      500
    );
    return () => {
      unsubBalance();
    };
  }, [user?.id]);

  // Chart data (reversed for chronological order)
  const chartData = useMemo(() => {
    return [...periods]
      .reverse()
      .slice(-6)
      .map((p) => ({
        period: formatDate(p.period_start),
        earned: p.rakeback_earned,
        rake: p.rake_generated,
      }));
  }, [periods]);

  const recentReadiness = useMemo(
    () => getRakebackReadiness(periods, readinessAt),
    [periods, readinessAt]
  );
  // The discovered club is read for its AMOUNT only. Nothing on this surface
  // targets a club for a write any more.
  const { readyAmount } = useMemo(
    () => getRakebackReadiness(discoveredPeriods, readinessAt),
    [discoveredPeriods, readinessAt]
  );
  const pendingAmount = recentReadiness.readyAmount + recentReadiness.pendingAmount;
  const readyPeriodIds = recentReadiness.readyPeriodIds;

  // Always rediscover at the Pacific accounting midnight, including eligible
  // clubs outside the recent history. UTC midnight is 7 hours early (8 in PST)
  // and would show a week as closed before its book closed.
  useEffect(() => {
    if (!user?.id) return;
    const boundary = nextRakebackBoundary(Date.now());
    if (boundary === null) return;
    const timer = setTimeout(
      () => {
        setReadinessAt(Date.now());
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          loadRakebackDataRef.current({ silent: true });
        }
      },
      Math.max(0, boundary - Date.now())
    );
    return () => clearTimeout(timer);
  }, [readinessAt, user?.id]);

  // NO CLAIM ACTION LIVES HERE (2026-09-20).
  //
  // fn_claim_rakeback was retired by the weekly accounting cutover: it derives
  // no payout any more and unconditionally answers
  // {success:false, code:'automatic_weekly_settlement'}. The page kept calling
  // it, so every eligible player who pressed the green button was told their
  // rakeback had failed - the database was right and the interface was not.
  // fn_process_weekly_accounting is the single authority and it runs every
  // Monday at 04:00 America/Chicago. This surface therefore REPORTS: what has
  // closed, what is still open, and when the run will settle it. Restoring a
  // claim button here needs a paying server authority first, not a retry.
  return (
    <div className="rakeback-workspace arena-workspace vip-rewards">
      <ArenaWorkspaceHeader
        area="finance"
        panoramaSrc={lounge}
        emblem={<img src={mediaUrl('assets/promotions/promo-icon-rakeback-v1.webp')} alt="" />}
        context={playerDisplayName(user)}
        subtitle={
          <>
            <span>Weekly Settlement</span> ·<span>{clubParam ? 'This Club' : 'All Clubs'}</span>
          </>
        }
        title="Rakeback"
        summary="See The Value Returning From Completed Play And Inspect Every Earning Period. Rakeback Is Settled Automatically Every Monday At 4:00 AM Central Time."
        steps={[
          {
            title: 'How Rakeback Works',
            body: 'You Earn Back A Percentage Of The Rake You Generate At The Tables. The Applicable Rate Is Shown For Each Earning Period.',
          },
          {
            title: 'When It Pays',
            body: 'Earning Periods Close At Midnight Pacific Time After Their End Date. Rakeback Is Settled Automatically Every Monday At 4:00 AM Central Time, And Every Transfer Is Recorded In Your Invoices.',
          },
          {
            title: 'Recent History',
            body: 'Every Earning Period, Its Rate And What It Paid.',
            target: '.rakeback-history',
          },
        ]}
      />
      {ownsData &&
        user?.id &&
        programClub === KINGS_CLUB_UUID &&
        (meeting ? (
          <MeetingToTalk key={user.id} userId={user.id} />
        ) : (
          <KingsWeeklyRakeback key={user.id} userId={user.id} />
        ))}
      <div
        className="rb-results"
        role="group"
        aria-label="Rakeback Engine Live Summary"
        data-first={historyFirst ? 'history' : 'earnings'}
      >
        <section className="vip-hero">
          <img src={mediaUrl('assets/promotions/promo-banner-weekly-rakeback-v1.webp')} alt="" />
          <div className="rb-feature">
            <h2>Recent Earnings</h2>
            {periods.length > 0 && (
              <span>
                {periods.length} Recent Period{periods.length === 1 ? '' : 's'}
              </span>
            )}
            <span>
              <strong>{loading || loadError ? '-' : totalEarned.toLocaleString()}</strong>{' '}
              <small>Chips</small>
            </span>
            {periods[0] && (
              <span>
                {formatDate(periods[0].period_start)} To {formatDate(periods[0].period_end)} · Rate{' '}
                {rateLabel(currentRate)}
              </span>
            )}
          </div>
        </section>
        <div className="vip-tabs" role="group" aria-label="Rakeback View">
          <button
            className="vip-control"
            type="button"
            aria-pressed={!historyFirst}
            onClick={() => setHistoryFirst(false)}
          >
            Earnings
          </button>
          <button
            className="vip-control"
            type="button"
            aria-pressed={historyFirst}
            onClick={() => setHistoryFirst(true)}
          >
            History
          </button>
        </div>
        <section className="rakeback-history vip-panel">
          <h2 className="arena-section-title">
            Earnings History<small>Chips</small>
          </h2>
          {loading ? (
            <div className="loading-state">
              <PageSkeleton variant="financial" />
            </div>
          ) : loadError ? (
            <ErrorState message={loadError} onRetry={() => void loadRakebackData()} />
          ) : periods.length === 0 ? (
            <div className="empty-state">
              <p>
                {programClub === KINGS_CLUB_UUID
                  ? 'No Rakeback History Yet. Weekly Earnings Will Appear Here.'
                  : 'No Rakeback History Yet. Play Some Hands To Earn Rakeback!'}
              </p>
            </div>
          ) : (
            <div className="periods-list">
              {periods.map((period) => (
                <div key={period.id} className="period-row vip-row">
                  <strong>
                    {formatDate(period.period_start)} To {formatDate(period.period_end)}
                  </strong>
                  <span>
                    Rate {rateLabel(period.rakeback_rate)} · Rake{' '}
                    {(period.rake_generated || 0).toLocaleString()}
                  </span>
                  <b className="period-earned">
                    <span className={`amount ${period.status}`}>
                      {(period.rakeback_earned || 0).toLocaleString()}
                    </span>
                    <span className={`status ${period.status}`}>
                      {period.status === 'paid'
                        ? 'Paid'
                        : readyPeriodIds.has(period.id)
                          ? 'Ready To Settle'
                          : 'Pending'}
                    </span>
                  </b>
                </div>
              ))}
            </div>
          )}
        </section>
        <dl className="rb-meters">
          <div className="vip-panel">
            <dt>
              <img src={spadeChip} alt="" />
              Latest Period Rate
            </dt>
            <dd>{rateLabel(currentRate)}</dd>
          </div>
          <div className="vip-panel">
            <dt>
              <img src={chips} alt="" />
              Next Ready Period
            </dt>
            <dd>{readyAmount.toLocaleString()}</dd>
          </div>
        </dl>
        <div className="rakeback-settlement-note vip-panel">
          <p>Recent Pending Earnings: {pendingAmount.toLocaleString()}</p>
          <p>Estimate For One Period. The Automatic Run May Settle More Periods.</p>
          <p>Settled Automatically Every Monday At 4:00 AM Central Time.</p>
        </div>
      </div>
      {/* Rakeback Chart */}
      {chartData.length > 0 && (
        <div className="rakeback-chart vip-panel">
          <h2 className="arena-section-title">Earnings By Period</h2>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.1)" />
              <XAxis dataKey="period" stroke="var(--text-secondary)" fontSize={12} />
              <YAxis stroke="var(--text-secondary)" fontSize={12} tickFormatter={(v) => `${v}`} />
              <Tooltip
                contentStyle={{
                  background: 'var(--bg-secondary)',
                  border: 'none',
                  borderRadius: '8px',
                }}
                formatter={(value) => [`${Number(value || 0).toLocaleString()}`, 'Rakeback']}
              />
              <Bar dataKey="earned" fill="var(--realism-cyan, #00d4ff)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
