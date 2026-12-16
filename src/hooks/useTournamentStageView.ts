/**
 * Creation readiness can be withdrawn after a plan is sealed. The existing
 * player-scoped stage view is authoritative for these reads. A registry
 * downgrade never changes the right to see a bag or opt in to a later day.
 *
 * `refreshKey` re-reads the view when something the caller already watches
 * changes (the tournament status moving RUNNING -> BAGGED -> RUNNING); there is
 * no polling here.
 */
import { useCallback, useEffect, useState } from 'react';
import { useUserStore } from '../stores/useUserStore';
import {
  readTournamentStageView,
  type TournamentStageView,
} from '../services/TournamentStageService';

export interface StageViewState {
  /** Present only when the viewer can read a sealed event plan. */
  view: TournamentStageView | null;
  loading: boolean;
  /** Failed/refused reads cannot establish that this is an ordinary first day. */
  unknown: boolean;
  reload: () => void;
}

export function useTournamentStageView(
  tournamentId: string | null | undefined,
  refreshKey: unknown = null
): StageViewState {
  const viewer = useUserStore((state) => state.user?.id);
  const [answer, setAnswer] = useState<{
    viewer: string | undefined;
    tournamentId: string;
    refreshKey: unknown;
    nonce: number;
    view: TournamentStageView | null;
    loading: boolean;
    unknown: boolean;
  } | null>(null);
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!tournamentId) {
      setAnswer(null);
      return;
    }
    let live = true;
    const controller = new AbortController();
    const scope = { viewer, tournamentId, refreshKey, nonce };
    setAnswer({ ...scope, view: null, loading: true, unknown: false });
    void readTournamentStageView(tournamentId, controller.signal).then(
      (read) => {
        if (!live) return;
        setAnswer({
          ...scope,
          view: read.status === 'ok' && read.view.plan ? read.view : null,
          loading: false,
          unknown: read.status !== 'ok',
        });
      },
      () => {
        if (live) setAnswer({ ...scope, view: null, loading: false, unknown: true });
      }
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [viewer, tournamentId, refreshKey, nonce]);

  // Effects run after rendering: an old event/status must never be projected
  // into the new scope while its read is still being started.
  const current =
    tournamentId &&
    answer?.tournamentId === tournamentId &&
    answer.viewer === viewer &&
    Object.is(answer.refreshKey, refreshKey) &&
    answer.nonce === nonce;
  return {
    view: current ? answer.view : null,
    loading: Boolean(tournamentId) && (!current || answer.loading),
    unknown: Boolean(current && answer.unknown),
    reload,
  };
}

/**
 * Read sealed schedules for a handful of events at once (the lobby's bagged
 * cards). Only the ids given are read; a lobby passes just its BAGGED rows.
 */
export function useTournamentStageViews(
  ids: readonly string[]
): Record<string, TournamentStageView> {
  const viewer = useUserStore((state) => state.user?.id);
  const [answer, setAnswer] = useState<{
    viewer: string | undefined;
    key: string;
    views: Record<string, TournamentStageView>;
  } | null>(null);
  const key = [...ids].sort().join(',');

  useEffect(() => {
    if (key === '') {
      setAnswer(null);
      return;
    }
    let live = true;
    const controller = new AbortController();
    setAnswer(null);
    void Promise.all(
      key.split(',').map((id) => readTournamentStageView(id, controller.signal))
    ).then(
      (reads) => {
        if (!live) return;
        const next: Record<string, TournamentStageView> = {};
        for (const read of reads) {
          if (read.status === 'ok' && read.view.plan) next[read.view.tournamentId] = read.view;
        }
        setAnswer({ viewer, key, views: next });
      },
      () => {
        if (live) setAnswer({ viewer, key, views: {} });
      }
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [viewer, key]);

  return answer?.key === key && answer.viewer === viewer ? answer.views : {};
}
