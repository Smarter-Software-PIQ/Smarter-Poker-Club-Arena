import membershipObsidianSpade from '../../components/lobby/console-art/membership-obsidian-spade.webp';
import vegasStrip from '../../components/lobby/console-art/vegas-strip.webp';
import vegasFountains from '../../components/lobby/console-art/vegas-fountains.webp';
import vegasSuite from '../../components/lobby/console-art/vegas-suite.webp';
import vegasLounge from '../../components/lobby/console-art/vegas-lounge.webp';
import sitBlue from '../../components/lobby/console-art/sit-blue.webp';
import sitGreen from '../../components/lobby/console-art/sit-green.webp';
import { pokerSpinSceneForGame } from '../../components/lobby/pokerSpinScene';
import satelliteSky from '../../components/lobby/console-art/satellite-sky.webp';
import cashBolt from '../../components/lobby/console-art/cash-bolt.webp';
import cashSpade from '../../components/lobby/console-art/cash-spade.webp';
import sitChip from '../../components/lobby/console-art/sit-chip.webp';
import spinChip from '../../components/lobby/console-art/spin-chip.webp';
import satelliteChip from '../../components/lobby/console-art/satellite-chip.webp';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import ClubDashboardAvatar from '../../components/club/ClubDashboardAvatar';
import { clubDataRequestedRangeError } from '../../lib/clubDataRange';
import ClubDataSourceDetails, {
  type ClubDataSourceRow,
} from '../../components/club/ClubDataSourceDetails';
import { useClubDataFilters, clubDataContextQuery } from '../../hooks/useClubDataFilters';
/**
 * CLUB DATA (the owner's everyday screen)
 * ============================================================================
 * Dan 2026-10-14: "THE DATA PAGE IS NOT ACCURATE, AND THE UI NEEDS TO BE
 * IMPROVED TO BE MORE 'POKER BROS' STYLE AND SIMPLICITY. MAKE SURE THAT ALL
 * THE DATA IS REAL TIME ACCURATE DATA."
 *
 * One screen, one read: ca_club_data_screen. It answers what the club has
 * generated in the window - games, total winnings, MTT winnings, fee - and
 * one row per game, all under the same filters.
 *
 * Why the numbers are live (migration 20261015100638): cash rake and cash
 * buy-ins / cash-outs are now written to club_table_daily by the same insert
 * triggers that already fed tournaments, in the transaction that moves the
 * money. Nothing waits for an hourly rebuild. A seated player's stack counts
 * toward winnings, so chips on the felt no longer read as a loss.
 *
 * The page re-reads every 15 seconds on the 1 Day view (60 seconds on the
 * longer windows, which cost the database more), and immediately when the
 * tab comes back into view. A read that fails keeps the last good figures on
 * screen and says so; it never paints zeros.
 *
 * THE DAY (stage 2 reader contract, 2026-11-15). For a Midway Union member
 * club, or the union itself, a day is the union invoice's ACCOUNTING day,
 * midnight to midnight America/Los_Angeles, including daylight-saving
 * boundaries, and every figure comes from the invoice's own accounting
 * records: Fee is the rake credited to the club, Total Winnings the players'
 * accounting result. Standalone and pre-union net-flow reports also use Pacific
 * midnight. The reader
 * says which basis it answered on, and the page labels and counts by it.
 * The page and calendar carry the first and last day, inclusive, just as the
 * readers do. Nov 9 through Nov 15 is Monday through Sunday, seven days.
 * New URLs carry dataStart/dataEnd; older exclusive dataUntil links remain readable.
 * The calendar selects inclusive dates: the same date twice selects one day.
 * A fresh visit and every 1 Day preset start on today; explicit links retain their range.
 * The date picker displays inclusive calendar dates without converting them to local clock times.
 * The full operator report (union statement, per-player breakdown, export)
 * opens inside this page.
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { resolveClubLogoUrl } from '../../utils/clubLogo';
import { useAuthUser } from '../../hooks/useAuthUser';
import { resolveClubUUID, isUUID } from '../../utils/clubIdResolver';
import { isAuthzError } from '../../utils/clubDashboard';
import { reportError } from '../../utils/errorReporter';
import ClubDropoffCase from '../../components/club/ClubDropoffCase';
import styles from './ClubDataSimplePage.module.css';
import {
  CLUB_DATA_PRESETS,
  type ClubDataPreset,
  clubDataRangeError,
  readClubDataPreset,
  readClubDataRange,
  writeClubDataRange,
} from '../../lib/clubDataRange';
import ClubDataTotalsBreakdown from './ClubDataTotalsBreakdown';
import DataHelpTip from '../../components/club/DataHelpTip';
import ClubDataRangeCalendar from '../../components/club/ClubDataRangeCalendar';
import type { ClubDataReconciliation as Reconciliation } from '../../lib/clubDataReconciliation';
import { useClubDataDayRollover } from '../../hooks/useClubDataDayRollover';
import ClubDataByClub, { isClubRows, type ClubDataClubRow } from './ClubDataByClub';
import { useClubGameHost } from '../../hooks/useClubGameHost';
import { usePageTitle } from '../../hooks/usePageTitle';
import { ClubRosterService, type RosterMember } from '../../services/ClubRosterService';
import { titleCase } from '../../utils/titleCase';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { useFitText } from '../../components/lobby/game-cards/useFitText';
import {
  ACCOUNTING_DAY_BASIS,
  CLUB_DATA_ZONE_LABEL,
  addCalendarDays,
  chicagoClock,
  chicagoStamp,
  clubDataBoundaryClock,
  clubDataDayBasis,
  clubDataDayOn,
  clubDataDayRule,
  clubDataSelectedDatesLabel,
  coverageNotices,
  isCalendarDate,
  isUnionClubAnswer,
  UNION_BASIS_DEFINITIONS,
  type ClubDataCoverage,
  type ClubDataDayBasis,
} from '../../lib/clubDataDay';
import {
  CLUB_DATA_PACIFIC_INCOMPLETE_COPY,
  isClubDataPacificIncomplete,
} from './clubDataReadOutcome';
import { figureDigits, formatWalletChips, type FigureInput } from '../../utils/format';

import { clubDataReportPath } from '../../utils/clubDataReportPath';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const ClubReport = lazyWithRetry(() => import('./ClubDataPage'));

type GameFilter = 'ALL' | 'HOLDEM' | 'OMAHA' | 'MIXED' | 'MTT' | 'SNG';
type StakesFilter = 'ALL' | 'MICRO' | 'SMALL' | 'MID' | 'HIGH';

export interface ClubDataSummary {
  reconciliation?: Reconciliation | null;
  games: number;
  total_winnings: number;
  mtt_winnings: number;
  /** Entries and payouts so far of MTTs that have not finished (20261022120121). */
  running_mtt_entries?: number;
  running_mtt_fee?: number;
  tournament_winnings?: number;
  cash_winnings?: number;
  fee: number;
  cash_fee?: number;
  mtt_fee?: number;
  on_felt?: number;
  live_games?: number;
}

export interface ClubDataRow {
  kind: 'CASH' | 'MTT' | 'SNG' | 'SPIN' | string;
  id: string;
  name: string;
  variant?: string | null;
  game_class?: string | null;
  blinds?: string | null;
  started_at?: string | null;
  /** Last money movement inside the window (ca_club_data_screen). */
  activity_at?: string | null;
  status?: string | null;
  creator_name?: string | null;
  fee?: number | null;
  winnings?: number | null;
  players?: number | null;
  live?: boolean;
  seated?: number | null;
  on_felt?: number | null;
}

interface Snapshot {
  range: { start: string; end: string; days: number };
  summary: ClubDataSummary;
  member_fees?: {
    cash_fees: number;
    tournament_fees: number;
    total_fees: number;
    /** 'UTC' (the viewer's own earned fees) or 'America/Chicago 02:00'. */
    day_basis: string;
    /** 'downline_accounting_fees' on the union basis (stage 2). */
    definition?: string;
    source?: string;
  } | null;
  rows: ClubDataRow[];
  generated_at?: string;
  /** 'club' for the owner, co-owner and admins; 'downline' for an agent. */
  scope: 'club' | 'downline';
  club_name?: string | null;
  reporting_scope?: 'club' | 'union';
  /** The club's union, when it is in one (or is one). Decides "today". */
  union_id?: string | null;
  accounting_basis?:
    | 'utc_net_money_flow'
    | 'chicago_net_money_flow'
    | 'pacific_net_money_flow'
    | 'union_invoice_accounting';
  day_basis?: string;
  /** fn_ca_club_acct_coverage (union basis only). */
  accounting_coverage?: ClubDataCoverage | null;
  /** First day the per-club facts cover. */
  facts_from?: string | null;
  /** The union's own answer only (20261115205153): each club's and the union account's figures. */
  clubs?: ClubDataClubRow[];
}

const GAME_FILTERS: Array<{ id: GameFilter; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'HOLDEM', label: "Hold'em" },
  { id: 'OMAHA', label: 'Omaha' },
  { id: 'MIXED', label: 'Mixed' },
  { id: 'MTT', label: 'MTT' },
  { id: 'SNG', label: 'SNG' },
];
const STAKES_FILTERS: Array<{ id: Exclude<StakesFilter, 'ALL'>; label: string }> = [
  { id: 'MICRO', label: 'Micro' },
  { id: 'SMALL', label: 'Small' },
  { id: 'MID', label: 'Mid' },
  { id: 'HIGH', label: 'High' },
];
const ROW_LIMIT = 200;
const REQUEST_TIMEOUT_MS = 20_000;

export function refreshIntervalMs(preset: ClubDataPreset): number {
  return preset === 1 ? 15_000 : 60_000;
}

/**
 * Today on the Pacific Club Data clock. Explicit older responses can still
 * state a Chicago calendar basis during a compatible rollout.
 */
export function clubDataToday(now: Date = new Date(), basis: ClubDataDayBasis = 'pacific'): string {
  return clubDataDayOn(basis, now);
}

export function addDays(iso: string, days: number): string {
  return addCalendarDays(iso, days);
}

/**
 * Legacy exclusive-boundary links stop at the start of `until`, so their
 * last day is `until - 1`. The visible calendar uses inclusive dates instead.
 */
export function clubDataWindowError(start: string, until: string, today: string): string | null {
  if (!isCalendarDate(until)) return 'Choose A Start And End Date.';
  if (start && until <= start) return 'The End Must Be After The Start.';
  if (addDays(until, -1) > today) return 'The Window Can End No Later Than When Today Closes.';
  return clubDataRangeError(start, addDays(until, -1), today);
}

/**
 * Money exactly as the reader sent it, digit for digit with separators and at
 * least two decimals (decimal text prints with no float in between); a dash
 * when there is no figure. Never K/M (Dan 2026-11-13).
 */
export function formatMoney(n: FigureInput): string {
  return formatWalletChips(n);
}

/** A tile total: the same exact figure as everywhere else on the page. */
export function formatTotal(n: FigureInput): string {
  return formatMoney(n);
}

function inkFor(n: FigureInput): string {
  const d = figureDigits(n);
  if (!d || !/[1-9]/.test(d.whole + d.fraction)) return styles.inkNeutral;
  return d.negative ? styles.inkLoss : styles.inkWin;
}

function kindLabel(row: ClubDataRow): string {
  if (row.kind === 'CASH') {
    const v = String(row.variant || 'NLH').toUpperCase();
    const name = v.includes('PLO') ? v : v === 'NLH' || v === 'HOLDEM' ? 'NLH' : v;
    return row.blinds ? `${name} ${row.blinds}` : name;
  }
  if (row.kind === 'SPIN') return 'Spin';
  return row.kind;
}

// A screen row carries the original game name and variant, not the live table.
function gameArtwork(row: ClubDataRow) {
  if (row.kind === 'SPIN')
    return { scene: pokerSpinSceneForGame(row.variant, row.name), icon: spinChip };
  if (row.kind === 'SNG') return { image: sitGreen, icon: sitChip };
  if (row.kind === 'SATELLITE' || /\bsatellite\b/i.test(row.name))
    return { image: satelliteSky, icon: satelliteChip };
  if (row.kind === 'MTT')
    return { image: sitBlue, icon: import.meta.env.BASE_URL + 'game-card-icons/mtt.png' };
  const omaha = /plo|omaha/i.test(row.variant || row.game_class || row.name);
  if (/\blightning\b/i.test(row.name))
    return { image: omaha ? vegasFountains : vegasStrip, icon: cashBolt };
  return { image: omaha ? vegasLounge : vegasSuite, icon: cashSpade };
}

function startedLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  return chicagoStamp(iso);
}

export function isSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const s = v.summary as Record<string, unknown> | undefined;
  return (
    (v.scope === 'club' || v.scope === 'downline') &&
    !!v.range &&
    !!s &&
    typeof s === 'object' &&
    ['games', 'total_winnings', 'mtt_winnings', 'fee'].every((k) =>
      Number.isFinite(Number(s[k]))
    ) &&
    Array.isArray(v.rows) &&
    (v.clubs === undefined || isClubRows(v.clubs))
  );
}

export default function ClubDataSimplePage({
  authorizedScope,
}: { authorizedScope?: 'club' | 'downline' } = {}) {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const params = useParams<{ clubId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isHydrating } = useAuthUser();
  const userId = user?.id ?? null;
  const clubParam = params.clubId || searchParams.get('club') || '';

  const [clubUuid, setClubUuid] = useState<string | null>(isUUID(clubParam) ? clubParam : null);
  // A fresh visit starts today, regardless of a previously saved preset.
  const preset = readClubDataPreset(searchParams);
  // Current reports share Pacific midnight; financial definitions remain distinct.
  const [dayBasis, setDayBasis] = useState<ClubDataDayBasis>('pacific');
  const dayBasisRef = useRef<ClubDataDayBasis>('pacific');
  dayBasisRef.current = dayBasis;
  const [currentDay, setCurrentDay] = useState(() => clubDataToday());
  const today = clubDataToday(new Date(), dayBasis);
  // Access hydration can unmount this page. Public date filters belong to the
  // route so refreshes and browser history retain the requested reporting window.
  // Inclusive dataEnd is the last selected day. Older dataUntil links remain exclusive.
  const requestedRange = readClubDataRange(searchParams, today);
  const endDate = requestedRange?.end ?? currentDay;
  const customStart = requestedRange?.start ?? null;
  const selectDates = (start: string | null, end: string, days = preset) => {
    const reportingToday = clubDataToday(new Date(), dayBasisRef.current);
    if (end === reportingToday) setCurrentDay(end);
    setSearchParams(writeClubDataRange(searchParams, start, end, reportingToday, days));
  };
  const reportRangeError = clubDataRequestedRangeError(searchParams, clubDataDayOn('pacific'));
  const [ledger, setLedger] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editingDates, setEditingDates] = useState(false);
  const [breakdown, setBreakdown] = useState<'total_winnings' | 'mtt_winnings' | 'fee' | null>(
    null
  );
  const {
    game,
    setGame,
    stakes,
    effectiveStakes,
    stakesApply,
    setStakes,
    searchInput,
    setSearchInput,
  } = useClubDataFilters('club/ClubDataSimplePage');
  const [search, setSearch] = useState(() => searchInput.trim());
  const [playerResults, setPlayerResults] = useState<{
    key: string;
    items: RosterMember[];
    failed: boolean;
  } | null>(null);
  const [access, setAccess] = useState<{
    identity: string;
    scope: Snapshot['scope'] | 'denied';
  } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [sourceRow, setSourceRow] = useState<{ key: string; row: ClubDataSourceRow } | null>(null);
  const [snapshotScope, setSnapshotScope] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const requestRef = useRef(0);
  // "CLUB JAQK - CLUB DATA": the name stays in the header while a window loads.
  const [clubName, setClubName] = useState<string | null>(null);
  // The club's own logo sits on the mast (Dan 2026-12-24: "CLUB DATA SHOULD
  // ALWAYS HAVE THE CLUB LOGO ON IT").
  const [clubLogo, setClubLogo] = useState<string | null>(null);

  const gameHost = useClubGameHost(clubUuid, !!userId && !isHydrating);
  const isToday = endDate >= today;
  const startDate = customStart ?? addDays(endDate, -(preset - 1));
  const calendarSelected = !!requestedRange || preset > 14;
  const scopeKey = JSON.stringify([
    userId,
    clubParam,
    clubUuid,
    startDate,
    endDate,
    game,
    stakes,
    search,
    reportRangeError,
  ]);
  const identityKey = JSON.stringify([userId, clubParam, clubUuid]);
  // A new filter retires the figures, but the last server authorization still
  // applies to this viewer and club until a later response supersedes it.
  const currentScope = access?.identity === identityKey ? access.scope : undefined;
  // Owners, co-owners and admins read the whole club; agents of every rank
  // read themselves and their downline, so their page is Agent Data.
  const dataTitle = clubDataTitle(
    currentScope === 'club' || currentScope === 'downline' ? currentScope : authorizedScope
  );
  usePageTitle(dataTitle);
  // Read inside the load callback without re-running it when the title settles.
  const dataTitleRef = useRef<ClubDataTitle>(dataTitle);
  dataTitleRef.current = dataTitle;
  const denied = currentScope === 'denied';
  const playerSearchReady = !isHydrating && !!userId && !!currentScope && !denied;
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const visibleSnapshot =
    !isHydrating && userId && !reportRangeError && snapshotScope === scopeKey ? snapshot : null;

  // Retire private figures and pending completions before another account or
  // club can paint. A request number alone does not cover an account switch
  // while the new session is still hydrating, or a response after unmount.
  useLayoutEffect(() => {
    ++requestRef.current;
    setBreakdown(null);
    setSnapshot(null);
    setSnapshotScope(null);
    setError(null);
    setUpdatedAt(null);
    setLoading(true);
    return () => {
      ++requestRef.current;
    };
  }, [scopeKey]);

  useEffect(() => {
    if (isUUID(clubParam)) {
      setClubUuid(clubParam);
      return;
    }
    if (!clubParam) return;
    let dead = false;
    // A resolver is not a guard: an unknown slug comes back as itself.
    void resolveClubUUID(clubParam)
      .then((id) => {
        if (dead) return;
        if (id && isUUID(id)) {
          setClubUuid(id);
        } else {
          setLoading(false);
          setError('This Club Could Not Be Found.');
        }
      })
      .catch((err) => {
        if (dead) return;
        reportError(err, 'ClubDataSimplePage.resolve_club');
        setLoading(false);
        setError('This Club Could Not Be Found.');
      });
    return () => {
      dead = true;
    };
  }, [clubParam]);

  // The header names the club before the figures arrive, and on the refusal too.
  useEffect(() => {
    if (!clubUuid) return;
    let dead = false;
    let read: PromiseLike<{ data: unknown }>;
    try {
      read = supabase.from('clubs').select('name, avatar_url').eq('id', clubUuid).maybeSingle();
    } catch {
      return undefined; // the screen read carries the name too
    }
    void Promise.resolve(read)
      .then(({ data }) => {
        const row = data as { name?: string | null; avatar_url?: string | null } | null;
        const name = row?.name;
        if (!dead && name) setClubName((prev) => prev ?? name);
        const logo = resolveClubLogoUrl(row?.avatar_url);
        if (!dead) setClubLogo(logo);
      })
      .catch(() => undefined);
    return () => {
      dead = true;
    };
  }, [clubUuid]);

  // A new filter or window starts a fresh picture: the old one described
  // something else and must not sit under the new heading.
  useEffect(() => {
    setSnapshot(null);
    setLoading(true);
  }, [clubUuid, preset, endDate, game, stakes, search]);

  const load = useCallback(async () => {
    if (reportRangeError) {
      setLoading(false);
      return;
    }
    if (!clubUuid || isHydrating || !userId || reportRangeError) return;
    const mine = ++requestRef.current;
    const requestScope = scopeKey;
    const isCurrent = () => mine === requestRef.current && activeScopeRef.current === requestScope;
    let timer = 0;
    try {
      const read = supabase.rpc('ca_club_data_screen', {
        p_club_id: clubUuid,
        p_start: startDate,
        p_end: endDate,
        p_game: game,
        p_stakes: effectiveStakes,
        p_search: search || null,
        p_limit: ROW_LIMIT,
      });
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('club_data_timeout')), REQUEST_TIMEOUT_MS);
      });
      const { data, error: rpcError } = await Promise.race([Promise.resolve(read), timeout]);
      if (!isCurrent()) return;
      if (rpcError) {
        if (isClubDataPacificIncomplete(rpcError)) {
          reportError(rpcError, 'ClubDataSimplePage.pacific_coverage');
          setSnapshot(null);
          setSnapshotScope(null);
          setError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
        } else if (isAuthzError(rpcError)) {
          setSnapshot(null);
          setSnapshotScope(null);
          setAccess({ identity: identityKey, scope: 'denied' });
          setError(null);
        } else {
          reportError(rpcError, 'ClubDataSimplePage.snapshot');
          setError(`${dataTitleRef.current} Could Not Be Read.`);
        }
        return;
      }
      if (!isSnapshot(data)) {
        setError(`${dataTitleRef.current} Came Back Incomplete.`);
        return;
      }
      setSnapshot(data);
      // Both verified Data bases use the same Pacific calendar day.
      if (isUnionClubAnswer(data)) setDayBasis('accounting');
      else if (clubDataDayBasis(data) === 'pacific') setDayBasis('pacific');
      setAccess({ identity: identityKey, scope: data.scope });
      setSnapshotScope(requestScope);
      if (data.club_name) setClubName(data.club_name);
      setError(null);
      setUpdatedAt(Date.now());
    } catch (err) {
      if (!isCurrent()) return;
      reportError(err, 'ClubDataSimplePage.snapshot');
      setError(`${dataTitleRef.current} Could Not Be Read.`);
    } finally {
      window.clearTimeout(timer);
      if (isCurrent()) setLoading(false);
    }
  }, [
    clubUuid,
    isHydrating,
    userId,
    startDate,
    endDate,
    game,
    stakes,
    effectiveStakes,
    search,
    scopeKey,
    identityKey,
    reportRangeError,
  ]);

  // Server roster permissions remain authoritative. Bind results to the exact
  // viewer, club and query, and retire them before a changed identity paints.
  useEffect(() => {
    if (!clubUuid || !playerSearchReady || !search) return;
    const controller = new AbortController();
    let dead = false;
    const key = scopeKey;
    void ClubRosterService.getDataPlayerMatches(clubUuid, {
      search,
      signal: controller.signal,
    })
      .then((page) => {
        if (!dead && activeScopeRef.current === key) {
          setPlayerResults({
            key,
            items: page.items.filter((p) => p.can_view_financials),
            failed: false,
          });
        }
      })
      .catch((err) => {
        if (!dead && activeScopeRef.current === key) {
          reportError(err, 'ClubDataSimplePage.player_search');
          setPlayerResults({ key, items: [], failed: true });
        }
      });
    return () => {
      dead = true;
      controller.abort();
    };
  }, [clubUuid, playerSearchReady, search, scopeKey]);

  // Read now, then keep reading while the screen is in view.
  useEffect(() => {
    void load();
    const every = refreshIntervalMs(isToday ? preset : 14);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, every);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, preset, isToday]);

  // Every new club or account begins on the current Pacific day.
  useEffect(() => {
    setDayBasis('pacific');
  }, [identityKey]);

  // A club whose answer says it counts the 02:00 accounting day moves "today"
  // to that day at once (they differ between midnight and 02:00 Chicago).
  useEffect(() => {
    setCurrentDay(clubDataToday(new Date(), dayBasis));
  }, [dayBasis]);

  // Explicit URL dates stay fixed; only an unpinned today view follows midnight.
  useClubDataDayRollover(dayBasis, setCurrentDay);

  // Search waits for the typing to stop.
  useEffect(() => {
    const id = window.setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => window.clearTimeout(id);
  }, [searchInput]);

  const summary = visibleSnapshot?.summary ?? null;
  const isDownline = visibleSnapshot?.scope === 'downline';
  // Dan 2026-12-24: an agent reads the same figures for their own account and
  // their downline ONLY (fn_ca_club_data_downline: self plus descendants, never
  // the upline or the rest of the club), so nothing on the page says "Club".
  const totalsLabel = dataTitle === 'Agent Data' || isDownline ? 'Agent Totals' : 'Club Totals';
  // Every label states the basis the visible answer was given on.
  const answerBasis: ClubDataDayBasis = visibleSnapshot
    ? clubDataDayBasis(visibleSnapshot)
    : dayBasis;
  const unionBasis = answerBasis === 'accounting';
  // Stage 2: on the union basis member_fees is the downline's fees from the
  // accounting records on the same 02:00 days (equal to the screen's fee),
  // not the viewer's own earned share on UTC days.
  const downlineAccountingFees =
    unionBasis &&
    (visibleSnapshot?.member_fees?.definition === 'downline_accounting_fees' ||
      visibleSnapshot?.member_fees?.day_basis === ACCOUNTING_DAY_BASIS ||
      visibleSnapshot?.member_fees?.day_basis === 'America/Chicago 02:00');
  const notices = coverageNotices(visibleSnapshot?.accounting_coverage);
  const startClock = clubDataBoundaryClock(answerBasis, startDate);
  const boundaryClock = clubDataBoundaryClock(answerBasis, addDays(endDate, 1));
  const feeText = isDownline
    ? formatMoney(visibleSnapshot?.member_fees?.total_fees)
    : summary
      ? formatMoney(summary.fee)
      : '-';
  // Exact amounts can be many digits long. Expand the grid before fitting the text.
  const wideTotals =
    !!summary &&
    (formatTotal(summary.total_winnings).length > 8 ||
      formatTotal(summary.mtt_winnings).length > 8 ||
      feeText.length > 7 ||
      Number(summary.games) >= 100000);
  const totalRef = useFitText<HTMLElement>(formatTotal(summary?.total_winnings), 1, 0.5);
  const mttRef = useFitText<HTMLElement>(formatTotal(summary?.mtt_winnings), 1, 0.5);
  const feeRef = useFitText<HTMLElement>(feeText, 1, 0.3);
  const factsFrom = visibleSnapshot?.facts_from ?? null;
  const rows = useMemo(() => visibleSnapshot?.rows ?? [], [visibleSnapshot]);
  const liveCount = summary?.live_games ?? rows.filter((r) => r.live).length;
  // A route segment, never a `??` inside the template: the reachability law
  // reads everything after a `?` as a query string.
  const clubKey = clubUuid || clubParam;
  const canOpenReport =
    authorizedScope !== 'downline' &&
    !isHydrating &&
    !!userId &&
    (currentScope ?? authorizedScope) === 'club';
  const reportOpen = canOpenReport && searchParams.get('report') === 'open';
  /* The club whose whole-club figures this viewer was last answered. It is
     kept while a new window loads, so Where Sessions End is read once and
     not again on every refresh, and cleared with the club or the account. */
  const [dropoffClub, setDropoffClub] = useState<string | null>(null);
  useEffect(() => {
    setDropoffClub(null);
  }, [clubUuid, userId]);
  useEffect(() => {
    if (!visibleSnapshot) return;
    setDropoffClub(
      visibleSnapshot.scope === 'club' && visibleSnapshot.reporting_scope !== 'union'
        ? clubUuid
        : null
    );
  }, [visibleSnapshot, clubUuid]);
  const reportSection = useRef<HTMLElement>(null);
  const gameReportsHeading = useRef<HTMLHeadingElement>(null);
  const returnToGameReports = useRef(false);
  useLayoutEffect(() => {
    if (reportOpen && hash === '#club-data-report') {
      reportSection.current?.focus({ preventScroll: true });
      reportSection.current?.scrollIntoView?.({ block: 'start' });
    } else if (!reportOpen && returnToGameReports.current) {
      gameReportsHeading.current?.querySelector('a')?.focus();
      returnToGameReports.current = false;
    }
  }, [reportOpen, hash]);
  const reportQuery = new URLSearchParams(searchParams);
  reportQuery.set('dataGame', game);
  reportQuery.set('dataStakes', stakes);
  reportQuery.set('dataSearch', searchInput);
  const closeReport = () => {
    returnToGameReports.current = true;
    const query = new URLSearchParams(searchParams);
    query.delete('report');
    query.delete('view');
    query.delete('dataTab');
    setSearchParams(query);
  };

  const readMessage =
    reportRangeError ??
    (error && visibleSnapshot ? `${error} Showing The Last Good Figures.` : error);
  const updatedLabel = updatedAt ? chicagoClock(updatedAt) : null;

  if (denied) {
    return (
      <div className={`${styles.page} arena-workspace`}>
        <Header clubName={clubName} logo={clubLogo} title={dataTitle} />
        <div className={styles.empty}>
          <SpadeMark />
          <p className={styles.emptyText}>
            Club Data Is Open To The Club Owner, Admins And Agents.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`${styles.page} arena-workspace`} data-layout={ledger ? 'ledger' : 'cards'}>
      {sourceRow?.key === scopeKey && clubUuid && (
        <ClubDataSourceDetails
          row={sourceRow.row}
          clubId={clubUuid}
          start={startDate}
          end={endDate}
          onClose={() => setSourceRow(null)}
        />
      )}
      <div className={styles.mast}>
        <Header clubName={clubName} logo={clubLogo} title={dataTitle} />
        <div className={styles.liveRow}>
          <div className={styles.liveLine} role="status">
            {readMessage ? (
              <span className={styles.inkLoss}>{readMessage}</span>
            ) : loading && !snapshot ? (
              <span>Reading Live Data</span>
            ) : (
              <>
                <span className={styles.liveDot} aria-hidden="true" />
                <b>Live</b>
                {updatedLabel && (
                  <span>
                    Updated {updatedLabel} {CLUB_DATA_ZONE_LABEL}
                  </span>
                )}
                {liveCount > 0 && (
                  <strong>
                    {liveCount} Game{liveCount === 1 ? '' : 's'} In Play
                  </strong>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {reportOpen && (
        <section ref={reportSection} tabIndex={-1} aria-label="Club Report" id="club-data-report">
          <div className="arena-switch">
            <button
              type="button"
              aria-expanded="true"
              aria-controls="club-report-content"
              onClick={closeReport}
            >
              Close Club Report
            </button>
          </div>
          <div id="club-report-content">
            <Suspense fallback={<p role="status">Loading Club Report</p>}>
              <ClubReport inline onClose={closeReport} />
            </Suspense>
          </div>
        </section>
      )}
      {visibleSnapshot?.reporting_scope === 'union' && (
        <div className={styles.agentScopeBanner} role="note" aria-label="Data Scope">
          All Member Clubs And Union Account
        </div>
      )}
      {isDownline && (
        <div className={styles.agentScopeBanner} role="note" aria-label="Data Scope">
          You And Your Downline
        </div>
      )}

      <section className={`arena-case ${styles.window}`}>
        {ledger && <h2 className="arena-section-title">Reporting Window</h2>}
        <div className="arena-switch" role="group" aria-label="Date Range">
          {CLUB_DATA_PRESETS.filter((days) => days <= 14).map((days) => (
            <button
              key={days}
              type="button"
              aria-pressed={!calendarSelected && preset === days}
              onClick={() => {
                selectDates(null, clubDataToday(new Date(), dayBasisRef.current), days);
                setEditingDates(false);
              }}
            >
              {days === 1 ? '1 Day' : `${days} Days`}
            </button>
          ))}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-describedby={
              calendarSelected && !reportRangeError ? 'club-data-selected-dates' : undefined
            }
            aria-expanded={editingDates}
            aria-controls={editingDates ? 'club-data-date-range' : undefined}
            className={calendarSelected ? 'active' : undefined}
            onClick={() => setEditingDates(true)}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <rect x="3" y="5" width="18" height="16" rx="2" />
              <path d="M3 10h18M7 3v4M17 3v4" />
            </svg>
            Calendar
          </button>
        </div>
        {calendarSelected && !reportRangeError && (
          <p id="club-data-selected-dates" className={styles.selectedDates} aria-live="polite">
            {clubDataSelectedDatesLabel(startDate, endDate)}
          </p>
        )}
        {reportRangeError && (
          <p role="alert" className={styles.liveLine}>
            {reportRangeError}
          </p>
        )}
        {editingDates && (
          <ClubDataRangeCalendar
            start={startDate}
            end={endDate}
            today={today}
            onClose={() => setEditingDates(false)}
            onApply={(first, last) => {
              selectDates(first, last);
              setEditingDates(false);
            }}
          />
        )}
      </section>
      <section className={`arena-case ${styles.totals}`}>
        <div className={styles.summaryHeading}>
          <h2 className="arena-section-title">{totalsLabel}</h2>
          {!calendarSelected && !reportRangeError && (
            <small>{clubDataSelectedDatesLabel(startDate, endDate)}</small>
          )}
          <DataHelpTip alert={Boolean(notices.incomplete)}>
            <p>
              {clubDataDayRule(answerBasis)}. The Window Starts At {startClock} On The Start Date
              And Stops At {boundaryClock} After The Last Selected Day. Both Selected Dates Are
              Included. Within The Past 90 Days.
            </p>
            {visibleSnapshot && unionBasis && <p>{UNION_BASIS_DEFINITIONS}</p>}
            {unionBasis && (
              <p>
                Unfinished MTT Entries Are Buy-Ins For MTTs Not Yet Finished, Included In Total
                Winnings. On The Felt Now Is Not In Total Winnings.
              </p>
            )}
            {visibleSnapshot?.scope === 'downline' &&
              (downlineAccountingFees ? (
                <p>
                  Downline Fees Are The Rake Credited For You And Your Downline On The Union Invoice
                  Basis, Before Agent Shares, Across All Games For This Window.
                </p>
              ) : visibleSnapshot?.member_fees?.definition === 'pacific_earned_fees' ? (
                <p>
                  Your Fees After Shares And Adjustments, Across All Games In This Pacific Window.
                  Game Rows Show Downline Fees Generated.
                </p>
              ) : (
                <p>
                  Your Fees After Shares And Adjustments, Across All Games For These UTC Dates. Game
                  Rows Show Downline Fees Generated.
                </p>
              ))}
            {notices.provisional && <p role="status">{notices.provisional}</p>}
            {notices.incomplete && (
              <p className={styles.inkLoss} role="alert">
                {notices.incomplete}
              </p>
            )}
            {visibleSnapshot?.accounting_basis === 'pacific_net_money_flow' && (
              <p>
                Net Entries And Payouts In Pacific Time. MTT Winnings Count Finished MTTs Only.
                Unfinished MTT Entries Are Buy-Ins For MTTs Still Running Or Not Yet Started.
              </p>
            )}
            {visibleSnapshot?.accounting_basis === 'chicago_net_money_flow' && (
              <p>
                Net Entries And Payouts In Chicago Time. MTT Winnings Count Finished MTTs Only.
                Unfinished MTT Entries Are Buy-Ins For MTTs Still Running Or Not Yet Started.
              </p>
            )}
            {visibleSnapshot?.accounting_basis === 'utc_net_money_flow' && (
              <p>Net Entries And Payouts In UTC. Unfinished Event Entries Included.</p>
            )}
            {factsFrom && startDate < factsFrom && <p>Figures Begin {factsFrom}</p>}
          </DataHelpTip>
        </div>
        <dl
          className={styles.stats}
          data-wide={wideTotals}
          aria-busy={loading}
          aria-label={totalsLabel}
        >
          <div className={`${styles.stat} arena-meter`}>
            <dt className={styles.statLabel}>
              <button
                type="button"
                className={styles.statAction}
                disabled={!summary}
                onClick={() => setBreakdown('total_winnings')}
                aria-label="View Total Winnings By Player"
              >
                Total Winnings
              </button>
            </dt>
            <dd
              className={`${styles.statValue} ${summary ? inkFor(summary.total_winnings) : ''}`}
              ref={totalRef}
              title={summary ? formatMoney(summary.total_winnings) : undefined}
              aria-label={summary ? formatMoney(summary.total_winnings) : undefined}
            >
              {summary ? formatTotal(summary.total_winnings) : '-'}
            </dd>
          </div>
          <div className={`${styles.stat} arena-meter`}>
            <dt className={styles.statLabel}>
              <button
                type="button"
                className={styles.statAction}
                disabled={!summary}
                onClick={() => setBreakdown('mtt_winnings')}
                aria-label="View MTT Winnings By Player"
              >
                MTT Winnings
              </button>
            </dt>
            <dd
              className={`${styles.statValue} ${summary ? inkFor(summary.mtt_winnings) : ''}`}
              ref={mttRef}
              title={summary ? formatMoney(summary.mtt_winnings) : undefined}
              aria-label={summary ? formatMoney(summary.mtt_winnings) : undefined}
            >
              {summary ? formatTotal(summary.mtt_winnings) : '-'}
            </dd>
          </div>
          <div className={`${styles.stat} arena-meter`}>
            <dt className={styles.statLabel}>
              {isDownline ? (
                'Fee'
              ) : (
                <button
                  type="button"
                  className={styles.statAction}
                  disabled={!summary}
                  onClick={() => setBreakdown('fee')}
                  aria-label="View Fees By Player"
                >
                  Fee
                </button>
              )}
            </dt>
            <dd
              className={styles.statValue}
              ref={feeRef}
              title={isDownline || summary ? feeText : undefined}
              aria-label={isDownline || summary ? feeText : undefined}
            >
              {feeText}
            </dd>
          </div>
          <div className={`${styles.stat} arena-meter`}>
            <dt className={styles.statLabel}>Games</dt>
            <dd className={styles.statValue}>
              {summary ? Number(summary.games).toLocaleString('en-US') : '-'}
            </dd>
          </div>
        </dl>
      </section>
      {visibleSnapshot?.reporting_scope === 'union' && visibleSnapshot.clubs && (
        <ClubDataByClub
          clubs={visibleSnapshot.clubs}
          end={endDate}
          start={startDate}
          filters={{ game, stakes, search: searchInput }}
        />
      )}
      {breakdown && visibleSnapshot && clubUuid && userId && (
        <ClubDataTotalsBreakdown
          key={scopeKey}
          clubId={clubUuid}
          start={startDate}
          end={endDate}
          basis={answerBasis}
          game={game}
          stakes={effectiveStakes}
          search={search || null}
          metric={breakdown}
          onClose={() => setBreakdown(null)}
        />
      )}

      {/* Where Sessions End: mounted once a whole-club answer has arrived and
          kept through refreshes; the database answers it to the club's owner
          alone, and the section prints nothing unless that answer holds
          sessions or pages. */}
      {dropoffClub && dropoffClub === clubUuid && userId && (
        <ClubDropoffCase clubId={dropoffClub} />
      )}

      <section className={`arena-case ${styles.reports}`}>
        <div className={styles.summaryHeading}>
          <h2 ref={gameReportsHeading} className="arena-section-title">
            {canOpenReport && !reportOpen ? (
              <Link
                className={styles.reportLink}
                to={clubDataReportPath(clubParam || clubKey, reportQuery, '#club-data-report')}
              >
                Game Reports
              </Link>
            ) : (
              'Game Reports'
            )}
          </h2>
          {summary && (
            <small>
              {Number(summary.games).toLocaleString('en-US')}{' '}
              {Number(summary.games) === 1 ? 'Game' : 'Games'}
            </small>
          )}
          <div className={`arena-switch ${styles.views}`} role="group" aria-label="Report Layout">
            <button
              type="button"
              aria-pressed={!ledger}
              aria-label="Game Cards"
              title="Game Cards"
              onClick={() => setLedger(false)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect x="2" y="3" width="20" height="8" rx="2" />
                <rect x="2" y="14" width="20" height="7" rx="2" />
              </svg>
            </button>
            <button
              type="button"
              aria-pressed={ledger}
              aria-label="Game Ledger"
              title="Game Ledger"
              onClick={() => setLedger(true)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M2 5h3m4 0h13M2 12h3m4 0h13M2 19h3m4 0h13" />
              </svg>
            </button>
          </div>
        </div>
        <div className={styles.searchBar}>
          <label className={styles.search}>
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={
                ledger ? 'Search Players And Games' : 'Search Player, Game, Creator Or ID'
              }
              aria-label="Search Players And Games"
            />
            <svg viewBox="0 0 24 24" aria-hidden="true" className={styles.searchIcon}>
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="M15.5 15.5 L21 21" />
            </svg>
          </label>
          {ledger && (
            <div className="arena-switch">
              <button
                type="button"
                aria-expanded={filtersOpen}
                aria-controls="club-data-filters"
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path d="M3 6h4m4 0h10M3 18h10m4 0h4M3 12h8m4 0h6" />
                  <circle cx="9" cy="6" r="2" />
                  <circle cx="13" cy="12" r="2" />
                  <circle cx="15" cy="18" r="2" />
                </svg>
                Filters
              </button>
            </div>
          )}
        </div>
        {ledger && !filtersOpen && (game !== 'ALL' || effectiveStakes !== 'ALL') && (
          <div className={styles.filterSummary}>
            {GAME_FILTERS.find((f) => f.id === game)?.label}
            {effectiveStakes !== 'ALL' &&
              ' · ' + STAKES_FILTERS.find((f) => f.id === effectiveStakes)?.label}
          </div>
        )}
        {playerSearchReady &&
          search &&
          searchInput.trim() === search &&
          playerResults?.key === scopeKey && (
            <section aria-label="Matching Players">
              {playerResults.failed ? (
                <p role="status" className={styles.liveLine}>
                  Player Search Could Not Be Read.
                </p>
              ) : (
                <ul className={styles.list}>
                  {playerResults.items.map((player) => (
                    <li key={player.user_id}>
                      <button
                        type="button"
                        className={`${styles.row} ${styles.playerResult}`}
                        onClick={() =>
                          navigate(
                            `/clubs/${player.management_club_id || clubUuid}/members/${player.user_id}?${clubDataContextQuery(new URLSearchParams({ ...Object.fromEntries(searchParams), dataClub: clubKey }), { start: startDate, end: endDate, game, stakes, search: searchInput })}`
                          )
                        }
                      >
                        <span className={styles.rowName}>
                          {titleCase(playerDisplayName(player))}
                        </span>
                        <span className={styles.rowFee}>View Player Data</span>
                      </button>
                    </li>
                  ))}
                  {playerResults.items.length === 0 && (
                    <li className={styles.more}>No Matching Players In Your Data Scope.</li>
                  )}
                </ul>
              )}
            </section>
          )}

        <div id="club-data-filters" hidden={ledger && !filtersOpen}>
          <div className={`arena-switch ${styles.tabs}`} role="group" aria-label="Game Type">
            {GAME_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={game === f.id}
                onClick={() => setGame(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {stakesApply && (
            <div className="arena-switch" role="group" aria-label="Stakes">
              {STAKES_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={stakes === f.id}
                  onClick={() => setStakes((prev) => (prev === f.id ? 'ALL' : f.id))}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {snapshot && rows.length === 0 ? (
          <div className={styles.empty}>
            <SpadeMark />
            <p className={styles.emptyText}>No Data In This Period.</p>
          </div>
        ) : !snapshot && !loading ? (
          <div className={styles.empty}>
            <SpadeMark />
            <p className={styles.emptyText}>{readMessage ?? `${dataTitle} Is Unavailable.`}</p>
            {!reportRangeError && (
              <button type="button" className={styles.retry} onClick={() => void load()}>
                Try Again
              </button>
            )}
          </div>
        ) : (
          <ul className={styles.list} aria-label="Games" data-view={ledger ? 'ledger' : 'cards'}>
            {rows.map((row) => {
              const art = gameArtwork(row);
              const winnings = formatMoney(row.winnings);
              const fee = formatMoney(row.fee);
              const kind = kindLabel(row);
              const stamp = startedLabel(
                (row.kind === 'CASH' ? row.activity_at : row.started_at) || null
              );
              return (
                <li
                  data-wide={winnings.length > 9 || fee.length > 10}
                  key={`${row.kind}-${row.id}`}
                  className={`${styles.row} arena-ledger-row`}
                >
                  <img className={styles.gameIcon} src={art.icon} alt="" loading="lazy" />
                  <div
                    className={styles.rowTitle}
                    data-board-scene={ledger ? undefined : art.scene}
                    style={
                      ledger || art.scene
                        ? undefined
                        : {
                            backgroundImage: `linear-gradient(90deg, #000e, #0009 42%, transparent 74%), url("${art.image}")`,
                          }
                    }
                  >
                    <button
                      type="button"
                      aria-label={row.name || kind}
                      aria-description={kind}
                      className={styles.sourceName}
                      onClick={() => setSourceRow({ key: scopeKey, row })}
                    >
                      <span>{row.name || kind}</span>
                      {row.name && !row.name.toLowerCase().includes(kind.toLowerCase()) && (
                        <span> {kind}</span>
                      )}
                    </button>
                    {row.live && <span className={styles.badgeLive}>Live</span>}
                  </div>
                  <div className={styles.rowMeta}>
                    {stamp && <span>{stamp}</span>}
                    {Number(row.players) > 0 && (
                      <span>
                        {Number(row.players).toLocaleString('en-US')} Player
                        {Number(row.players) === 1 ? '' : 's'}
                      </span>
                    )}
                    {(gameHost || clubName) && <span>By {gameHost || clubName}</span>}
                  </div>
                  <div className={styles.rowFigures}>
                    <span className={`${styles.rowWin} ${inkFor(row.winnings)}`}>{winnings}</span>
                    <span className={styles.rowFee}>Fee {fee}</span>
                  </div>
                </li>
              );
            })}
            {rows.length >= ROW_LIMIT && summary && Number(summary.games) > rows.length && (
              <li className={styles.more}>
                Showing The {rows.length.toLocaleString('en-US')} Most Recent Of{' '}
                {Number(summary.games).toLocaleString('en-US')} Games. Totals Above Cover Them All.
              </li>
            )}
          </ul>
        )}
      </section>
    </div>
  );
}

/** "CLUB JAQK - CLUB DATA" (Dan 2026-10-17); the club's name is the part that gives way on a narrow phone. */
export function headerTitle(
  clubName: string | null | undefined,
  title: ClubDataTitle = 'Club Data'
): string {
  const name = (clubName || '').trim();
  return name ? `${name.toUpperCase()} - ${title.toUpperCase()}` : title;
}

export type ClubDataTitle = 'Club Data' | 'Agent Data';

/** The help button on an agent's page says exactly what the figures cover. */
export const AGENT_DATA_SUMMARY =
  'Your Own Games, Fees And Player Results Plus Everyone In Your Downline. Your Upline And The Rest Of The Club Are Never Included.';

/** Dan 2026-12-24: owner, co-owner and admin read "Club Data"; super agents,
 *  agents and sub agents (the downline scope) read "Agent Data". */
export function clubDataTitle(scope: 'club' | 'downline' | null | undefined): ClubDataTitle {
  return scope === 'downline' ? 'Agent Data' : 'Club Data';
}

/* The mast carries the club's own logo, never an animal plaque (Dan
   2026-12-24). The plaque's left emblem is covered by the logo seat. */
function Header({
  clubName,
  logo,
  title,
}: {
  clubName?: string | null;
  logo?: string | null;
  title: ClubDataTitle;
}) {
  return (
    <ArenaWorkspaceHeader
      area="data"
      title={title}
      context={clubName}
      summary={title === 'Agent Data' ? AGENT_DATA_SUMMARY : undefined}
      panoramaSrc={membershipObsidianSpade}
      emblem={
        <span className={styles.clubLogo} data-club-logo={logo ? 'image' : 'initial'}>
          <ClubDashboardAvatar src={logo ?? undefined} name={(clubName || title).trim()} priority />
        </span>
      }
    />
  );
}

function SpadeMark() {
  return (
    <svg viewBox="0 0 64 64" className={styles.spade} aria-hidden="true">
      <path d="M32 6 C24 18 10 26 10 38 C10 46 16 51 23 51 C27 51 30 49 31 47 C30 52 28 55 24 58 L40 58 C36 55 34 52 33 47 C34 49 37 51 41 51 C48 51 54 46 54 38 C54 26 40 18 32 6 Z" />
    </svg>
  );
}
