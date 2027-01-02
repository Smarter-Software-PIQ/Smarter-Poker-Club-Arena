import { whenActionLaneClear } from '../lib/actionLane';
import { startRunningDeadline } from '../utils/runningDeadline';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reportError } from '../utils/errorReporter';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { useMasterBusBroadcastChannel } from './useMasterBusBroadcastChannel';
import { TABLE_AVATAR_COLUMN, tableAvatarFromProfileRow } from '../lib/tableAvatar';

export interface SeatedProfileChange {
  userId: string;
  /** `profiles.arena_avatar_url`. Undefined when the payload did not carry it. */
  avatar?: string;
  /** `profiles.equipped_frame`, normalised: null means "explicitly none". */
  frame?: string | null;
  /** `profiles.equipped_aura`, normalised: null means "explicitly none". */
  aura?: string | null;
}

export type SeatedProfileSyncState = 'local' | 'connecting' | 'live' | 'error';

export interface SeatedProfileSyncHandle {
  state: SeatedProfileSyncState;
  retry: () => void;
}

export const SEATED_PROFILE_CACHE_TTL_MS = 5_000;

interface CachedSeatedProfileRow {
  row: Record<string, unknown>;
  expiresAt: number;
}

interface SharedInFlightSeatedRead {
  promise: Promise<{ data: Record<string, unknown>[] | null; error: unknown; timedOut: boolean }>;
  controller: AbortController;
  subscribers: number;
}

const seatedProfileRowCache = new Map<string, CachedSeatedProfileRow>();
const inFlightSeatedProfileReads = new Map<string, SharedInFlightSeatedRead>();
let activeSeatedSyncMounts = 0;

export function invalidateSeatedProfileSyncCache(userIds?: readonly string[]): void {
  if (!userIds) {
    seatedProfileRowCache.clear();
    return;
  }
  for (const id of userIds) {
    seatedProfileRowCache.delete(id);
  }
}

export function __resetSeatedProfileSyncCacheForTests(): void {
  seatedProfileRowCache.clear();
  inFlightSeatedProfileReads.clear();
}

function getCachedSeatedProfileRow(userId: string, now: number): Record<string, unknown> | null {
  const entry = seatedProfileRowCache.get(userId);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    seatedProfileRowCache.delete(userId);
    return null;
  }
  return entry.row;
}

function acquireSharedSeatedProfileRead(ids: readonly string[]): {
  promise: Promise<{ data: Record<string, unknown>[] | null; error: unknown; timedOut: boolean }>;
  release: () => void;
} {
  const key = [...ids].sort().join(',');
  let shared = inFlightSeatedProfileReads.get(key);
  if (!shared) {
    const controller = new AbortController();
    const cancelDeadline = startRunningDeadline(15_000, () => controller.abort());
    const entry: SharedInFlightSeatedRead = {
      controller,
      subscribers: 0,
      promise: Promise.resolve(
        supabase
          .from('profiles')
          .select(`id, ${TABLE_AVATAR_COLUMN}, equipped_frame, equipped_aura`)
          .in('id', [...ids])
          .abortSignal(controller.signal)
      )
        .then(
          ({ data, error }) => ({
            data: Array.isArray(data) ? (data as Record<string, unknown>[]) : null,
            error,
            timedOut: controller.signal.aborted,
          }),
          (error) => ({
            data: null,
            error,
            timedOut: controller.signal.aborted,
          })
        )
        .finally(() => {
          cancelDeadline();
          if (inFlightSeatedProfileReads.get(key) === entry) {
            inFlightSeatedProfileReads.delete(key);
          }
        }),
    };
    shared = entry;
    inFlightSeatedProfileReads.set(key, entry);
  }
  shared.subscribers += 1;
  let released = false;
  return {
    promise: shared.promise,
    release: () => {
      if (released) return;
      released = true;
      shared!.subscribers = Math.max(0, shared!.subscribers - 1);
      if (shared!.subscribers === 0) {
        if (inFlightSeatedProfileReads.get(key) === shared) {
          inFlightSeatedProfileReads.delete(key);
        }
        shared!.controller.abort();
      }
    },
  };
}

function toProfileChange(row: Record<string, unknown>): SeatedProfileChange | null {
  const userId = typeof row.id === 'string' ? row.id : '';
  if (!userId) return null;
  const rawFrame = row.equipped_frame;
  const rawAura = row.equipped_aura;
  return {
    userId,
    // The ONE column a seat shows, named by src/lib/tableAvatar.ts and read
    // by the engine through its byte-identical mirror. Never `avatar_url`.
    avatar: tableAvatarFromProfileRow(row),
    frame: typeof rawFrame === 'string' && rawFrame ? rawFrame : null,
    aura: typeof rawAura === 'string' && rawAura ? rawAura : null,
  };
}

/**
 * Cosmetic edits use a private named signal, independent of the unpublished
 * profiles table. A signal carries only identity; the seated projection is
 * always read through the player's authenticated RLS permissions. All game
 * formats share this hook. No hand, action, timer or chip update is polled.
 */
export function useSeatedProfileSync(
  tableId: string | null | undefined,
  seatedUserIds: readonly (string | null | undefined)[],
  onChange: (change: SeatedProfileChange) => void,
  /**
   * False for a room that has no `tables` row - a Lightning pool session
   * (2026-10-24). `table-appearance:<id>` is authorised by RLS only for an id
   * in `tables`, and fn_publish_profile_appearance_change only ever sends to
   * ids from `table_seats` (FK to `tables`), so for a pool session the join was
   * refused on every attempt - 141 "Unauthorized ... table-appearance" reports
   * in a day from 7 pool sessions - and nothing could ever have arrived on it.
   * The authoritative read, visibility/online reconciliation and same-browser
   * bus events below are unaffected.
   */
  options: { appearanceSignal?: boolean } = {}
): SeatedProfileSyncHandle {
  const appearanceSignal = options.appearanceSignal !== false;
  const appearanceSignalRef = useRef(appearanceSignal);
  appearanceSignalRef.current = appearanceSignal;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const pendingMutationsRef = useRef(new Map<string, Set<string>>());
  const [state, setState] = useState<SeatedProfileSyncState>('local');
  const refreshRef = useRef<(() => void) | null>(null);
  const channelLive = useRef(false);
  const readingRef = useRef(false);
  const hadErrorOrDropRef = useRef(false);
  const lastGoodReadAtRef = useRef(0);
  const lastWakeAtRef = useRef(0);
  useEffect(() => {
    activeSeatedSyncMounts += 1;
    return () => {
      activeSeatedSyncMounts = Math.max(0, activeSeatedSyncMounts - 1);
      if (activeSeatedSyncMounts === 0) {
        seatedProfileRowCache.clear();
      }
    };
  }, []);
  useEffect(() => {
    channelLive.current = false;
    hadErrorOrDropRef.current = false;
    lastGoodReadAtRef.current = 0;
    lastWakeAtRef.current = 0;
    pendingMutationsRef.current.clear();
  }, [tableId]);
  const retry = useCallback(() => refreshRef.current?.(), []);
  const idKey = useMemo(() => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return [
      ...new Set(
        seatedUserIds.filter((id): id is string => typeof id === 'string' && uuid.test(id))
      ),
    ]
      .sort()
      .join(',');
  }, [seatedUserIds]);

  useEffect(() => {
    if (!tableId || !idKey) {
      setState('local');
      return;
    }
    const safeIds = idKey.split(',');
    for (const player of pendingMutationsRef.current.keys()) {
      if (!safeIds.includes(player)) pendingMutationsRef.current.delete(player);
    }
    let alive = true;
    let reading = false;
    let pendingRead = false;
    let mutationRevision = 0;
    let releaseSharedRead: (() => void) | undefined;
    readingRef.current = false;
    lastGoodReadAtRef.current = 0;
    lastWakeAtRef.current = 0;
    setState('connecting');
    const deliver = (change: SeatedProfileChange | null) => {
      if (!alive || !change || !safeIds.includes(change.userId)) return;
      try {
        onChangeRef.current(change);
      } catch (error) {
        reportError(error, 'useSeatedProfileSync.onChange');
      }
    };
    const reconcile = async (bypassCache = false) => {
      if (!alive || document.visibilityState === 'hidden') return;
      if (reading) {
        pendingRead = true;
        return;
      }
      reading = true;
      readingRef.current = true;
      /* THE ACTION LANE (2026-12-06): an appearance read never shares a weak
         connection with the viewer's own decision. See lib/actionLane. */
      await whenActionLaneClear();
      if (!alive) {
        reading = false;
        return;
      }
      const startedAtRevision = mutationRevision;
      try {
        const now = Date.now();
        const cachedRows: Record<string, unknown>[] = [];
        const missingIds: string[] = [];
        if (bypassCache) {
          invalidateSeatedProfileSyncCache(safeIds);
          missingIds.push(...safeIds);
        } else {
          for (const id of safeIds) {
            const cached = getCachedSeatedProfileRow(id, now);
            if (cached) {
              cachedRows.push(cached);
            } else {
              missingIds.push(id);
            }
          }
        }

        let fetchedRows: Record<string, unknown>[] = [];
        if (missingIds.length > 0) {
          const shared = acquireSharedSeatedProfileRead(missingIds);
          releaseSharedRead = shared.release;
          const { data, error, timedOut } = await shared.promise;
          releaseSharedRead = undefined;
          if (!alive) return;
          if (timedOut) throw new Error('The seated appearance read timed out');
          // A private appearance signal can land while this request is in
          // flight. Its old row must neither repaint the player nor populate
          // the shared cache before the queued authoritative read.
          if (pendingRead || startedAtRevision !== mutationRevision) {
            pendingRead = true;
            return;
          }
          if (error) throw error;
          if (!Array.isArray(data) || missingIds.some((id) => !data.some((row) => row.id === id))) {
            throw new Error('The seated appearance could not be read');
          }
          const expiresAt = Date.now() + SEATED_PROFILE_CACHE_TTL_MS;
          for (const row of data) {
            const rowId = typeof row.id === 'string' ? row.id : '';
            if (rowId && !pendingMutationsRef.current.get(rowId)?.size) {
              seatedProfileRowCache.set(rowId, { row, expiresAt });
            }
          }
          fetchedRows = data;
        }

        const data = [...cachedRows, ...fetchedRows];
        if (safeIds.some((id) => !data.some((row) => row.id === id)))
          throw new Error('The seated appearance could not be read');
        for (const row of data) {
          const change = toProfileChange(row);
          if (change && pendingMutationsRef.current.get(change.userId)?.size) continue;
          deliver(change);
        }
        hadErrorOrDropRef.current = false;
        lastGoodReadAtRef.current = Date.now();
        if (channelLive.current) setState('live');
        // No signal exists for this room: the read is the whole sync, so it
        // is neither waiting on a channel nor failing one.
        else if (!appearanceSignalRef.current) setState('local');
      } catch (error) {
        if (alive) {
          hadErrorOrDropRef.current = true;
          setState('error');
          reportError(error, 'useSeatedProfileSync.reconcile');
        }
      } finally {
        releaseSharedRead?.();
        releaseSharedRead = undefined;
        reading = false;
        if (alive) readingRef.current = false;
        if (alive && pendingRead) {
          pendingRead = false;
          void reconcile(true);
        }
      }
    };
    refreshRef.current = () => void reconcile(true);
    const mutationOff = masterBus.subscribe('CUSTOMIZATION_MUTATION_STATE', (event) => {
      if (event.payload.kind !== 'player-appearance') return;
      const playerId = event.payload.scope;
      invalidateSeatedProfileSyncCache([playerId]);
      if (!safeIds.includes(playerId)) return;
      mutationRevision += 1;
      if (event.payload.state === 'pending') {
        const pending = pendingMutationsRef.current.get(playerId) ?? new Set<string>();
        pending.add(event.payload.mutationId);
        pendingMutationsRef.current.set(playerId, pending);
      } else if (event.payload.state !== 'rolling-back') {
        const pending = pendingMutationsRef.current.get(playerId);
        pending?.delete(event.payload.mutationId);
        if (pending?.size === 0) pendingMutationsRef.current.delete(playerId);
        void reconcile(true);
      }
    });
    const appearanceOff = masterBus.subscribe('PLAYER_APPEARANCE_CHANGED', (event) => {
      const { userId, avatar, frame, aura } = event.payload;
      invalidateSeatedProfileSyncCache([userId]);
      deliver({ userId, avatar, frame, aura });
    });
    const onVisible = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (!hadErrorOrDropRef.current && now - lastWakeAtRef.current < 1_500) return;
      lastWakeAtRef.current = now;
      void reconcile(true);
    };
    const onOnline = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      // Share a healthy read that JUST started in the same visibility+online
      // burst (<150ms, no error/drop); otherwise always bypass the 1.5s
      // cooldown so offline visibilitychange -> online recovery never stalls.
      if (!hadErrorOrDropRef.current && reading && now - lastWakeAtRef.current < 150) return;
      lastWakeAtRef.current = now;
      void reconcile(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    void reconcile();
    return () => {
      alive = false;
      readingRef.current = false;
      releaseSharedRead?.();
      releaseSharedRead = undefined;
      refreshRef.current = null;
      mutationOff();
      appearanceOff();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [tableId, idKey]);

  useMasterBusBroadcastChannel({
    channelName: tableId && idKey && appearanceSignal ? `table-appearance:${tableId}` : null,
    event: 'appearance_changed',
    private: true,
    onPayload: (message) => {
      const row = (message as { payload?: { user_id?: unknown } })?.payload;
      if (typeof row?.user_id === 'string' && idKey.split(',').includes(row.user_id)) retry();
    },
    onSubscriptionStatus: (status) => {
      channelLive.current = status === 'SUBSCRIBED';
      if (channelLive.current) {
        const hasRecentGoodRead =
          lastGoodReadAtRef.current > 0 && Date.now() - lastGoodReadAtRef.current < 2_000;
        if (!hadErrorOrDropRef.current && (readingRef.current || hasRecentGoodRead)) {
          if (hasRecentGoodRead) setState('live');
          return;
        }
        retry();
      } else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
        hadErrorOrDropRef.current = true;
        setState('error');
      }
    },
    onSubscriptionError: () => {
      channelLive.current = false;
      hadErrorOrDropRef.current = true;
      setState('error');
    },
  });
  return { state, retry };
}

export default useSeatedProfileSync;
