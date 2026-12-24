/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE MUST MOVE LOBBY, ON THE FELT (Dan 2026-09-05)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan: the list "SHOULD BE JUST LIKE THE TOURNAMENTS WITH A BOX IN THE RIGHT
 * CORNER TO CLICK TO SEE ALL TABLES, CHIP STACKS, HOW MANY PLAYERS ETC", and
 * "THEY SHOULD BE ABLE TO DO THIS BY OPENING THE 'MUST MOVE LOBBY' WHERE THEY
 * SHOULD BE ABLE TO SEE ALL GAMES PLAYING AND THEN 'REQUEST A SEAT CHANGE'".
 *
 * A 75vw panel on the right on desktop, a 75dvh sheet on a phone, laid out
 * by MustMoveLobbyModal.css alone (2026-12-23). Everything shown comes
 * from ONE read, fn_cash_game_lobby, polled every five seconds while open -
 * the same cadence as the controller's tick, so the lobby is never more than
 * one tick behind the board.
 *
 * What it shows, top to bottom:
 *   - the game (name, style, stakes) with PLAYERS and TABLES, the waitlist;
 *   - YOUR SEAT: where you are, your place on the must-move list, and the
 *     seat change - available (Any Table / a specific table), listed (your
 *     number, Cancel), moving / swapping (after this hand), used;
 *   - every table: Main 1, Main 2 ... Feeder, with lifecycle, seated / max,
 *     every chair's name and stack, the seat-change queue on that table,
 *     and REQUEST on the tables you may change to;
 *   - the must-move list: the order players joined the game, everyone not
 *     yet on Main 1. Position 1 takes the next Main 1 seat.
 *
 * AUDIT 2026-09-09 (lane H): a failed read prints house copy, never the
 * database's code (mustMoveLobbyCopy.ts), and a game that is gone drops its
 * figures rather than showing a lobby for a ghost; the seat-change note
 * yields to ANY pending move, whatever its reason, because the sentence
 * above it already says where the player is going; JOIN GAME no longer
 * borrows the close class (metallic-popups.css painted it as steel close
 * hardware); and the panel is on the #SmarterCasinoRealism chassis
 * (MustMoveLobbyModal.css says what that is and what it is not yet).
 */

import { withFreezeTime } from '../../hooks/useEntryFreeze';
import { masterBus } from '../../core/MasterBus';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cashQueueFeedback } from './cashQueueFeedback';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useUserStore } from '../../stores/useUserStore';
import {
  cancelSeatChange,
  isMainOne,
  joinCashGame,
  joinGameRefusalText,
  joinOrderRows,
  leaveCashGameWaitlist,
  lobbySeatStatusBadge,
  lobbyTableChips,
  lobbyTableLabel,
  mustMoveListRows,
  waitingListRows,
  pendingMoveNotice,
  requestSeatChange,
  resolveLobbyKickAuthority,
  seatChangeOutcomeText,
  seatChangeRefusalText,
  waitlistedText,
  type LobbyTable,
} from '../../services/cashGameLobby';
import type { SeatOccupancyTarget } from '../../services/SeatLeaveIntent';
import { isLightningMode } from '../../lightning/lightningLobby';
import { formatChips } from '../../lib/utils';
import { exactChips, formatPrizeAtUnit } from '../../utils/format';
import { CASH_TEMPLATES, cashTemplateKey } from '../../config/cashGames';
import { useToast } from '../common/Toast';
import { lobbyKickErrorText, lobbyReadErrorText } from './mustMoveLobbyCopy';
import { useCashGameLobby } from './useCashGameLobby';
import { useLobbyAvatars } from './useLobbyAvatars';
import { getAvatarWithFallback, handleAvatarImageError } from '../../utils/avatarGenerator';
import { formatTime } from '../../lib/date';
import './MustMoveLobbyModal.css';

export const MUST_MOVE_LOBBY_POLL_MS = 5000;

export interface MustMoveLobbyModalProps {
  isOpen: boolean;
  asset?: 'chips' | 'diamonds';
  lightning?: boolean;
  seatChangeEnabled?: boolean;
  gameId: string | null | undefined;
  /** The table the viewer is looking at (highlighted in the list). */
  currentTableId: string | null | undefined;
  /** Optional owning club id used when lobby.game.club_id is absent. */
  clubId?: string | null;
  /** Optional explicit table/cluster union scope (null = club-only, undefined = unknown). */
  unionId?: string | null;
  /** Optional explicit override for admin kick controls; defaults to fail-closed lookup. */
  canKickPlayers?: boolean;
  /** Open Lightning pool session ready for the seated player after conversion. */
  readyLightningSessionId?: string | null;
  /** Close the lobby and enter the ready Lightning room. */
  onViewLightningGame?: () => void;
  onClose: () => void;
  /**
   * JOIN GAME FROM THE LOBBY (Dan 2026-09-05): "if a player 'views table' or
   * is in the 'lobby' of a must move game, there should be a button next to
   * close that said 'Join Game'." The game door picks the table; this carries
   * the viewer to it. A surface with no way to move the viewer may omit it -
   * the door still holds the place and the toast still says where.
   */
  onGoToTable?: (tableId: string) => void;
}

function lifecycleLabel(t: LobbyTable): string {
  if (t.lifecycle === 'opening') return 'Opening';
  if (t.lifecycle === 'breaking') return 'Closing';
  if (t.status === 'running' || t.status === 'active') return 'Running';
  return 'Waiting';
}

export function MustMoveLobbyModal(props: MustMoveLobbyModalProps) {
  const {
    isOpen,
    asset: rawAsset,
    lightning = false,
    seatChangeEnabled = true,
    gameId,
    currentTableId,
    clubId = null,
    unionId,
    canKickPlayers,
    readyLightningSessionId = null,
    onViewLightningGame,
    onClose,
    onGoToTable,
  } = props;
  // Distinguish an explicitly passed unresolved `asset={undefined}` (e.g. a
  // Diamond Lightning room still resolving useLightningFundingArena) from
  // callers that omit the prop altogether.
  const hasExplicitAssetProp = 'asset' in props;
  const resolvedAsset: 'chips' | 'diamonds' | undefined = hasExplicitAssetProp ? rawAsset : 'chips';
  const displayAsset: 'chips' | 'diamonds' = resolvedAsset ?? 'chips';
  const formatAmount = (amount: number) =>
    displayAsset === 'diamonds' ? formatPrizeAtUnit(amount, 100) : formatChips(amount);
  /** An average stack is whole chips, never decimals (Dan 2026-11-14). */
  const formatAverageStack = (amount: number) =>
    displayAsset === 'diamonds'
      ? formatPrizeAtUnit(Math.trunc(amount), 100)
      : exactChips(Math.trunc(amount));
  const dialogRef = useFocusTrap<HTMLDivElement>(isOpen, '.mml-close');
  const toast = useToast();
  const storeViewerId = useUserStore((state) => state.user?.id ?? null);
  const {
    lobby,
    error: readError,
    busy,
    load,
    beginAction,
  } = useCashGameLobby(gameId, isOpen, MUST_MOVE_LOBBY_POLL_MS);
  const playerIds = useMemo(
    () => [
      ...(lobby?.tables ?? []).flatMap((t) => t.seats.flatMap((s) => s.user_id ?? [])),
      ...(lobby?.waitlist?.players ?? []).map((p) => p.user_id),
    ],
    [lobby]
  );
  const avatars = useLobbyAvatars(playerIds, isOpen, lobby);
  const face = (userId: string, name: string) => (
    <img
      key={avatars.get(userId) ?? 'default'}
      className="mml-avatar"
      src={getAvatarWithFallback(avatars.get(userId), userId, name, 32)}
      alt=""
      loading="lazy"
      decoding="async"
      onError={handleAvatarImageError}
    />
  );
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const error = readError ? lobbyReadErrorText(readError) : null;

  const effectiveClubId = lobby?.game?.club_id ?? clubId ?? null;
  const effectiveUnionId = lobby?.game?.union_id !== undefined ? lobby.game.union_id : unionId;
  const viewerId = lobby?.me?.user_id ?? storeViewerId ?? null;
  const [resolvedCanKick, setResolvedCanKick] = useState(false);
  const [kickConfirmKey, setKickConfirmKey] = useState<string | null>(null);

  useEffect(() => {
    if (canKickPlayers !== undefined) {
      setResolvedCanKick(Boolean(canKickPlayers));
      return;
    }
    setResolvedCanKick(false);
    if (!isOpen || !gameId || !viewerId || resolvedAsset === undefined) return;
    if (resolvedAsset !== 'diamonds' && !effectiveClubId && !effectiveUnionId) return;
    let active = true;
    void resolveLobbyKickAuthority({
      userId: viewerId,
      clubId: effectiveClubId,
      unionId: effectiveUnionId,
      asset: resolvedAsset,
    }).then((allowed) => {
      if (active) setResolvedCanKick(allowed);
    });
    return () => {
      active = false;
    };
  }, [canKickPlayers, isOpen, gameId, viewerId, effectiveClubId, effectiveUnionId, resolvedAsset]);

  const canKick = canKickPlayers !== undefined ? Boolean(canKickPlayers) : resolvedCanKick;

  useEffect(() => {
    if (!isOpen || !canKick || !gameId) setKickConfirmKey(null);
  }, [isOpen, canKick, gameId]);

  const safeClose = () => {
    if (!busyRef.current) onCloseRef.current();
  };

  // Escape closes when idle; never dismiss while a seat-change or join action is in flight.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (busyRef.current) return;
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const tableById = new Map<string, LobbyTable>();
  for (const t of lobby?.tables ?? []) tableById.set(t.id, t);
  const labelFor = (id: string | null | undefined): string | null => {
    if (!id) return null;
    const t = tableById.get(id);
    return t ? lobbyTableLabel(t, lobby?.front_table_id ?? null) : null;
  };

  const request = async (toTableId: string | null) => {
    if (!gameId) return;
    const action = beginAction();
    if (!action) return;
    busyRef.current = true;
    try {
      const r = await requestSeatChange(gameId, toTableId);
      if (!action.isCurrent()) return;
      toast.success(
        seatChangeOutcomeText(r, labelFor(r.to_table_id) ?? (toTableId ? null : 'Any Table'))
      );
      await load();
    } catch (err) {
      if (action.isCurrent()) toast.warning(seatChangeRefusalText(err));
    } finally {
      busyRef.current = false;
      action.finish();
    }
  };

  const cancel = async () => {
    if (!gameId) return;
    const action = beginAction();
    if (!action) return;
    busyRef.current = true;
    try {
      const r = await cancelSeatChange(gameId);
      if (!action.isCurrent()) return;
      toast.info(r.cancelled > 0 ? 'Seat Change Request Cancelled.' : 'Nothing To Cancel.');
      await load();
    } catch (err) {
      if (action.isCurrent()) toast.warning(seatChangeRefusalText(err));
    } finally {
      busyRef.current = false;
      action.finish();
    }
  };

  const leaveWaitlist = async () => {
    if (!gameId) return;
    const action = beginAction();
    if (!action) return;
    busyRef.current = true;
    try {
      const result = await leaveCashGameWaitlist(gameId);
      if (!action.isCurrent()) return;
      toast.info(
        result.cancelled + result.released_offers > 0
          ? 'You Have Left The Waiting List.'
          : 'You Are Already Off The Waiting List.'
      );
      await load();
    } catch {
      if (action.isCurrent()) toast.warning('Could Not Leave The Waiting List. Please Try Again.');
    } finally {
      busyRef.current = false;
      action.finish();
    }
  };

  /**
   * JOIN GAME. One call to the game door (fn_cash_game_join): it picks the
   * shortest table with an unreserved chair and answers with it, or holds the
   * caller's place on the waitlist. Nothing here chooses a table - the door
   * does, so the lobby and the felt can never disagree about where a player
   * belongs. The buy-in stays the table's own door once we arrive.
   */
  const join = async () => {
    if (!gameId) return;
    const action = beginAction();
    if (!action) return;
    busyRef.current = true;
    try {
      const r = await joinCashGame(gameId);
      if (!action.isCurrent()) return;
      if (r.action === 'waitlisted') {
        masterBus.emit('WAITLIST_CHANGED', undefined);
        toast.info(waitlistedText(r));
        await load();
      } else if (r.table_id) {
        /* THE DOOR SAYS WHERE, EVERY TIME (2026-09-06). This used to close and
           navigate in silence, which reads as "nothing happened" in two real
           cases: a surface that passes no `onGoToTable`, and a door that seats
           you at the table you are ALREADY looking at (TablePage's handler
           returns early on `dest === tableId`). The seat is reserved
           server-side either way and the buy-in door is the table's own, so the
           player has to be told which table is now theirs. */
        toast.success(`Seat Reserved At ${labelFor(r.table_id) ?? r.table_name ?? 'Your Table'}.`, {
          vital: true,
        });
        onClose();
        onGoToTable?.(r.table_id);
      } else {
        /* A REFUSAL THAT DOES NOT THROW IS STILL A REFUSAL. fn_cash_game_join
           can answer `{ok:false}` with no table and no waitlist place; the
           button used to swallow that and look broken. */
        toast.warning(await withFreezeTime(joinGameRefusalText(new Error(String(r.action ?? '')))));
        await load();
      }
    } catch (err) {
      const text = await withFreezeTime(joinGameRefusalText(err));
      if (action.isCurrent()) toast.warning(text);
    } finally {
      busyRef.current = false;
      action.finish();
    }
  };

  const kick = async (tableId: string, targetUserId: string, target?: SeatOccupancyTarget) => {
    if (!canKick || !tableId || !targetUserId) return;
    const action = beginAction();
    if (!action) return;
    busyRef.current = true;
    try {
      const { tableService } = await import('../../services/TableService');
      const removal = target
        ? await tableService.kickPlayer(
            tableId,
            targetUserId,
            'Removed from game lobby by admin',
            target
          )
        : await tableService.kickPlayer(tableId, targetUserId, 'Removed from game lobby by admin');
      if (!action.isCurrent()) return;
      if (removal.deferred) {
        toast.info('Removal Accepted. Cashout Is Pending Until The Hand Finishes.');
      } else {
        toast.success('Player Removed From The Table.');
      }
      setKickConfirmKey(null);
      await load();
    } catch (err) {
      if (action.isCurrent()) toast.error(lobbyKickErrorText(err));
    } finally {
      setKickConfirmKey(null);
      busyRef.current = false;
      action.finish();
    }
  };

  if (!isOpen || !gameId) return null;

  const me = lobby?.me ?? null;
  const game = lobby?.game ?? null;
  /* A CLASSIC GAME NEVER MOVES ITS PLAYERS (Dan 2026-10-24: "PLAYERS SHOULD
     NOT BE MOVING ON CLASSIC GAMES PERIOD"). The database says so itself
     (game.never_moves_players, 20261024213758) and refuses every automatic
     move, so this lobby shows no Must Move List, no place on it and no Must
     Move figure: none of them would ever move anyone. It is the game's lobby;
     the tables, the waiting list and the player's own seat change stay. */
  /* THE GAME SAYS WHAT MODE IT IS IN, NOT THE SURFACE THAT OPENED THIS (Dan
     2026-12-23). The `lightning` prop is true only inside a Lightning room; the
     same live Lightning game opened from its table read as a Must Move game,
     with a list that moves nobody and Request buttons the database refuses
     (fn_cash_seat_change_request: any mode but must_move). The reply carries
     the mode, so the reply decides. */
  const clusterMode = lobby?.lightning?.cluster_mode ?? null;
  const isLightningGame = lightning || isLightningMode(clusterMode);
  const neverMoves = isLightningGame || game?.never_moves_players === true;
  const lobbyTitle = neverMoves ? 'Game Lobby' : 'Must Move Lobby';
  const styleLabel = game
    ? (CASH_TEMPLATES.find((t) => t.id === cashTemplateKey(String(game.template_name ?? '')))
        ?.label ?? null)
    : null;
  const playersTotal = (lobby?.tables ?? []).reduce((n, t) => n + Number(t.seated ?? 0), 0);
  const tablesOpen = (lobby?.tables ?? []).length;
  const myTableId = me?.table_id ?? null;
  /* LIGHTNING 2.0 PHASE 3. The server says which table is the main game - a
     Lightning-capable Cluster begins as a single feeder and has no Main 1 at
     all - and this mirrors fn_cash_seat_change_request's own refusal, so the
     button and the door cannot disagree about what they forbid.
     UPWARD LADDER HARDENING (2026-11-24): open-chair seat changes upward into
     any Main (Feeder -> Main N, or Main N -> Main M with N > M) are forbidden
     by fn_cash_seat_change_plan (must-move order only), and swaps require a
     live table (never 'opening'). Excluding both here prevents clicking
     Request from silently burning the player's one-per-stay seat_change_used_at. */
  const frontTableId = lobby?.front_table_id ?? null;
  const showSeatChange =
    !isLightningGame && seatChangeEnabled && (clusterMode === null || clusterMode === 'must_move');
  const meTable = myTableId ? (tableById.get(myTableId) ?? null) : null;
  const myRole = meTable?.role ?? me?.role ?? null;
  const myMainIndex = meTable?.main_index ?? me?.main_index ?? null;
  const isUpwardMainTarget = (t: LobbyTable): boolean =>
    t.role === 'main' &&
    (myRole === 'feeder' ||
      (myRole === 'main' &&
        myMainIndex != null &&
        t.main_index != null &&
        myMainIndex > t.main_index));
  const canRequestTo = (t: LobbyTable): boolean =>
    showSeatChange &&
    Boolean(me?.seat_change.available) &&
    !isMainOne(t, frontTableId) &&
    t.id !== myTableId &&
    t.lifecycle === 'live' &&
    !isUpwardMainTarget(t);
  /* A LIGHTNING GAME STILL KEEPS THE ORDER (Dan 2026-12-24). It has no Must
     Move List, because nobody moves while it runs, and hiding that list used to
     hide who joined first as well. The order outlives the mode, so it is shown. */
  const joinOrder = isLightningGame
    ? joinOrderRows(lobby?.tables, viewerId, lobby?.front_table_id ?? null)
    : [];
  const myJoinPosition = joinOrder.find((row) => row.me)?.position ?? null;
  const otherTablesExist = (lobby?.tables ?? []).some((t) => canRequestTo(t));

  return (
    <div className="mml-overlay" onClick={safeClose} role="presentation">
      <div
        ref={dialogRef}
        className="mml-panel"
        role="dialog"
        aria-modal="true"
        aria-label={lobbyTitle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mml-grab" aria-hidden="true">
          <span />
        </div>

        <div className="mml-header">
          <span className="mml-title">{lobbyTitle}</span>
          {/* JOIN GAME sits beside Close for anybody looking at this game
              without a chair in it - viewing a table, or opening the lobby
              from the game list. A seated player never sees it. */}
          {/* NOT the close class (audit 2026-09-09, lane H). It borrowed that class
              for the geometry, and metallic-popups.css paints every
              `[class*='-close']` inside a dialog as steel close hardware with
              !important - so the one action in the header wore the dismissal's
              dress and its blue never rendered. .mml-join carries its own
              geometry now and the illuminated pill face. */}
          {lobby && !lightning && !me?.seated && game?.enabled !== false && (
            <button
              type="button"
              className="mml-join"
              onClick={() => void join()}
              disabled={busy}
              aria-label="Join Game"
            >
              Join Game
            </button>
          )}
          <button
            type="button"
            className="mml-close"
            onClick={safeClose}
            disabled={busy}
            aria-label="Close"
          >
            Close
          </button>
        </div>

        <div className="mml-body">
          {readyLightningSessionId && onViewLightningGame && (
            <div className="mml-lightning-ready" role="status" data-testid="mml-lightning-ready">
              <span className="mml-lightning-ready-text">
                Your Game Is Now Lightning. Your Seat Is Ready.
              </span>
              <button
                type="button"
                className="mml-btn mml-btn--small"
                disabled={busy}
                onClick={onViewLightningGame}
              >
                View Game
              </button>
            </div>
          )}
          {error && <div className="mml-error">{error}</div>}
          {!lobby && !error && <div className="mml-loading">Reading The Game</div>}

          {lobby && game && (
            <>
              {/* ─── The game ─── */}
              <section className="mml-game">
                <div className="mml-game-name">{game.name}</div>
                <div className="mml-game-line">
                  {styleLabel && <span className="mml-style">{styleLabel}</span>}
                  <span className="mml-stakes">
                    {formatAmount(Number(game.sb))}/{formatAmount(Number(game.bb))}
                  </span>
                  <span className="mml-hand">{game.handedness} Max</span>
                </div>
                <div className="mml-figures">
                  <div className="mml-figure">
                    <span className="mml-figure-value">{playersTotal}</span>
                    <span className="mml-figure-label">Players</span>
                  </div>
                  <div className="mml-figure">
                    <span className="mml-figure-value">{tablesOpen}</span>
                    <span className="mml-figure-label">Tables</span>
                  </div>
                  <div className="mml-figure">
                    <span className="mml-figure-value">{lobby.waitlist?.waiting ?? 0}</span>
                    <span className="mml-figure-label">Waiting</span>
                  </div>
                  {!neverMoves && (
                    <div className="mml-figure">
                      <span className="mml-figure-value">{lobby.must_move_list.length}</span>
                      <span className="mml-figure-label">Must Move</span>
                    </div>
                  )}
                </div>
              </section>

              {/* ─── Your seat ─── */}
              {me?.seated && (
                <section className="mml-me">
                  <div className="mml-section-title">Your Seat</div>
                  <div className="mml-me-line">
                    {labelFor(me.table_id) ?? 'This Table'}
                    {me.seat_number ? `, Seat ${me.seat_number}` : ''}
                    {me.stack != null ? ` (${formatAmount(Number(me.stack))})` : ''}
                  </div>
                  {neverMoves ? (
                    myJoinPosition && (
                      <div className="mml-me-note">
                        You Are Number {myJoinPosition} In The Join Order.
                      </div>
                    )
                  ) : me.on_main_one ? (
                    <div className="mml-me-note">You Are In The Main Game.</div>
                  ) : me.must_move_position ? (
                    <div className="mml-me-note">
                      You Are Number {me.must_move_position} On The Must Move List.
                    </div>
                  ) : null}

                  {/* The same sentence the felt shows (CashClusterHUD), from
                      one helper, so the lobby and the table can never
                      disagree about where the player is going. */}
                  {me.pending_move && (
                    <div className="mml-me-move">{pendingMoveNotice(me.pending_move)}</div>
                  )}

                  {/* The seat change: once per stay, never from or to Main 1. */}
                  {showSeatChange && !me.on_main_one && (
                    <div className="mml-seat-change">
                      <div className="mml-section-title">Seat Change</div>
                      {me.seat_change.request ? (
                        <div className="mml-listed">
                          <span>
                            You Are Number {me.seat_change.request.position ?? '-'} On The List For{' '}
                            {labelFor(me.seat_change.request.to_table_id) ?? 'Any Table'}.
                          </span>
                          <button
                            type="button"
                            className="mml-btn mml-btn--ghost"
                            disabled={busy}
                            onClick={() => void cancel()}
                          >
                            Cancel Request
                          </button>
                        </div>
                      ) : me.seat_change.available ? (
                        <div className="mml-request-row">
                          <button
                            type="button"
                            className="mml-btn"
                            disabled={busy || !otherTablesExist}
                            onClick={() => void request(null)}
                          >
                            Request Any Table
                          </button>
                          <span className="mml-hint">
                            {otherTablesExist
                              ? 'Or Pick A Table Below. You May Change Once.'
                              : 'No Other Table To Change To Yet.'}
                          </span>
                        </div>
                      ) : me.pending_move ? null : (
                        <div className="mml-me-note">
                          {me.seat_change.used_at
                            ? 'Seat Change Used For This Game.'
                            : me.lifecycle === 'breaking'
                              ? 'This Table Is Closing.'
                              : 'Seat Change Not Available Right Now.'}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {!isLightningGame &&
                !me?.seated &&
                (me?.waitlist?.on_list || me?.waitlist?.reason === 'expired') && (
                  <section className="mml-me">
                    <div className="mml-section-title">Your Waiting List Place</div>
                    <div className="mml-me-line">
                      {me?.waitlist?.on_list && me.waitlist.position
                        ? `You Are Number ${me.waitlist.position} On The Waiting List.`
                        : me?.waitlist?.on_list
                          ? 'You Are On The Waiting List.'
                          : 'You Are Off The Waiting List.'}
                    </div>
                    {cashQueueFeedback(me?.waitlist?.reason) && (
                      <div className="mml-me-line" role="status">
                        {cashQueueFeedback(me?.waitlist?.reason)}
                      </div>
                    )}
                    <button
                      type="button"
                      className="mml-btn"
                      disabled={busy || !me?.waitlist?.on_list}
                      onClick={() => void leaveWaitlist()}
                    >
                      Leave Waiting List
                    </button>
                  </section>
                )}

              {/* ─── The tables ─── */}
              <section className="mml-tables">
                <div className="mml-section-title">Tables</div>
                {lobby.tables.length === 0 ? (
                  <div className="mml-me-note">
                    {game?.enabled === false
                      ? 'This Game Is Currently Closed.'
                      : 'No Tables Open Right Now. Join Game Opens One.'}
                  </div>
                ) : (
                  lobby.tables.map((t) => (
                    <div
                      key={t.id}
                      className={`mml-table${t.id === currentTableId ? ' mml-table--here' : ''}${t.lifecycle === 'breaking' ? ' mml-table--closing' : ''}`}
                    >
                      <div className="mml-table-head">
                        <span className="mml-table-name">
                          {lobbyTableLabel(t, lobby.front_table_id ?? null)}
                        </span>
                        <span className="mml-table-state">{lifecycleLabel(t)}</span>
                        <span className="mml-table-count">
                          {t.seated}/{t.max_players}
                        </span>
                        <span className="mml-table-stat" data-stat="average-stack">
                          <span className="mml-table-stat-label">Avg Stack</span>
                          <span className="mml-table-stat-value">
                            {formatAverageStack(lobbyTableChips(t).average)}
                          </span>
                        </span>
                        <span className="mml-table-stat" data-stat="total-chips">
                          <span className="mml-table-stat-label">Total Chips</span>
                          <span className="mml-table-stat-value">
                            {formatAmount(lobbyTableChips(t).total)}
                          </span>
                        </span>
                        {t.seat_change_queue > 0 && (
                          <span className="mml-table-queue">
                            {t.seat_change_queue} Waiting To Change Here
                          </span>
                        )}
                        {canRequestTo(t) && (
                          <button
                            type="button"
                            className="mml-btn mml-btn--small"
                            disabled={busy}
                            onClick={() => void request(t.id)}
                          >
                            Request
                          </button>
                        )}
                      </div>
                      <ul
                        className={`mml-seats${
                          t.seats.some((seat) => {
                            if (!seat?.user_id) return false;
                            const seatMine = Boolean(viewerId && viewerId === seat.user_id);
                            return (
                              Boolean(lobbySeatStatusBadge(seat)) || Boolean(canKick && !seatMine)
                            );
                          })
                            ? ' mml-seats--with-actions'
                            : ''
                        }`}
                      >
                        {Array.from({ length: t.max_players }, (_, i) => i + 1).map((n) => {
                          const s = t.seats.find((x) => x.seat_number === n);
                          const occupied = Boolean(s?.user_id);
                          const seatName = occupied ? (s?.alias ?? 'Player') : 'Open';
                          const mine = Boolean(s?.user_id && viewerId && viewerId === s.user_id);
                          const statusBadge = occupied ? lobbySeatStatusBadge(s) : null;
                          const showKick = Boolean(canKick && s?.user_id && !mine);
                          const seatKickKey = s?.user_id ? `${t.id}:${s.user_id}` : null;
                          const confirmingKick = Boolean(
                            showKick && seatKickKey && kickConfirmKey === seatKickKey
                          );
                          return (
                            <li
                              key={n}
                              className={`mml-seat${!occupied ? ' mml-seat--open' : ''}${mine ? ' mml-seat--me' : ''}${statusBadge || showKick ? ' mml-seat--with-actions' : ''}`}
                            >
                              <span className="mml-seat-n">{n}</span>
                              {s?.user_id ? face(s.user_id, seatName) : <span aria-hidden="true" />}
                              <span className="mml-seat-name">{seatName}</span>
                              <span className="mml-seat-stack">
                                {s?.user_id
                                  ? s.stack == null
                                    ? '...'
                                    : formatAmount(Number(s.stack))
                                  : ''}
                              </span>
                              {(statusBadge || showKick) && (
                                <div className="mml-seat-meta">
                                  {statusBadge && (
                                    <span
                                      className={`mml-seat-status mml-seat-status--${statusBadge.tone}`}
                                      data-seat-status={statusBadge.tone}
                                    >
                                      {statusBadge.label}
                                    </span>
                                  )}
                                  {showKick &&
                                    s?.user_id &&
                                    (confirmingKick ? (
                                      <span className="mml-seat-kick-confirm">
                                        <button
                                          type="button"
                                          className="mml-seat-kick-btn mml-seat-kick-btn--confirm"
                                          disabled={busy}
                                          aria-label={`Confirm Kick ${seatName}`}
                                          onClick={() =>
                                            void kick(
                                              t.id,
                                              s.user_id!,
                                              s.occupancy_id
                                                ? {
                                                    seatNumber: s.seat_number,
                                                    occupancyId: s.occupancy_id,
                                                  }
                                                : undefined
                                            )
                                          }
                                        >
                                          Confirm
                                        </button>
                                        <button
                                          type="button"
                                          className="mml-seat-kick-btn mml-seat-kick-btn--cancel"
                                          disabled={busy}
                                          aria-label={`Cancel Kick ${seatName}`}
                                          onClick={() => setKickConfirmKey(null)}
                                        >
                                          Cancel
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="mml-seat-kick-btn"
                                        disabled={busy}
                                        aria-label={`Kick ${seatName}`}
                                        onClick={() => setKickConfirmKey(seatKickKey)}
                                      >
                                        Kick
                                      </button>
                                    ))}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))
                )}
              </section>

              {/* ─── Who joined first: the order a regular game moves by ─── */}
              {joinOrder.length > 0 && (
                <section className="mml-list">
                  <div className="mml-section-title">Join Order</div>
                  <div className="mml-list-note">
                    First To Join Is Number 1. If This Becomes A Regular Game, Players Move Up In
                    This Order.
                  </div>
                  <ol className="mml-list-rows" aria-label="Players, In Join Order">
                    {joinOrder.map((row) => (
                      <li
                        key={row.key}
                        className={`mml-list-row${row.me ? ' mml-list-row--me' : ''}`}
                        aria-current={row.me ? 'true' : undefined}
                      >
                        <span className="mml-list-pos">{row.position}</span>
                        {face(row.key, row.name)}
                        <span className="mml-list-name">
                          {row.name}
                          {row.me && <span className="mml-list-you">You</span>}
                        </span>
                        <span className="mml-list-table">
                          {row.tableLabel}
                          {row.joinedAt && (
                            <time className="mml-list-time" dateTime={row.joinedAt}>
                              {formatTime(row.joinedAt)}
                            </time>
                          )}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* ─── The waiting list: the names behind the count (2026-11-07) ─── */}
              {(lobby.waitlist?.players?.length ?? 0) > 0 && (
                <section className="mml-list">
                  <div className="mml-section-title">Waiting List</div>
                  <div className="mml-list-note">
                    Players Waiting For A Seat In This Game. Number 1 Is Offered The Next Open Seat.
                  </div>
                  <ol className="mml-list-rows" aria-label="Waiting List, In Join Order">
                    {waitingListRows(lobby.waitlist?.players, me?.user_id).map((row) => (
                      <li
                        key={row.key}
                        className={`mml-list-row${row.me ? ' mml-list-row--me' : ''}`}
                        aria-current={row.me ? 'true' : undefined}
                      >
                        <span className="mml-list-pos">{row.position}</span>
                        {face(row.key, row.name)}
                        <span className="mml-list-name">
                          {row.name}
                          {row.me && <span className="mml-list-you">You</span>}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* ─── The must-move list (every game, Dan 2026-11-07) ─── */}
              {!neverMoves && (
                <section className="mml-list">
                  <div className="mml-section-title">Must Move List</div>
                  <div className="mml-list-note">
                    The Order Players Joined The Game. Number 1 Takes The Next Seat In The Main
                    Game.
                  </div>
                  {lobby.must_move_list.length === 0 ? (
                    <div className="mml-me-note">
                      {playersTotal === 0
                        ? 'No Players Seated Yet.'
                        : 'Everyone Is In The Main Game.'}
                    </div>
                  ) : (
                    <ol className="mml-list-rows" aria-label="Must Move List, In Join Order">
                      {mustMoveListRows(lobby.must_move_list, me?.user_id).map((row) => (
                        <li
                          key={row.key}
                          className={`mml-list-row${row.me ? ' mml-list-row--me' : ''}`}
                          aria-current={row.me ? 'true' : undefined}
                        >
                          <span className="mml-list-pos">{row.position}</span>
                          {face(row.key, row.name)}
                          <span className="mml-list-name">
                            {row.name}
                            {row.me && <span className="mml-list-you">You</span>}
                          </span>
                          <span className="mml-list-table">{row.tableLabel}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default MustMoveLobbyModal;
