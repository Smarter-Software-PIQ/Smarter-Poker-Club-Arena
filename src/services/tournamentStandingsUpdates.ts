import { realtimeChannelService, type TournamentEvent } from './RealtimeChannelService';
import { engineChannelClient } from './EngineStateClient';
import { masterBus } from '../core/MasterBus';

type Listener = () => void;

export interface SubscribeTournamentStandingsOptions {
  /**
   * Minimum interval in ms between notifications for this listener during
   * sustained multi-table hand bursts. Leading edge fires on the normal 100ms
   * coalesced tick; subsequent notifications within `minIntervalMs` coalesce
   * into one trailing notification once the interval elapses.
   * Omit (or 0) for unpaced 100ms coalesced notifications (default).
   */
  minIntervalMs?: number;
  /**
   * Tournament event types that bypass `minIntervalMs` pacing and notify on
   * the normal 100ms coalesced tick. When `minIntervalMs > 0` and this option
   * is omitted, `DEFAULT_URGENT_STANDINGS_EVENTS` is used automatically.
   * Engine reconnect and tab visibility recovery always bypass pacing.
   */
  urgentEvents?: readonly string[];
}

export const DEFAULT_URGENT_STANDINGS_EVENTS = [
  'BREAK_START',
  'BREAK_END',
  'ADDON_PERIOD_START',
  'ADDON_PERIOD_END',
  'prize_pool_finalized',
  'tournament_winner',
  'satellite_qualifiers',
  'satellite_seats_awarded',
  'final_table',
  'heads_up',
  'final_table_deal',
  'bubble_burst',
  'registration_closed',
] as const;

interface ListenerRegistration {
  listener: Listener;
  minIntervalMs: number;
  urgentEvents: ReadonlySet<string> | null;
  lastNotifiedAt: number | null;
  trailingTimer: ReturnType<typeof setTimeout> | null;
}

interface Feed {
  listeners: Set<ListenerRegistration>;
  timer: ReturnType<typeof setTimeout> | null;
  pendingEventTypes: Set<string>;
  pendingForceUrgent: boolean;
  stop: () => void;
}
const feeds = new Map<string, Feed>();

/** One engine subscription per tournament for all standings readers. The hand
 * owner emits only after its exact settlement is proved. Lifecycle events also
 * invalidate registration, elimination and rebuy state. Rejoin and visibility
 * recovery reread committed rows; hot tournament_players stays out of WAL Realtime.
 *
 * Callers can opt into per-listener leading+trailing burst pacing via
 * `options.minIntervalMs` so secondary readers on multi-table MTTs coalesce
 * rapid cross-table hand bursts without starving urgent lifecycle transitions
 * or reconnect/visibility recovery.
 */
export function subscribeTournamentStandings(
  tournamentId: string,
  listener: Listener,
  options?: SubscribeTournamentStandingsOptions
): () => void {
  let feed = feeds.get(tournamentId);
  if (!feed) {
    feed = {
      listeners: new Set(),
      timer: null,
      pendingEventTypes: new Set(),
      pendingForceUrgent: false,
      stop: () => {},
    };
    feeds.set(tournamentId, feed);
    const owned = feed;
    const scheduleFlush = (event?: TournamentEvent | unknown, forceUrgent = false) => {
      if (feeds.get(tournamentId) !== owned) return;
      if (forceUrgent) owned.pendingForceUrgent = true;
      if (
        event &&
        typeof event === 'object' &&
        'type' in event &&
        typeof (event as { type?: unknown }).type === 'string'
      ) {
        owned.pendingEventTypes.add((event as { type: string }).type);
      }
      if (owned.timer) return;
      // A fixed trailing flush coalesces hands without starving a busy MTT.
      owned.timer = setTimeout(() => {
        owned.timer = null;
        const batchTypes = owned.pendingEventTypes;
        const batchForceUrgent = owned.pendingForceUrgent;
        owned.pendingEventTypes = new Set();
        owned.pendingForceUrgent = false;
        const now = Date.now();
        for (const entry of [...owned.listeners]) {
          if (entry.minIntervalMs <= 0) {
            entry.listener();
            continue;
          }
          let isUrgent = batchForceUrgent;
          if (!isUrgent && entry.urgentEvents && batchTypes.size > 0) {
            for (const t of batchTypes) {
              if (entry.urgentEvents.has(t)) {
                isUrgent = true;
                break;
              }
            }
          }
          const elapsed = entry.lastNotifiedAt === null ? Infinity : now - entry.lastNotifiedAt;
          if (isUrgent || elapsed >= entry.minIntervalMs) {
            if (entry.trailingTimer) {
              clearTimeout(entry.trailingTimer);
              entry.trailingTimer = null;
            }
            entry.lastNotifiedAt = now;
            entry.listener();
          } else if (!entry.trailingTimer) {
            entry.trailingTimer = setTimeout(
              () => {
                entry.trailingTimer = null;
                if (!owned.listeners.has(entry)) return;
                entry.lastNotifiedAt = Date.now();
                entry.listener();
              },
              Math.max(1, entry.minIntervalMs - elapsed)
            );
          }
        }
      }, 100);
    };
    let stopEvents = () => {};
    const bind = () => {
      stopEvents();
      stopEvents = realtimeChannelService.subscribeToTournament(
        tournamentId,
        { onEvent: (event) => scheduleFlush(event, false) },
        { presentationSnapshot: true }
      );
    };
    bind();
    const stopIdentity = masterBus.subscribe('AUTH_STATE_CHANGED', ({ payload }) => {
      stopEvents();
      if (payload.isAuthenticated)
        queueMicrotask(() => {
          if (feeds.get(tournamentId) === owned) bind();
        });
    });
    const stopStatus = engineChannelClient.onStatusChange((status) => {
      if (status === 'connected') scheduleFlush(undefined, true);
    });
    const onVisible = () => {
      if (!document.hidden) scheduleFlush(undefined, true);
    };
    document.addEventListener('visibilitychange', onVisible);
    owned.stop = () => {
      stopEvents();
      stopIdentity();
      stopStatus();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }
  const minIntervalMs =
    typeof options?.minIntervalMs === 'number' &&
    Number.isFinite(options.minIntervalMs) &&
    options.minIntervalMs > 0
      ? options.minIntervalMs
      : 0;
  const urgentEvents =
    minIntervalMs > 0 ? new Set(options?.urgentEvents ?? DEFAULT_URGENT_STANDINGS_EVENTS) : null;
  const registration: ListenerRegistration = {
    listener,
    minIntervalMs,
    urgentEvents,
    lastNotifiedAt: null,
    trailingTimer: null,
  };
  feed.listeners.add(registration);
  const owned = feed;
  return () => {
    if (registration.trailingTimer) {
      clearTimeout(registration.trailingTimer);
      registration.trailingTimer = null;
    }
    owned.listeners.delete(registration);
    if (owned.listeners.size || feeds.get(tournamentId) !== owned) return;
    if (owned.timer) clearTimeout(owned.timer);
    feeds.delete(tournamentId);
    owned.stop();
  };
}
