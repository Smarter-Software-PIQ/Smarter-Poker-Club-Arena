import { channelHub, type ChannelHub } from '../hub/ChannelHub.js';
import { reportError } from '../services/errorReporter.js';

export const SETTLED_STANDINGS_COALESCE_MS = 250;

interface StandingsCoalesceWindow {
  epoch: number;
  dirty: boolean;
  latestTableId: string;
  latestHandNumber: number;
  timer: ReturnType<typeof setTimeout>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeKey(tournamentId: string): string {
  return UUID_RE.test(tournamentId) ? tournamentId.toLowerCase() : tournamentId;
}

const coalescersByHub = new WeakMap<object, Map<string, StandingsCoalesceWindow>>();

function getHubWindows(hub: ChannelHub): Map<string, StandingsCoalesceWindow> {
  let map = coalescersByHub.get(hub);
  if (!map) {
    map = new Map();
    coalescersByHub.set(hub, map);
  }
  return map;
}

export function resetSettledTournamentStandingsCoalescerForTests(
  hub: ChannelHub = channelHub
): void {
  const map = coalescersByHub.get(hub);
  if (!map) return;
  for (const [, win] of map) {
    clearTimeout(win.timer);
  }
  map.clear();
}

function emitStandingsChanged(
  hub: ChannelHub,
  tournamentId: string,
  tableId: string,
  handNumber: number
): void {
  try {
    hub.broadcastToTournament(tournamentId, {
      type: 'TOURNAMENT_EVENT',
      tournamentId,
      event: {
        type: 'standings_changed',
        payload: { tableId, handNumber },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    // A presentation transport failure cannot turn an accepted hand into a
    // settlement failure. Rejoin reads recover the latest committed field.
    reportError(error, 'TournamentStandings.broadcast', { tournamentId, tableId, handNumber });
  }
}

/**
 * Called only after the hand owner proves exact atomic acceptance.
 * Fires synchronously on the leading edge and coalesces multi-table settlement
 * bursts within a 250 ms (`unref()`'d) trailing window per `tournamentId`.
 */
export function publishSettledTournamentHand(
  tournamentId: string,
  tableId: string,
  handNumber: number,
  hub: ChannelHub = channelHub
): void {
  const key = normalizeKey(tournamentId);
  const windows = getHubWindows(hub);
  const currentEpoch =
    typeof hub.tournamentRoomEpoch === 'function' ? hub.tournamentRoomEpoch(key) : 0;
  const existing = windows.get(key);
  if (existing && existing.epoch === currentEpoch) {
    existing.dirty = true;
    existing.latestTableId = tableId;
    existing.latestHandNumber = handNumber;
    return;
  }
  if (existing) {
    clearTimeout(existing.timer);
    windows.delete(key);
  }

  emitStandingsChanged(hub, tournamentId, tableId, handNumber);

  const timer = setTimeout(() => {
    const active = windows.get(key);
    windows.delete(key);
    if (!active || !active.dirty) return;
    emitStandingsChanged(hub, tournamentId, active.latestTableId, active.latestHandNumber);
  }, SETTLED_STANDINGS_COALESCE_MS);
  (timer as { unref?: () => void }).unref?.();

  windows.set(key, {
    epoch: currentEpoch,
    dirty: false,
    latestTableId: tableId,
    latestHandNumber: handNumber,
    timer,
  });
}
