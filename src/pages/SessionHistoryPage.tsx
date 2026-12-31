import { cutFixed } from '../utils/format';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SESSION HISTORY PAGE — Past session analytics with P&L charts
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Improvements:
 *  - retryFetch: exponential backoff on transient failures
 *  - SWR cache: show cached sessions instantly, refresh in background
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { playerDisplayName } from '../utils/playerDisplayName';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { masterBus } from '../core/MasterBus';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useToast } from '../components/common/Toast';
import { retryFetch } from '../utils/retryFetch';
import { exportToCSV } from '../lib/export';
import './SessionHistoryPage.css';
import { ArenaReadings } from '../components/ops/ArenaOps';

import { useIsMounted } from '../hooks/useIsMounted';
import { reportError } from '../utils/errorReporter';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';

interface SessionRecord {
  id: string;
  table_id: string;
  user_id: string;
  session_start: string;
  session_end: string;
  initial_stack: number;
  final_stack: number;
  buy_in_total: number;
  hands_played: number;
  hands_won: number;
  vpip_percent: number;
  pfr_percent: number;
  profit_loss: number;
  big_blind: number;
  bb_won: number;
  rebuys: number;
  biggest_pot: number;
  trajectory: [number, number][];
}

// ── SWR Cache helpers ──
const SH_CACHE_PREFIX = 'sh_cache_';
function getCachedSH(userId: string, filter: string) {
  try {
    const raw = sessionStorage.getItem(SH_CACHE_PREFIX + userId + '_' + filter);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function setCachedSH(userId: string, filter: string, data: any) {
  try {
    sessionStorage.setItem(SH_CACHE_PREFIX + userId + '_' + filter, JSON.stringify(data));
  } catch {
    /* quota */
  }
}

export default function SessionHistoryPage() {
  const [expandedSession, setExpandedSession] = useState<string | null>(null);
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const { user } = useAuthUser();
  const toast = useToast();
  const [sessionRead, setSessionRead] = useState<{ key: string; data: SessionRecord[] }>({
    key: '',
    data: [],
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [timeFilter, setTimeFilter] = usePlayerPreference<'7d' | '30d' | '90d' | 'all'>(
    'SessionHistoryPage:timeFilter',
    '30d'
  );
  const isMounted = useIsMounted();
  const hasDataRef = useRef(false);
  const scopeKey = `${user?.id ?? ''}:${timeFilter}`;
  const scopeRef = useRef(scopeKey);
  const requestSequence = useRef(0);
  const loadingRef = useRef<{ key: string; sequence: number } | null>(null);
  if (scopeRef.current !== scopeKey) {
    scopeRef.current = scopeKey;
    requestSequence.current += 1;
    loadingRef.current = null;
  }
  const loaded = sessionRead.key === scopeKey ? sessionRead.data : [];
  // The API returns at most 100 rows. These calendar filters narrow that
  // same snapshot for the summary, the rows and the CSV export together.
  const invalidDates = Boolean(fromDay && toDay && fromDay > toDay);
  const since = fromDay ? new Date(fromDay + 'T00:00:00').getTime() : -Infinity;
  const before = toDay ? new Date(toDay + 'T00:00:00') : null;
  if (before) before.setDate(before.getDate() + 1);
  const sessions =
    fromDay || toDay
      ? loaded.filter((row) => {
          const when = new Date(row.session_end || row.session_start).getTime();
          return when >= since && (!before || when < before.getTime());
        })
      : loaded;
  useEffect(() => {
    setFromDay('');
    setToDay('');
    setExpandedSession(null);
  }, [user?.id]);

  // SWR: show cached sessions instantly on mount
  useEffect(() => {
    setLoadError(null);
    if (!user?.id) {
      hasDataRef.current = false;
      setSessionRead({ key: scopeKey, data: [] });
      setLoading(false);
      return;
    }
    const cached = getCachedSH(user.id, timeFilter);
    if (cached && cached.length > 0) {
      setSessionRead({ key: scopeKey, data: cached });
      hasDataRef.current = true;
      setLoading(false);
    } else {
      hasDataRef.current = false;
      setSessionRead({ key: scopeKey, data: [] });
      setLoading(true);
    }
  }, [user?.id, timeFilter, scopeKey]);

  const loadSessions = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!user?.id) return;
      if (scopeRef.current !== scopeKey || loadingRef.current?.key === scopeKey) return;
      const isSilent = options?.silent === true && hasDataRef.current;
      const sequence = ++requestSequence.current;
      loadingRef.current = { key: scopeKey, sequence };
      const isCurrent = () =>
        isMounted.current && scopeRef.current === scopeKey && requestSequence.current === sequence;
      if (!isSilent) {
        setLoadError(null);
        if (!hasDataRef.current) setLoading(true);
      }
      try {
        let query = supabase
          .from('session_history')
          .select(
            'id, table_id, user_id, session_start, session_end, initial_stack, final_stack, buy_in_total, hands_played, hands_won, vpip_percent, pfr_percent, profit_loss, big_blind, bb_won, rebuys, biggest_pot, trajectory'
          )
          .eq('user_id', user.id)
          .order('session_end', { ascending: false })
          .limit(100);

        if (timeFilter === '7d') {
          const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
          query = query.gte('session_end', cutoff);
        } else if (timeFilter === '30d' || timeFilter === '90d') {
          const cutoff = new Date(
            Date.now() - (timeFilter === '30d' ? 30 : 90) * 86400000
          ).toISOString();
          query = query.gte('session_end', cutoff);
        }

        const { data, error } = await retryFetch(() => query.then((r) => r), {
          maxRetries: 2,
          isMountedRef: isMounted,
        });
        if (error) throw error;
        if (!isCurrent()) return;
        const fetched = data || [];
        setSessionRead({ key: scopeKey, data: fetched });
        hasDataRef.current = true;
        setLoadError(null);
        setCachedSH(user.id, timeFilter, fetched);
      } catch (err) {
        if (!isCurrent()) return;
        reportError(err, 'SessionHistoryPage.Load_failed');
        if (!isSilent) {
          setLoadError('Could Not Load Session History.');
          toast.error('Failed to load session history');
        }
      } finally {
        if (loadingRef.current?.sequence === sequence) loadingRef.current = null;
        if (isCurrent()) setLoading(false);
      }
    },
    [user?.id, timeFilter, scopeKey]
  );

  useEffect(() => {
    if (!user?.id) return;
    void loadSessions();
  }, [user?.id, timeFilter, loadSessions]);

  // Auto-refresh on tab return
  useVisibilityRefresh(() => loadSessions({ silent: true }));

  const handleSessionInsert = useCallback(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void loadSessions({ silent: true });
  }, [loadSessions]);

  useMasterBusChannel({
    channelName: user?.id ? `session-history-${user.id}` : null,
    table: 'session_history',
    filter: user?.id ? `user_id=eq.${user.id}` : null,
    event: 'INSERT',
    onPayload: handleSessionInsert,
    enabled: !!user?.id,
  });

  // Bus listener: refresh when a session ends or balance changes while tab is visible
  useEffect(() => {
    if (!user?.id) return;
    const onVisibleRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadSessions({ silent: true });
    };
    const unsubs = [
      masterBus.subscribeDebounced('SESSION_ENDED', onVisibleRefresh, 500),
      masterBus.subscribeDebounced('BALANCE_UPDATED', onVisibleRefresh, 2000),
    ];
    return () => {
      unsubs.forEach((u) => u());
    };
  }, [user?.id, loadSessions]);

  // Aggregate stats
  const totalPL = sessions.reduce((sum, s) => sum + (s.profit_loss || 0), 0);
  const totalHands = sessions.reduce((sum, s) => sum + (s.hands_played || 0), 0);
  const totalSessions = sessions.length;
  const avgVPIP =
    totalSessions > 0
      ? sessions.reduce((sum, s) => sum + (s.vpip_percent || 0), 0) / totalSessions
      : 0;
  const avgPFR =
    totalSessions > 0
      ? sessions.reduce((sum, s) => sum + (s.pfr_percent || 0), 0) / totalSessions
      : 0;
  const winRate =
    totalSessions > 0
      ? (sessions.filter((s) => (s.profit_loss || 0) > 0).length / totalSessions) * 100
      : 0;

  const formatDuration = (start: string, end: string): string => {
    const ms = new Date(end).getTime() - new Date(start).getTime();
    const mins = Math.floor(ms / 60000);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  };

  const formatDate = (date: string): string => {
    return new Date(date).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  // Mini sparkline SVG for each session row
  const renderMiniSparkline = (trajectory: [number, number][] | undefined, profitLoss: number) => {
    if (!trajectory || trajectory.length < 2) return null;
    const values = trajectory.map((t) => t[1]);
    const baseline = values[0];
    const plValues = values.map((v) => v - baseline);
    const min = Math.min(...plValues);
    const max = Math.max(...plValues);
    const range = max - min || 1;
    const W = 80;
    const H = 24;
    const points = plValues.map((v, i) => {
      const x = (i / (plValues.length - 1)) * W;
      const y = H - ((v - min) / range) * H;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const color = profitLoss >= 0 ? '#22c55e' : '#ef4444';
    return (
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ flexShrink: 0 }}>
        <polyline
          points={points.join(' ')}
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  };

  const displayResult = (result: number) =>
    `${result >= 0 ? '+' : ''}${result.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
  const pending = loading || (!!loadError && !loaded.length) || invalidDates;
  return (
    <div className="session-ledger-page arena-workspace" data-lobby-view="cards">
      <ArenaWorkspaceHeader
        area="stats"
        title="Session Ledger"
        context="Player Stats"
        subtitle={
          <>
            <span>{playerDisplayName(user)}</span>
            <span>Session History</span>
          </>
        }
        summary="Review up to 100 recent sessions. Date filters narrow the loaded sessions and the CSV export."
      />
      <ArenaReadings
        label="Selected Period"
        busy={loading}
        className="sh-totals"
        readings={[
          { id: 'sessions', label: 'Sessions', value: pending ? '-' : totalSessions, tone: 'live' },
          { id: 'hands', label: 'Hands', value: pending ? '-' : totalHands.toLocaleString() },
          {
            id: 'net',
            label: 'Net Chips',
            value: pending ? '-' : displayResult(totalPL),
            tone: totalPL < 0 ? 'danger' : undefined,
          },
        ]}
      />
      <div className="arena-switch" role="group" aria-label="Session Period">
        {(['7d', '30d', '90d', 'all'] as const).map((f) => (
          <button
            type="button"
            key={f}
            aria-pressed={timeFilter === f}
            onClick={() => {
              setFromDay('');
              setToDay('');
              setExpandedSession(null);
              setTimeFilter(f);
            }}
          >
            {f === 'all' ? 'All Time' : `${f.slice(0, -1)} Days`}
          </button>
        ))}
      </div>
      <h2 className="arena-section-title">
        Cash Sessions<small>Net Chips</small>
      </h2>
      {loadError && (
        <div className="sh-empty" role="alert">
          <p>{loadError}</p>
          <button type="button" onClick={() => void loadSessions()}>
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <p role="status">Loading Sessions...</p>
      ) : invalidDates ? (
        <p role="alert">End Date Must Not Precede Start Date.</p>
      ) : loadError && !loaded.length ? null : !sessions.length ? (
        <p className="sh-empty">
          {loaded.length
            ? 'No Sessions Within These Dates.'
            : 'No Sessions Found. Play Some Hands To See Your History!'}
        </p>
      ) : (
        <div className="lobby-rows">
          {sessions.map((session) => {
            const open = expandedSession === session.id;
            const result = session.profit_loss || 0;
            return (
              <button
                key={session.id}
                className="lobby-row"
                type="button"
                aria-expanded={open}
                onClick={() => setExpandedSession(open ? null : session.id)}
              >
                <strong>{formatDate(session.session_end || session.session_start)}</strong>
                <span>
                  <span>{session.hands_played} Hands</span> ·{' '}
                  {session.big_blind ? `${session.big_blind / 2}/${session.big_blind}` : '-'} ·{' '}
                  {formatDuration(session.session_start, session.session_end)}
                </span>
                <b className={result >= 0 ? 'sh-win' : 'sh-loss'}>{displayResult(result)}</b>
                {open && (
                  <span className="sh-session-details">
                    <span>
                      Buy-In {session.initial_stack?.toLocaleString()} · Cash-Out{' '}
                      {session.final_stack?.toLocaleString()}
                    </span>
                    <span>
                      VPIP {session.vpip_percent ?? '-'}% · PFR {session.pfr_percent ?? '-'}%
                    </span>
                    {renderMiniSparkline(session.trajectory, result)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <section className="arena-case sh-filter-bar">
        <h2 className="arena-section-title">
          Session Filters<small>Last 100 Sessions</small>
        </h2>
        <div className="sh-dates">
          <label>
            Start Date
            <input
              type="date"
              value={fromDay}
              max={toDay || undefined}
              onChange={(event) => setFromDay(event.target.value)}
            />
          </label>
          <label>
            End Date
            <input
              type="date"
              value={toDay}
              min={fromDay || undefined}
              onChange={(event) => setToDay(event.target.value)}
            />
          </label>
        </div>
        <div className="arena-switch">
          <button
            type="button"
            disabled={!fromDay && !toDay}
            onClick={() => {
              setFromDay('');
              setToDay('');
            }}
          >
            Clear Dates
          </button>
          {sessions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                try {
                  exportToCSV(sessions, `session_history_${timeFilter}.csv`, [
                    { key: 'session_start', label: 'Start' },
                    { key: 'session_end', label: 'End' },
                    { key: 'hands_played', label: 'Hands' },
                    { key: 'initial_stack', label: 'Buy-In' },
                    { key: 'final_stack', label: 'Cash-Out' },
                    { key: 'profit_loss', label: 'P/L' },
                    { key: 'bb_won', label: 'BB Won' },
                    { key: 'vpip_percent', label: 'VPIP %' },
                    { key: 'pfr_percent', label: 'PFR %' },
                    { key: 'biggest_pot', label: 'Biggest Pot' },
                    { key: 'rebuys', label: 'Rebuys' },
                  ]);
                  toast.success('Sessions exported!');
                } catch (e) {
                  reportError(e, 'SessionHistoryPage');
                  toast.error('Failed to export sessions.');
                }
              }}
            >
              Export CSV
            </button>
          )}
        </div>
      </section>
      {sessions.length > 0 && (
        <ArenaReadings
          label="Loaded Performance"
          className="sh-totals"
          readings={[
            { id: 'win', label: 'Win Rate', value: `${winRate.toFixed(0)}%` },
            { id: 'vpip', label: 'Avg VPIP', value: `${cutFixed(avgVPIP, 1)}%` },
            { id: 'pfr', label: 'Avg PFR', value: `${cutFixed(avgPFR, 1)}%` },
          ]}
        />
      )}
    </div>
  );
}
