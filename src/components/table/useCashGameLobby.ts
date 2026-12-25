import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchCashGameLobby,
  invalidateCashGameLobbyInFlight,
  type CashGameLobby,
} from '../../services/cashGameLobby';
import { useUserStore } from '../../stores/useUserStore';
import { isGameGone } from './mustMoveLobbyCopy';
import { masterBus } from '../../core/MasterBus';

// Share fresh server replies only between currently mounted views of the same queue.
// No reply is cached across openings or viewer changes.
const lobbyReaders = new Set<{
  gameId: string;
  viewerId: string | null;
  receive: (lobby: CashGameLobby) => void;
}>();

/** A reply belongs to one viewer, game and opening; the newest explicit read wins. */
export function useCashGameLobby(
  gameId: string | null | undefined,
  enabled: boolean,
  pollMs: number,
  refreshKey = 0
) {
  const viewerId = useUserStore((state) => state.user?.id ?? null);
  const session = useMemo(
    () => ({
      active: false,
      read: 0,
      pendingRead: null as number | null,
      action: null as symbol | null,
      lastReceivedAt: 0,
    }),
    [gameId, enabled, viewerId]
  );
  const [snapshot, setSnapshot] = useState<{
    session: typeof session;
    lobby: CashGameLobby | null;
    error: unknown;
  } | null>(null);
  const [busySession, setBusySession] = useState<typeof session | null>(null);

  useEffect(() => {
    session.active = enabled && Boolean(gameId);
    return () => {
      session.active = false;
      session.read++;
      session.action = null;
      session.lastReceivedAt = 0;
    };
  }, [session, enabled, gameId]);

  useEffect(() => {
    if (!enabled || !gameId) return;
    const reader = {
      gameId,
      viewerId,
      receive: (lobby: CashGameLobby) => {
        if (!session.active || session.action !== null) return;
        // An older in-flight response cannot undo a fresher shared reply.
        session.read++;
        session.lastReceivedAt = Date.now();
        setSnapshot({ session, lobby, error: null });
      },
    };
    lobbyReaders.add(reader);
    return () => {
      lobbyReaders.delete(reader);
    };
  }, [enabled, gameId, viewerId, session]);

  const executeLoad = useCallback(
    async (passive: boolean, isEffectActive?: () => boolean) => {
      if (!session.active || !gameId) return;
      if (!passive) {
        session.lastReceivedAt = 0;
        if (typeof invalidateCashGameLobbyInFlight === 'function') {
          invalidateCashGameLobbyInFlight(gameId);
        }
      }
      const read = ++session.read;
      session.pendingRead = read;
      const current = () => session.active && session.read === read;
      try {
        const lobby = passive
          ? await fetchCashGameLobby(gameId, {
              passive: true,
              viewerId,
              isOwnerActive: () => (isEffectActive ? isEffectActive() : true) && current(),
            })
          : await fetchCashGameLobby(gameId);
        if (current()) {
          session.lastReceivedAt = Date.now();
          setSnapshot({ session, lobby, error: null });
          for (const reader of lobbyReaders) {
            if (reader.gameId === gameId && reader.viewerId === viewerId) reader.receive(lobby);
          }
        }
      } catch (error) {
        if (!current()) return;
        setSnapshot((previous) => ({
          session,
          // A temporary failure retains only this viewer's current opening.
          lobby: !isGameGone(error) && previous?.session === session ? previous.lobby : null,
          error,
        }));
      } finally {
        // A superseded reply cannot release a newer read's polling hold.
        if (session.pendingRead === read) session.pendingRead = null;
      }
    },
    [gameId, viewerId, session]
  );

  const load = useCallback(() => executeLoad(false), [executeLoad]);

  useEffect(() => {
    if (!enabled || !gameId) return;
    let effectActive = true;
    const isEffectLive = () => effectActive;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const minPollGapMs = Math.min(pollMs, 2_500);
    if (!isHidden()) void executeLoad(true, isEffectLive);
    const timer = window.setInterval(() => {
      if (isHidden()) return;
      if (session.lastReceivedAt > 0 && Date.now() - session.lastReceivedAt < minPollGapMs) {
        return;
      }
      // Let a slow reply finish, and let mutations perform their own confirmation read.
      if (session.pendingRead === null && session.action === null) {
        void executeLoad(true, isEffectLive);
      }
    }, pollMs);
    const onVisible = () => {
      if (!isHidden() && session.pendingRead === null && session.action === null) {
        void executeLoad(true, isEffectLive);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      effectActive = false;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [enabled, gameId, executeLoad, pollMs, refreshKey, session]);

  const beginAction = useCallback(() => {
    // A ref-backed token closes the same-render double-tap window too.
    if (!session.active || session.action) return null;
    const token = Symbol();
    session.action = token;
    session.lastReceivedAt = 0;
    session.read++;
    setBusySession(session);
    return {
      isCurrent: () => session.active && session.action === token,
      finish: () => {
        if (session.action !== token) return;
        session.action = null;
        setBusySession((current) => (current === session ? null : current));
      },
    };
  }, [session]);

  useEffect(() => {
    if (!enabled || !gameId) return;
    let effectActive = true;
    // A confirmed join/leave changes the same queue shown by every game surface.
    const unsubscribe = masterBus.subscribe('WAITLIST_CHANGED', () => {
      session.lastReceivedAt = 0;
      void executeLoad(true, () => effectActive);
    });
    return () => {
      effectActive = false;
      unsubscribe();
    };
  }, [enabled, gameId, executeLoad, session]);

  const current = snapshot?.session === session ? snapshot : null;
  return {
    lobby: current?.lobby ?? null,
    error: current?.error ?? null,
    busy: busySession === session && session.action !== null,
    load,
    beginAction,
  };
}
