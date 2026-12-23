/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * useEngineTableState — React binding for EngineStateClient
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Opens a WebSocket to the Hetzner game engine for the given tableId and
 * exposes the authoritative snapshot + seq + connection status as React
 * state. Cleans up on unmount. Re-opens when tableId changes.
 *
 * Protocol contract: see /docs/phase-1.1-server-authoritative-state.md §4.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { getFreshAccessToken } from '../lib/authToken';
import EngineStateClient, {
  type EngineConnectionStatus,
  type EngineSnapshot,
} from '../services/EngineStateClient';

// The engine URL. In production we always point at engine.smarter.poker;
// Vite's import.meta.env lets deploys override for staging.
const GAME_SERVER_URL =
  (import.meta as unknown as { env: Record<string, string | undefined> }).env
    ?.VITE_GAME_SERVER_URL ||
  ((import.meta as unknown as { env: Record<string, string | undefined> }).env?.PROD
    ? 'https://engine.smarter.poker'
    : 'http://localhost:8080');

export interface UseEngineTableStateResult {
  requestSnapshot: () => void;
  /**
   * LIGHTNING PHASE 12: acknowledge that this room's hand rendered (see
   * EngineStateClient.sendRenderAck). A no-op unless the socket is open.
   */
  sendRenderAck: (handId: string, deltaMs: number, resumed?: boolean) => void;
  /**
   * 2026-09-20: cut a pending reconnect wait short and try now (see
   * EngineStateClient.reconnectNow). A no-op unless a retry is waiting.
   */
  reconnectNow: () => void;
  /**
   * 2026-10-04: ask an open socket to prove it is alive (see
   * EngineStateClient.probeLink). A no-op unless the socket is open.
   */
  probeLink: () => void;
  lightningOriginalTopUpReady: boolean;
  snapshot: EngineSnapshot | null;
  seq: number;
  status: EngineConnectionStatus;
  lastError: { code?: number; reason?: string } | null;
  /** Last transient EVENT payload from the engine (insurance, RIT, timebank, BBJ, etc). */
  lastEvent: Record<string, unknown> | null;
  /**
   * 2026-09-04: last PRIVATE frame for this player (hole cards, the engine's
   * copy of the armed pre-action). A fresh object per frame, so an effect
   * keyed on it runs once per delivery.
   */
  lastUserEvent: Record<string, unknown> | null;
}

function findSnapshotHero(
  snap: EngineSnapshot,
  ownUserId: string
): Record<string, unknown> | undefined {
  const players = snap.players;
  if (!Array.isArray(players)) return undefined;
  return players.find((entry): entry is Record<string, unknown> => {
    if (!entry || typeof entry !== 'object') return false;
    const rec = entry as Record<string, unknown>;
    return rec.user_id === ownUserId || rec.id === ownUserId;
  });
}

/**
 * Decide whether an incoming snapshot on a hidden background MultiTablePage tab
 * must commit immediately vs park until the tab becomes visible.
 *
 * Always commits immediately when:
 * - No baseline snapshot has been committed yet
 * - Table identity, hand number, board stage, max seats, or roster size changed
 * - Hero turn starts or ends (`current_player`)
 * - Hero's own seat, stack, bet, fold/all-in/sit-out/arrival state changed
 * - Lightning top-up capability or table halt state changed
 */
export function shouldCommitHiddenSnapshot(
  prev: EngineSnapshot | null,
  next: EngineSnapshot,
  ownUserId: string | null
): boolean {
  if (!prev) return true;
  if (prev.table_id !== next.table_id) return true;
  if (prev.hand_number !== next.hand_number) return true;
  if (prev.hand_id !== next.hand_id) return true;
  if (prev.stage !== next.stage) return true;
  if (prev.max_seats !== next.max_seats) return true;
  if (prev.dealing_halted_reason !== next.dealing_halted_reason) return true;
  if (prev.lightning_original_top_up !== next.lightning_original_top_up) return true;
  const prevPlayers = Array.isArray(prev.players) ? prev.players.length : -1;
  const nextPlayers = Array.isArray(next.players) ? next.players.length : -1;
  if (prevPlayers !== nextPlayers) return true;

  if (ownUserId) {
    if (prev.current_player === ownUserId || next.current_player === ownUserId) return true;
    const prevHero = findSnapshotHero(prev, ownUserId);
    const nextHero = findSnapshotHero(next, ownUserId);
    if (Boolean(prevHero) !== Boolean(nextHero)) return true;
    if (prevHero && nextHero) {
      if (
        prevHero.seat !== nextHero.seat ||
        prevHero.stack !== nextHero.stack ||
        prevHero.bet !== nextHero.bet ||
        prevHero.status !== nextHero.status ||
        prevHero.is_folded !== nextHero.is_folded ||
        prevHero.is_all_in !== nextHero.is_all_in ||
        prevHero.is_sitting_out !== nextHero.is_sitting_out ||
        prevHero.seat_arrival !== nextHero.seat_arrival
      ) {
        return true;
      }
    }
  }

  return false;
}

const COSMETIC_HIDDEN_EVENT_TYPES = new Set([
  'online_count',
  'ONLINE_COUNT',
  'all_in_equity',
  'ALL_IN_EQUITY',
  'rabbit_hunt_available',
  'RABBIT_HUNT_AVAILABLE',
]);

function isCosmeticOnlyHiddenEvent(payload: Record<string, unknown>): boolean {
  const type = typeof payload.type === 'string' ? payload.type : '';
  return COSMETIC_HIDDEN_EVENT_TYPES.has(type);
}

export function useEngineTableState(
  tableId: string | null | undefined,
  opts?: {
    enabled?: boolean;
    /**
     * When the engine is expected back from a scheduled restart, as an epoch
     * ms instant, or null when no break is running (Realtime Phase 4 audit,
     * 2026-09-05).
     *
     * WHY THE HOOK NEEDS THIS AT ALL. The engine announces its break on a
     * socket frame, and the transport reads it - but a frame only reaches the
     * sockets that were subscribed when it was sent. A player who sits down at
     * :54, one minute after the announcement and one minute before the engine
     * goes away, receives nothing and their ladder escalates through the
     * restart exactly as it did before Phase 4. That happens every hour.
     *
     * The break is a row in the database and `useMaintenanceBreak` already
     * reads it on mount. This is the wire from that reading into the ladder.
     */
    scheduledRestartUntil?: number | null;
    /**
     * The signed-in viewer (2026-12-06). The client cuts a backlog that is
     * holding back this viewer's own turn sooner than any other backlog:
     * see EngineStateClient.INBOX_OWN_TURN_STALE_MS.
     */
    ownUserId?: string | null;
    /**
     * Whether this table slot is currently visible to the player (defaults to
     * true). Hidden background tabs in MultiTablePage defer purely intermediate
     * non-hero cosmetic snapshot ticks while committing hero turns, seat/stack
     * changes, hand/street transitions and private user frames immediately, and
     * flush the latest deferred snapshot the instant the tab becomes visible.
     */
    isVisible?: boolean;
  }
): UseEngineTableStateResult {
  const enabled = opts?.enabled ?? true;
  const scheduledRestartUntil = opts?.scheduledRestartUntil ?? null;
  const ownUserId = opts?.ownUserId ?? null;
  const isVisible = opts?.isVisible ?? true;
  const ownUserIdRef = useRef<string | null>(ownUserId);
  ownUserIdRef.current = ownUserId;
  const isVisibleRef = useRef<boolean>(isVisible);
  isVisibleRef.current = isVisible;
  const [topUpCapabilityRoom, setTopUpCapabilityRoom] = useState<string | null>(null);
  const topUpCapabilityRoomRef = useRef<string | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [seq, setSeq] = useState<number>(0);
  const [status, setStatus] = useState<EngineConnectionStatus>('idle');
  const [lastError, setLastError] = useState<{ code?: number; reason?: string } | null>(null);
  const [lastEvent, setLastEvent] = useState<Record<string, unknown> | null>(null);
  const [lastUserEvent, setLastUserEvent] = useState<Record<string, unknown> | null>(null);
  const [frameSeq, setFrameSeq] = useState<number>(0);

  type QueuedDiscreteFrame = {
    kind: 'event' | 'user';
    payload: Record<string, unknown>;
  };
  const queuedFramesRef = useRef<QueuedDiscreteFrame[]>([]);
  const frameInFlightRef = useRef<boolean>(false);
  const committedSnapshotRef = useRef<EngineSnapshot | null>(null);
  const deferredSnapshotRef = useRef<{ snap: EngineSnapshot; seq: number } | null>(null);

  const deliverDiscreteFrame = useCallback((frame: QueuedDiscreteFrame) => {
    frameInFlightRef.current = true;
    if (frame.kind === 'event') {
      setLastEvent(frame.payload);
    } else {
      setLastUserEvent(frame.payload);
    }
    setFrameSeq((n) => n + 1);
  }, []);

  const enqueueDiscreteFrame = useCallback(
    (frame: QueuedDiscreteFrame) => {
      if (!frameInFlightRef.current && queuedFramesRef.current.length === 0) {
        deliverDiscreteFrame(frame);
      } else {
        queuedFramesRef.current.push(frame);
      }
    },
    [deliverDiscreteFrame]
  );
  const enqueueDiscreteFrameRef = useRef(enqueueDiscreteFrame);
  enqueueDiscreteFrameRef.current = enqueueDiscreteFrame;

  // Drain queued discrete events in strict causal FIFO order across React commits
  // without synchronous ReactDOM.flushSync layout thrashing. A higher-priority
  // paint (such as opening a panel) can commit before the socket update.
  // Only the render carrying that update may release the following frame.
  useEffect(() => {
    if (queuedFramesRef.current.length > 0) {
      const next = queuedFramesRef.current.shift()!;
      deliverDiscreteFrame(next);
    } else {
      frameInFlightRef.current = false;
    }
  }, [frameSeq, deliverDiscreteFrame]);

  // Flush any deferred intermediate snapshot immediately on tab activation.
  useEffect(() => {
    if (!isVisible) return;
    const deferred = deferredSnapshotRef.current;
    if (deferred) {
      deferredSnapshotRef.current = null;
      committedSnapshotRef.current = deferred.snap;
      setSnapshot(deferred.snap);
      setSeq(deferred.seq);
    }
  }, [isVisible]);

  // Keep the client in a ref so effect cleanup can close it without re-render.
  const clientRef = useRef<EngineStateClient | null>(null);
  /* Read inside the connect effect without joining its dependency list: a
     break that starts while a table is open must not tear the socket down and
     rebuild it. The effect below pushes every later value in. */
  const scheduledRestartUntilRef = useRef<number | null>(scheduledRestartUntil);
  scheduledRestartUntilRef.current = scheduledRestartUntil;

  useEffect(() => {
    clientRef.current?.noteScheduledRestart(scheduledRestartUntil);
  }, [scheduledRestartUntil]);

  useEffect(() => {
    clientRef.current?.setOwnUserId?.(ownUserId);
  }, [ownUserId]);

  useEffect(() => {
    if (!tableId || !enabled) return;

    const client = new EngineStateClient({
      baseUrl: GAME_SERVER_URL,
      tableId,
      // 2026-08-24: synchronous in-memory token cache (src/lib/authToken.ts).
      // The join-table path no longer awaits auth-js — the cached JWT resolves
      // in the same microtask; getSession() runs only when a refresh is due.
      getToken: getFreshAccessToken,
      onSnapshot: (snap, s) => {
        if (clientRef.current !== client) return;
        const nextRoom =
          snap.table_id === tableId && snap.lightning_original_top_up === true ? tableId : null;
        if (topUpCapabilityRoomRef.current !== nextRoom) {
          topUpCapabilityRoomRef.current = nextRoom;
          setTopUpCapabilityRoom(nextRoom);
        }
        if (
          !isVisibleRef.current &&
          !shouldCommitHiddenSnapshot(committedSnapshotRef.current, snap, ownUserIdRef.current)
        ) {
          deferredSnapshotRef.current = { snap, seq: s };
          return;
        }
        deferredSnapshotRef.current = null;
        committedSnapshotRef.current = snap;
        setSnapshot(snap);
        setSeq(s);
      },
      onStatus: (s) => {
        if (clientRef.current !== client) return;
        if (s !== 'connected' && topUpCapabilityRoomRef.current !== null) {
          topUpCapabilityRoomRef.current = null;
          setTopUpCapabilityRoom(null);
        }
        setStatus(s);
      },
      // A retiring client (rapid table switch) closes after its replacement
      // owns the ref; its close error must not paint the healthy new table.
      onError: (e) => {
        if (clientRef.current !== client) return;
        setLastError(e);
      },
      // A timer boundary does not guarantee a React commit. Discrete events
      // reach consumers in strict FIFO order without flushSync layout blocking.
      onEvent: (payload) => {
        if (clientRef.current !== client) return;
        if (!isVisibleRef.current && isCosmeticOnlyHiddenEvent(payload)) return;
        enqueueDiscreteFrameRef.current({ kind: 'event', payload });
      },
      onUserEvent: (payload) => {
        if (clientRef.current !== client) return;
        enqueueDiscreteFrameRef.current({ kind: 'user', payload });
      },
    });

    clientRef.current = client;
    // Seed the window BEFORE connecting: a client mounting during a break must
    // not spend its first three retries escalating before the effect below
    // gets a turn.
    client.noteScheduledRestart(scheduledRestartUntilRef.current);
    client.setOwnUserId?.(ownUserIdRef.current);
    void client.connect();

    return () => {
      client.disconnect();
      clientRef.current = null;
      queuedFramesRef.current = [];
      frameInFlightRef.current = false;
      committedSnapshotRef.current = null;
      deferredSnapshotRef.current = null;
      topUpCapabilityRoomRef.current = null;
      setTopUpCapabilityRoom(null);
      setSnapshot(null);
      setSeq(0);
      setStatus('idle');
      setLastError(null);
      setLastEvent(null);
      setLastUserEvent(null);
    };
  }, [tableId, enabled]);

  const requestSnapshot = useCallback(() => clientRef.current?.requestSnapshot(), []);
  const reconnectNow = useCallback(() => clientRef.current?.reconnectNow(), []);
  const probeLink = useCallback(() => clientRef.current?.probeLink(), []);
  const sendRenderAck = useCallback(
    (handId: string, deltaMs: number, resumed?: boolean) =>
      clientRef.current?.sendRenderAck(handId, deltaMs, resumed === true),
    []
  );
  return {
    lightningOriginalTopUpReady: status === 'connected' && topUpCapabilityRoom === tableId,
    snapshot,
    seq,
    status,
    lastError,
    lastEvent,
    lastUserEvent,
    requestSnapshot,
    reconnectNow,
    probeLink,
    sendRenderAck,
  };
}

export default useEngineTableState;
