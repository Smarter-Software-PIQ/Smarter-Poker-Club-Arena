import {
  sortFinishedTournamentsNewestFirst,
  sortTournamentsByStart,
} from '../lib/tournamentStartOrder';
import { wholePrizePool } from '../utils/tournamentPrizeFunding';
import { mttTitle } from '../utils/mttTitle';
import { readMttArtworkProjection } from '../services/readMttArtworkProjection';
import { formatTournamentTitle } from '../utils/formatGameTitle';
import { isRetiredTournament, isRetiredTournamentTable } from '../lib/retiredTournamentVisibility';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { fetchAllRows } from '../utils/fetchAllRows';
import {
  getTournamentEntryCapacity,
  isTournamentEntryUnavailable,
  tournamentStartsWhenFull,
} from '../utils/tournamentPresentation';
import { tournamentEntryWindowOpen } from '../utils/tournamentEntryWindow';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — Union Games Page
 *  3 Tabs: Tournaments | Tables | BBJ Pool
 *  Ported from World Hub native page → Club Arena TSX
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useReturnToPlace } from '../hooks/useReturnToPlace';
import { useUnionRouteId } from '../hooks/useUnionRouteId';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { masterBus } from '../core/MasterBus';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { tournamentService, tournamentUnregisterSuccessText } from '../services/TournamentService';
import PageSkeleton from '../components/common/PageSkeleton';
import styles from './UnionGamesPage.module.css';
import { useIsMounted } from '../hooks/useIsMounted';
import { fmt, fmtChips, cutFixed } from '../utils/format';
import { jackpotChips } from '../utils/jackpotExact';
import { reportError } from '../utils/errorReporter';
import { useTournamentRegistration } from '../hooks/useTournamentRegistration';
import { useEntryFreeze } from '../hooks/useEntryFreeze';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings } from '../components/ops/ArenaOps';
import GameCreationActions from '../components/club/GameCreationActions';
import { unionService } from '../services/UnionService';
import { ErrorState } from '../components/common/EmptyState';
import { chipCents } from '../utils/cashierAmount';

const formatDate = (ts: string | null) => {
  if (!ts) return '-';
  return new Date(ts).toLocaleDateString(undefined, {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { bg: string; color: string }> = {
    registering: { bg: '#31A24C22', color: '#31A24C' },
    running: { bg: '#86daff22', color: '#86daff' },
    completed: { bg: '#3A3B3C', color: '#B0B3B8' },
    cancelled: { bg: '#FA383E22', color: '#FA383E' },
    active: { bg: '#31A24C22', color: '#31A24C' },
    waiting: { bg: '#86daff22', color: '#86daff' },
    closed: { bg: '#3A3B3C', color: '#B0B3B8' },
  };
  const c = map[status?.toLowerCase()] || { bg: '#3A3B3C', color: '#B0B3B8' };
  return (
    <span className={styles.statusBadge} style={{ background: c.bg, color: c.color }}>
      {status?.toUpperCase() || '-'}
    </span>
  );
}

interface UnionTournament {
  mtt_artwork?: unknown;
  union_id?: string | null;
  game_type?: string | null;
  format_contract?: unknown;
  id: string;
  name: string;
  status: string;
  buy_in_amount: number;
  buy_in_fee: number;
  guaranteed_prize?: number;
  starting_chips?: number;
  is_bounty?: boolean;
  bounty_amount?: number;
  is_rebuy?: boolean;
  is_reentry?: boolean;
  add_on_available?: boolean;
  addon_from_start?: boolean | null;
  addon_period_started_at?: string | null;
  addon_period_ends_at?: string | null;
  late_reg_levels?: number | null;
  late_reg_mins?: number | null;
  rebuy_levels?: number | null;
  started_at?: string | null;
  current_level?: number | null;
  prize_pool_finalized?: boolean | null;
  free_buy?: boolean | null;
  current_players?: number;
  max_players: number | null;
  tournament_type?: string | null;
  variant?: string | null;
  registered_count?: number;
  start_time?: string;
  prize_pool?: number;
  club_id?: string;
  clubs?: { name: string } | { name: string }[] | null;
  is_xmtt?: boolean;
}

interface UnionTable {
  tournament_id?: string | null;
  id: string;
  name: string;
  status: string;
  game_type?: string;
  game_variant?: string;
  small_blind: number;
  big_blind: number;
  max_players: number;
  current_players: number;
  club_id?: string;
}

interface BBJPool {
  total_pool: number;
  qualifying_hands: number;
  last_hit?: string;
  contribution_rate: number;
}

export default function UnionGamesPage() {
  useReturnToPlace();
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration();
  const { label: entryHeld } = useEntryFreeze();

  const { user } = useAuthUser();
  const toast = useToast();
  const { unionId: paramUnionId, unionRef, resolutionStatus } = useUnionRouteId();
  const [searchParams] = useSearchParams();

  const [tab, setTab] = useState<'tournaments' | 'tables' | 'bbj'>('tournaments');
  const [loading, setLoading] = useState(true);
  const [unionId, setUnionId] = useState<string | null>(paramUnionId || null);
  const [unionName, setUnionName] = useState('');
  const [canManageGames, setCanManageGames] = useState(false);
  const [authorityError, setAuthorityError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unregisteringId, setUnregisteringId] = useState<string | null>(null);

  // Tournaments
  const [tournamentRows, setTournaments] = useState<UnionTournament[]>([]);
  // Filter every presentation read, including cached and realtime rows.
  const tournaments = useMemo(
    () => tournamentRows.filter((row) => !isRetiredTournament(row.id)),
    [tournamentRows]
  );
  const [tournFilter, setTournFilter] = usePlayerPreference<
    'all' | 'registering' | 'running' | 'completed'
  >('UnionGamesPage:tournFilter', 'all');

  // Tables
  const [tableRows, setTables] = useState<UnionTable[]>([]);
  const tables = useMemo(
    () => tableRows.filter((row) => !isRetiredTournamentTable(row)),
    [tableRows]
  );

  // BBJ
  const [bbjPool, setBbjPool] = useState<BBJPool | null>(null);

  const mountedRef = useIsMounted();

  const loadingRef = useRef(false);
  const requestVersionRef = useRef(0);
  const activeUnionRef = useRef<string | null>(paramUnionId || null);

  // ── CRITICAL: Reset per-union state when navigating between unions ──
  useEffect(() => {
    requestVersionRef.current += 1;
    activeUnionRef.current = paramUnionId || null;
    setTab('tournaments');
    setCanManageGames(false);
    setAuthorityError(null);
    setLoadError(null);
    setTournaments([]);
    setTables([]);
    setBbjPool(null);
    loadingRef.current = false;
  }, [paramUnionId, unionRef]);

  // ── Load Data ────────────────────────────────────────────
  const loadUnionData = useCallback(
    async (uId?: string, options?: { silent?: boolean }) => {
      const targetUnion = uId || unionId;
      if (!targetUnion) return;
      if (loadingRef.current) return;
      const isSilent = options?.silent === true;
      const requestId = ++requestVersionRef.current;
      const isCurrent = () =>
        mountedRef.current &&
        requestVersionRef.current === requestId &&
        (!activeUnionRef.current || activeUnionRef.current === targetUnion);
      loadingRef.current = true;
      try {
        if (!isSilent) {
          setLoading(true);
          setLoadError(null);
        }

        // Load union info + clubs
        const [unionResult, unionClubsResult] = await Promise.all([
          supabase
            .from('unions')
            .select('id, name, code, description, owner_id, created_at')
            .eq('id', targetUnion)
            .maybeSingle(),
          supabase.from('union_clubs').select('club_id').eq('union_id', targetUnion),
        ]);
        if (unionResult.error) throw unionResult.error;
        if (unionClubsResult.error) throw unionClubsResult.error;
        const unionData = unionResult.data;
        const unionClubs = unionClubsResult.data;

        if (!isCurrent()) return;
        setUnionName(unionData?.name || 'Union');
        const cIds = (unionClubs || []).map((c: any) => c.club_id).filter(Boolean);
        if (cIds.length === 0) {
          setTournaments([]);
          setTables([]);
          setLoading(false);
          return;
        }

        // Parallel load
        const [tournamentResult, tableResult, bbjResult] = await Promise.all([
          // PRIVACY FIX 2026-08-19: this listed tournaments by member club id,
          // so every club's PRIVATE tournaments were exposed union-wide. The
          // union lobby shows union-OWNED games only; private club games carry
          // union_id = NULL and are visible solely inside their own club.
          Promise.all([
            fetchAllRows<UnionTournament>(
              (from, to) =>
                readMttArtworkProjection<UnionTournament[]>((extra) =>
                  supabase
                    .from('tournaments')
                    .select(
                      'id, name, status, format_contract, tournament_type, variant, min_players, table_size, satellite_seats, satellite_target_id, satellite_target, free_buy, buy_in_amount, buy_in_fee, guaranteed_prize, starting_chips, current_players, max_players, start_time, started_at, current_level, late_reg_levels, late_reg_mins, rebuy_levels, prize_pool_finalized, prize_pool, club_id, is_xmtt, is_bounty, is_pko, is_mystery_bounty, bounty_amount, is_rebuy, is_reentry, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, union_id, game_type, clubs(name)' +
                        extra
                    )
                    .eq('union_id', targetUnion)
                    // Seek the live statuses instead of filtering the entire union archive.
                    // Include every nonterminal tournaments_status_check value, even
                    // between playing days and while a result is being settled.
                    .in('status', [
                      'ANNOUNCED',
                      'REGISTERING',
                      'LATE_REG',
                      'RUNNING',
                      'COMPLETING',
                      'BAGGED',
                    ])
                    // A registration opening mid-read must not reorder pages.
                    .order('start_time', { ascending: true })
                    .order('id', { ascending: true })
                    .range(from, to)
                ),
              { label: 'Union Games Tournaments', pageSize: 200 }
            ),
            readMttArtworkProjection<UnionTournament[]>((extra) =>
              supabase
                .from('tournaments')
                .select(
                  'id, name, status, format_contract, tournament_type, variant, min_players, table_size, satellite_seats, satellite_target_id, satellite_target, free_buy, buy_in_amount, buy_in_fee, guaranteed_prize, starting_chips, current_players, max_players, start_time, started_at, current_level, late_reg_levels, late_reg_mins, rebuy_levels, prize_pool_finalized, prize_pool, club_id, is_xmtt, is_bounty, is_pko, is_mystery_bounty, bounty_amount, is_rebuy, is_reentry, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, union_id, game_type, clubs(name)' +
                    extra
                )
                .eq('union_id', targetUnion)
                .in('status', ['COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED'])
                .order('start_time', { ascending: false })
                .order('id', { ascending: false })
                .limit(50)
            ),
          ]).then(([active, history]) => {
            if (history.error) throw history.error;
            return [...active, ...(history.data || [])];
          }),
          supabase
            .from('tables')
            .select(
              'id, name, status, game_type, game_variant, small_blind, big_blind, max_players, current_players, club_id, union_id'
            )
            .eq('union_id', targetUnion)
            // Cash lobby hygiene: no tournament tables, no closed/deleted rows.
            .is('tournament_id', null)
            .eq('is_deleted', false)
            .neq('status', 'closed')
            .order('current_players', { ascending: false })
            .limit(200),
          supabase.rpc('get_bbj_pool', { p_union_id: targetUnion }).maybeSingle(),
        ]);

        if (tableResult.error) throw tableResult.error;
        if (bbjResult.error) throw bbjResult.error;
        const tournData = tournamentResult;
        const tableData = tableResult.data;
        const bbjData = bbjResult.data;

        if (!isCurrent()) return;

        // Sort tournaments: registering first, then running, then completed
        const statusOrder: Record<string, number> = {
          registering: 0,
          announced: 1,
          running: 2,
          completed: 3,
          cancelled: 4,
        };
        /* The shared start order (owner 2027-01-01,
           src/lib/tournamentStartOrder.ts): late registration open on top,
           then strictly by start time, name, id; closed running events below;
           finished ones last, newest first. This list used to rank by raw
           status, which put a RUNNING event with late registration open under
           every REGISTERING one, and left equal starts in fetch order. */
        const orderNow = Date.now();
        const active: any[] = [];
        const finished: any[] = [];
        for (const row of tournData || [])
          ((statusOrder[row.status?.toLowerCase()] ?? 5) < 3 ? active : finished).push(row);
        const sorted = [
          ...sortTournamentsByStart(active, orderNow, tournamentStartsWhenFull),
          ...sortFinishedTournamentsNewestFirst(finished),
        ];

        setTournaments(sorted);
        setTables(tableData || []);
        setBbjPool(bbjData as BBJPool | null);
        setLoadError(null);
      } catch (error) {
        reportError(error, 'UnionGamesPage.load');
        if (isCurrent() && !isSilent) {
          setLoadError('Union Games Could Not Be Loaded. No Game Counts Were Changed.');
        }
      } finally {
        if (requestVersionRef.current === requestId) loadingRef.current = false;
        if (isCurrent()) setLoading(false);
      }
    },
    [mountedRef, unionId]
  );

  // Init
  useEffect(() => {
    if (!user) return;
    if (unionRef && resolutionStatus === 'loading') return;
    let isMounted = true;
    const init = async () => {
      try {
        setAuthorityError(null);
        let targetUnion = paramUnionId || searchParams.get('union') || searchParams.get('unionId');

        if (!targetUnion && !unionRef) {
          // Find user's union through their club membership
          const { data: mem, error: membershipError } = await supabase
            .from('club_members')
            .select('club_id')
            .eq('user_id', user.id)
            .limit(1)
            .maybeSingle();
          if (membershipError) throw membershipError;
          if (mem?.club_id) {
            const { data: uc, error: unionClubError } = await supabase
              .from('union_clubs')
              .select('union_id')
              .eq('club_id', mem.club_id)
              .limit(1)
              .maybeSingle();
            if (unionClubError) throw unionClubError;
            targetUnion = uc?.union_id || null;
          }
        }

        if (targetUnion && isMounted) {
          activeUnionRef.current = targetUnion;
          setUnionId(targetUnion);
          const operator = await unionService.isUnionAdmin(targetUnion, user.id);
          if (!isMounted) return;
          setCanManageGames(operator);
          await loadUnionData(targetUnion);
        } else if (isMounted) {
          toast.error('No Union Found');
          setLoading(false);
        }
      } catch (error) {
        reportError(error, 'UnionGamesPage.management_authority');
        if (!isMounted) return;
        setCanManageGames(false);
        setAuthorityError('Union Game Management Access Could Not Be Verified. Please Try Again.');
        setLoading(false);
      }
    };
    void init();
    return () => {
      isMounted = false;
    };
  }, [user?.id, paramUnionId, unionRef, resolutionStatus, searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bus updates (debounced, visibility-gated; public.tournaments is excluded from
  // supabase_realtime per 20260919141903 so no dead postgres_changes channel is opened)
  useEffect(() => {
    if (!unionId) return;
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadUnionData(unionId, { silent: true });
    };
    const unsubs = [
      masterBus.subscribeDebounced('TOURNAMENT_REGISTERED', refresh, 500),
      masterBus.subscribeDebounced('TABLE_UPDATED', refresh, 500),
    ];

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [unionId, loadUnionData]);

  useVisibilityRefresh(async () => {
    if (unionId) void loadUnionData(unionId, { silent: true });
  });

  // Filtered tournaments
  const filteredTournaments = useMemo(() => {
    if (tournFilter === 'all') return tournaments;
    return tournaments.filter((t) => t.status?.toLowerCase() === tournFilter);
  }, [tournaments, tournFilter]);

  // Table grouping
  const activeTables = useMemo(() => tables.filter((t) => (t.current_players || 0) > 0), [tables]);
  const emptyTables = useMemo(() => tables.filter((t) => (t.current_players || 0) === 0), [tables]);

  // Register / Unregister
  /**
   * Dan 2026-08-25 (binding): one confirmation per buy-in — and this page had
   * ZERO. Direct `registerPlayer`, one tap, chips gone, while `registerMtt`
   * sat destructured and unused at the top of the file.
   *
   * Routed through the shared hook. `club_id` is carried because a union game
   * is bought with the chips of the club the player entered through, and the
   * balance on the card has to be read against that same club or it can refuse
   * a player who is perfectly well funded.
   */
  const handleRegister = async (tournamentId: string) => {
    if (!user) return;
    const t = tournaments.find((x) => x.id === tournamentId);
    if (!t) {
      toast.error('That Tournament Is No Longer Listed');
      return;
    }
    await registerMtt(
      {
        id: t.id,
        artworkTournament: t,
        union_id: t.union_id ?? null,
        name: t.name,
        buy_in_amount: Number((t as any).buy_in_amount ?? (t as any).buy_in ?? 0),
        buy_in_fee: Number((t as any).buy_in_fee ?? 0),
        free_buy: t.free_buy ?? null,
        tournament_type: t.tournament_type ?? null,
        start_time: (t as any).start_time ?? null,
        startsWhenFull: tournamentStartsWhenFull(t),
        /* Deliberately NOT `t.club_id`. A union-owned tournament carries the
           UNION container in that column, and a union id handed to
           `fn_player_spendable_balance` resolves to no wallet at all. Null lets
           the hook fall back to the player's ambient club, which is the club
           they entered through and the one that will actually be charged. */
        club_id: null,
        bounty_amount: (t as any).is_bounty ? (t as any).bounty_amount || 0 : 0,
        is_pko: !!(t as any).is_pko,
        is_mystery_bounty: !!(t as any).is_mystery_bounty,
        status: t.status,
      },
      () => loadUnionData(unionId || undefined)
    );
  };

  const handleUnregister = async (tournamentId: string) => {
    if (!user || unregisteringId) return;
    setUnregisteringId(tournamentId);
    try {
      // unregisterPlayer handles buy-in refund, status validation, CAS deletion, and rollback
      const result = await tournamentService.unregisterPlayer(tournamentId, user.id);
      if (!mountedRef.current) return;
      toast.success(tournamentUnregisterSuccessText(result));
      void loadUnionData(unionId || undefined, { silent: true });
    } catch (err: any) {
      if (mountedRef.current) toast.error(err.message);
    } finally {
      if (mountedRef.current) setUnregisteringId(null);
    }
  };

  if (loading) return <PageSkeleton variant="dashboard" />;

  if (authorityError) {
    return (
      <div className={styles.page}>
        <div role="alert">{authorityError}</div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={styles.page}>
        <ErrorState message={loadError} onRetry={() => void loadUnionData(unionId || undefined)} />
      </div>
    );
  }

  return (
    <div
      className={`${styles.page} arena-workspace`}
      data-arena-surface="lobby-board"
      data-lobby-view="cards"
    >
      <ArenaWorkspaceHeader
        area="dashboard"
        title="Union Games"
        context={unionName}
        subtitle={
          <>
            <span>Union Overview</span>
            <span>Games Today</span>
          </>
        }
        summary="Browse Union Tables, Tournaments And The Shared Bad Beat Jackpot."
      />
      <ArenaReadings
        className="lobby-totals"
        label="Union Games"
        readings={[
          {
            id: 'events',
            label: 'Active Events',
            value: fmt(
              tournaments.filter((t) =>
                ['registering', 'running'].includes(t.status?.toLowerCase())
              ).length
            ),
            tone: 'live',
          },
          { id: 'tables', label: 'Live Tables', value: fmt(activeTables.length) },
          {
            id: 'players',
            label: 'Seated',
            value: fmt(tables.reduce((sum, t) => sum + (t.current_players || 0), 0)),
          },
        ]}
      />
      {/* Tabs */}
      <nav className="arena-switch lobby-tabs" aria-label="Union Games">
        <button aria-pressed={tab === 'tournaments'} onClick={() => setTab('tournaments')}>
          Tournaments <span className={styles.tabBadge}>{tournaments.length}</span>
        </button>
        <button aria-pressed={tab === 'tables'} onClick={() => setTab('tables')}>
          Tables <span className={styles.tabBadge}>{tables.length}</span>
        </button>
        <button aria-pressed={tab === 'bbj'} onClick={() => setTab('bbj')}>
          BBJ Pool
        </button>
      </nav>
      <div className="arena-switch lobby-links">
        {unionId && canManageGames && (
          <>
            <Link
              to={`/unions/${unionRef || unionId}/table-management`}
              className={styles.btnGhost}
            >
              Table Management
            </Link>
            <GameCreationActions
              managementPath={`/unions/${unionRef || unionId}/table-management`}
              compact
            />
          </>
        )}
        {unionId && (
          <Link to={`/unions/${unionRef || unionId}`} className={styles.btnGhost}>
            Union
          </Link>
        )}
        <Link to="/" className={styles.btnGhost}>
          Lobby
        </Link>
        <button onClick={() => loadUnionData(unionId || undefined)} className={styles.btnGhost}>
          Refresh
        </button>
      </div>
      {bbjPool && tab !== 'bbj' && (
        <button type="button" className="arena-meter lobby-jackpot" onClick={() => setTab('bbj')}>
          BBJ Pool <b>{jackpotChips(bbjPool.total_pool)}</b>
        </button>
      )}

      {/* ═══════════ TAB: TOURNAMENTS ═══════════════ */}
      {tab === 'tournaments' && (
        <div className={styles.section}>
          {/* Filter */}
          <div className="arena-switch lobby-tabs">
            {(['all', 'registering', 'running', 'completed'] as const).map((f) => (
              <button
                key={f}
                aria-pressed={tournFilter === f}
                onClick={() => setTournFilter(f)}
                style={{ textTransform: 'capitalize' }}
              >
                {f}
              </button>
            ))}
          </div>

          {filteredTournaments.length === 0 ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>★</span>
              <span className={styles.emptyText}>No Tournaments Match The Filter.</span>
            </div>
          ) : (
            <div className={styles.cardList}>
              {filteredTournaments.map((t) => (
                <div key={t.id} className={`${styles.tournCard} arena-case`}>
                  <div className={`${styles.tournHeader} lobby-scene`}>
                    <div>
                      <div className={styles.tournName}>
                        {formatTournamentTitle(mttTitle(t, t.name)) || 'Tournament'}
                      </div>
                      <div className={styles.tournClub}>
                        {(Array.isArray(t.clubs) ? t.clubs[0]?.name : t.clubs?.name) || ''}{' '}
                        {t.is_xmtt && <span className={styles.xmttBadge}>XMTT</span>}
                      </div>
                    </div>
                    <StatusBadge status={t.status} />
                  </div>
                  <div className={styles.tournMeta}>
                    <span>
                      {' '}
                      {fmtChips(
                        chipCents(Number(t.buy_in_amount || 0) + Number(t.buy_in_fee || 0))
                      )}
                    </span>
                    <span>
                      {t.current_players || 0}
                      {getTournamentEntryCapacity(t) !== null ? `/${t.max_players}` : ''}
                    </span>
                    <span>
                      {' '}
                      {tournamentStartsWhenFull(t)
                        ? 'When Full'
                        : `${formatDate(t.start_time || null)} CT`}
                    </span>
                    {t.guaranteed_prize ? <span>{fmtChips(t.guaranteed_prize)} GTD</span> : null}
                    {t.starting_chips ? (
                      <span>{fmtChips(t.starting_chips)} Starting Stack</span>
                    ) : null}
                    {t.is_bounty && t.bounty_amount ? (
                      <span>{fmtChips(t.bounty_amount)} Bounty</span>
                    ) : null}
                    {!t.is_rebuy && !t.is_reentry && !t.add_on_available ? (
                      <span>Freezeout</span>
                    ) : null}
                    {t.prize_pool ? <span> {fmtChips(wholePrizePool(t.prize_pool))}</span> : null}
                  </div>
                  <div className={styles.tournActions}>
                    <Link to={`/tournaments/${t.id}`} className={styles.btnGhost}>
                      View Details
                    </Link>
                    {t.status?.toLowerCase() === 'registering' ? (
                      <>
                        <button
                          onClick={() => handleRegister(t.id)}
                          disabled={
                            isRegisteringMtt || unregisteringId === t.id || entryHeld !== undefined
                          }
                          className={styles.btnRegister}
                        >
                          {isRegisteringMtt ? 'Registering...' : (entryHeld ?? 'Register')}
                        </button>
                        <button
                          onClick={() => handleUnregister(t.id)}
                          disabled={isRegisteringMtt || unregisteringId === t.id}
                          className={styles.btnGhost}
                        >
                          {unregisteringId === t.id ? 'Unregistering...' : 'Unregister'}
                        </button>
                      </>
                    ) : tournamentEntryWindowOpen(t, Date.now()) ? (
                      <button
                        onClick={() => handleRegister(t.id)}
                        disabled={
                          isRegisteringMtt ||
                          unregisteringId === t.id ||
                          entryHeld !== undefined ||
                          isTournamentEntryUnavailable(t, t.current_players ?? 0)
                        }
                        className={styles.btnRegister}
                      >
                        {isRegisteringMtt ? 'Registering...' : (entryHeld ?? 'Late Register')}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ═══════════ TAB: TABLES ═══════════════════ */}
      {tab === 'tables' && (
        <div className={styles.section}>
          {tables.length === 0 ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>▦</span>
              <span className={styles.emptyText}>No Tables Running Across Union Clubs.</span>
            </div>
          ) : (
            <>
              {activeTables.length > 0 && (
                <>
                  <h3 className={styles.subsectionTitle}>Active Tables ({activeTables.length})</h3>
                  <div className="lobby-rows">
                    {activeTables.map((table) => (
                      <Link key={table.id} to={`/table/${table.id}`} className="lobby-row">
                        <strong>{table.name}</strong>
                        <span>
                          {table.small_blind}/{table.big_blind} · {table.game_variant || 'NLH'}
                        </span>
                        <b>
                          {table.current_players || 0}/{table.max_players}
                        </b>
                      </Link>
                    ))}
                  </div>
                </>
              )}

              {emptyTables.length > 0 && (
                <>
                  <h3 className={styles.subsectionTitle} style={{ marginTop: 24 }}>
                    Empty Tables ({emptyTables.length})
                  </h3>
                  <div className="lobby-rows">
                    {emptyTables.map((table) => (
                      <Link key={table.id} to={`/table/${table.id}`} className="lobby-row">
                        <strong>{table.name}</strong>
                        <span>
                          {table.small_blind}/{table.big_blind} · {table.game_variant || 'NLH'}
                        </span>
                        <b>
                          {table.current_players || 0}/{table.max_players}
                        </b>
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* ═══════════ TAB: BBJ POOL ═════════════════ */}
      {tab === 'bbj' && (
        <div className={styles.section}>
          {!bbjPool ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>◆</span>
              <span className={styles.emptyText}>
                Bad Beat Jackpot Is Not Enabled For This Union.
              </span>
            </div>
          ) : (
            <div className={styles.bbjContainer}>
              <div className={styles.bbjPoolCard}>
                <div className={styles.bbjLabel}>Current BBJ Pool</div>
                <div className={styles.bbjAmount}>{jackpotChips(bbjPool.total_pool)}</div>
                <div className={styles.bbjSublabel}>Bad Beat Jackpot</div>
              </div>

              <div className={styles.statsGrid}>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>{fmt(bbjPool.qualifying_hands)}</div>
                  <div className={styles.statLabel}>Qualifying Hands</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>
                    {cutFixed(bbjPool.contribution_rate * 100, 1)}%
                  </div>
                  <div className={styles.statLabel}>Contribution Rate</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>
                    {bbjPool.last_hit ? formatDate(bbjPool.last_hit) : 'Never'}
                  </div>
                  <div className={styles.statLabel}>Last Hit</div>
                </div>
              </div>

              <div className={styles.bbjInfo}>
                <h3>How The Bad Beat Jackpot Works</h3>
                <ul>
                  <li>A Small Percentage Of Each Eligible Pot Is Contributed To The BBJ Pool</li>
                  <li>
                    When A Qualifying Hand Occurs (E.G., Quad Jacks Beaten), The Pool Is Distributed
                  </li>
                  <li>
                    The Loser (Bad Beat) Receives The Largest Share, Followed By The Winner, And
                    Remaining Table Players
                  </li>
                  <li>All Clubs In The Union Participate In And Benefit From The Shared Jackpot</li>
                </ul>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
