import { realtimeChannelService, type TournamentEvent } from './RealtimeChannelService';
import { engineChannelClient } from './EngineStateClient';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';
import { invalidateTournamentStandingsCache } from './tournamentStandingsCache';
import { invalidateTournamentHudSummaryCache } from './readTournamentHudSummary';
import { createRafBatcher } from '../utils/rafBatch';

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
  'addon_period_start',
  'addon_period_end',
  'late_reg_closed',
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
  queuedInCrossFeedBatch: boolean;
  flushFeed: () => void;
  pendingEventTypes: Set<string>;
  pendingForceUrgent: boolean;
  stop: () => void;
}
const feeds = new Map<string, Feed>();
const pendingCrossFeedFlushes = new Set<Feed>();
let sharedCrossFeedTimer: ReturnType<typeof setTimeout> | null = null;
const crossFeedRafBatcher = createRafBatcher(() => {
  const batch = [...pendingCrossFeedFlushes];
  pendingCrossFeedFlushes.clear();
  for (const feed of batch) {
    if (!feed.queuedInCrossFeedBatch) continue;
    feed.queuedInCrossFeedBatch = false;
    feed.flushFeed();
  }
});

function enqueueCrossFeedStandingsFlush(feed: Feed): void {
  if (feed.queuedInCrossFeedBatch) return;
  feed.queuedInCrossFeedBatch = true;
  pendingCrossFeedFlushes.add(feed);
  if (sharedCrossFeedTimer !== null) return;
  sharedCrossFeedTimer = setTimeout(() => {
    sharedCrossFeedTimer = null;
    crossFeedRafBatcher.schedule();
    // Ensure deterministic completion within the 100ms coalescing SLA (including
    // fake-timer unit harnesses advancing 100ms) while batching all feeds together.
    crossFeedRafBatcher.flushNow();
  }, 100);
}

function dequeueCrossFeedStandingsFlush(feed: Feed): void {
  feed.queuedInCrossFeedBatch = false;
  pendingCrossFeedFlushes.delete(feed);
  if (pendingCrossFeedFlushes.size === 0) {
    if (sharedCrossFeedTimer !== null) {
      clearTimeout(sharedCrossFeedTimer);
      sharedCrossFeedTimer = null;
    }
    crossFeedRafBatcher.cancel();
  }
}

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
      queuedInCrossFeedBatch: false,
      flushFeed: () => {},
      pendingEventTypes: new Set(),
      pendingForceUrgent: false,
      stop: () => {},
    };
    feeds.set(tournamentId, feed);
    const owned = feed;
    owned.flushFeed = () => {
      owned.timer = null;
      if (feeds.get(tournamentId) !== owned) return;
      invalidateTournamentStandingsCache(tournamentId);
      invalidateTournamentHudSummaryCache(tournamentId);
      const batchTypes = owned.pendingEventTypes;
      const batchForceUrgent = owned.pendingForceUrgent;
      owned.pendingEventTypes = new Set();
      owned.pendingForceUrgent = false;
      const invokeListenerSafely = (listener: Listener) => {
        try {
          listener();
        } catch (error) {
          reportError(error, 'tournamentStandingsUpdates.listener');
        }
      };
      const now = Date.now();
      for (const entry of [...owned.listeners]) {
        if (entry.minIntervalMs <= 0) {
          invokeListenerSafely(entry.listener);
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
          invokeListenerSafely(entry.listener);
        } else if (!entry.trailingTimer) {
          entry.trailingTimer = setTimeout(
            () => {
              entry.trailingTimer = null;
              if (!owned.listeners.has(entry)) return;
              entry.lastNotifiedAt = Date.now();
              invokeListenerSafely(entry.listener);
            },
            Math.max(1, entry.minIntervalMs - elapsed)
          );
        }
      }
    };
    const scheduleFlush = (event?: TournamentEvent | unknown, forceUrgent = false) => {
      if (feeds.get(tournamentId) !== owned) return;
      const eventType =
        event &&
        typeof event === 'object' &&
        'type' in event &&
        typeof (event as { type?: unknown }).type === 'string'
          ? (event as { type: string }).type
          : null;
      // Ignore pure presentation snapshots (e.g. subscribe replay); they are
      // not standings mutations and must not trigger a redundant mount read or
      // burn the leading-edge pacing window.
      if (!forceUrgent && eventType === 'tournament_presentation') return;
      if (forceUrgent) owned.pendingForceUrgent = true;
      if (eventType) {
        owned.pendingEventTypes.add(eventType);
      }
      if (owned.timer || owned.queuedInCrossFeedBatch) return;
      // Coalesce across all active tournament feeds in one shared 100ms batch.
      enqueueCrossFeedStandingsFlush(owned);
    };
    let stopEvents = () => {};
    const bind = () => {
      stopEvents();
      stopEvents = realtimeChannelService.subscribeToTournament(tournamentId, {
        onEvent: (event) => scheduleFlush(event, false),
      });
    };
    bind();
    // Wire relayed MasterBus lifecycle events so DEFAULT_URGENT_STANDINGS_EVENTS
    // actually bypass minIntervalMs pacing for secondary readers (2026-12-15).
    const stopBreakStart = masterBus.subscribe('TOURNAMENT_BREAK', ({ payload }) => {
      if (payload?.tournamentId === tournamentId) scheduleFlush({ type: 'BREAK_START' }, false);
    });
    const stopBreakEnd = masterBus.subscribe('TOURNAMENT_BREAK_END', ({ payload }) => {
      if (payload?.tournamentId === tournamentId) scheduleFlush({ type: 'BREAK_END' }, false);
    });
    const stopUpdated = masterBus.subscribe('TOURNAMENT_UPDATED', ({ payload }) => {
      if (payload?.tournamentId !== tournamentId) return;
      const status = typeof payload?.status === 'string' ? payload.status : '';
      if (!status || status.startsWith('blind_level_')) return;
      scheduleFlush({ type: status }, false);
    });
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
      stopBreakStart();
      stopBreakEnd();
      stopUpdated();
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
    dequeueCrossFeedStandingsFlush(owned);
    feeds.delete(tournamentId);
    owned.stop();
  };
}
