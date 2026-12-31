import { useEffect, useRef, useState } from 'react';
import {
  LeaderboardService,
  type LeaderboardPrizePlace,
  type LeaderboardPrizeStanding,
  type LeaderboardLastWinners,
} from '../services/LeaderboardService';

export interface PrizePlacesState {
  places: LeaderboardPrizePlace[];
  standing: LeaderboardPrizeStanding | null;
  winners: LeaderboardLastWinners | null;
}

const EMPTY: PrizePlacesState = { places: [], standing: null, winners: null };

/**
 * The live prize places of a union board, read again whenever the board
 * refreshes. The service reports a failed read; the last good answer for the
 * same board stays on screen, and another board never shows it.
 */
export function useLeaderboardPrizePlaces(
  boardId: string | null,
  period: 'weekly' | 'monthly',
  liveRound: boolean,
  refreshKey: unknown
): PrizePlacesState {
  const [state, setState] = useState<PrizePlacesState>(EMPTY);
  const shown = useRef('');
  useEffect(() => {
    const key = `${boardId}:${period}:${liveRound}`;
    if (shown.current !== key) {
      shown.current = key;
      setState(EMPTY);
    }
    if (!boardId) return undefined;
    let current = true;
    if (liveRound) {
      LeaderboardService.getPrizeStandings(boardId, period)
        .then((standing) => {
          if (current) setState((prev) => ({ ...prev, standing, places: standing?.places ?? [] }));
        })
        .catch(() => {});
    }
    LeaderboardService.getLastWinners(boardId, period)
      .then((winners) => {
        if (current) setState((prev) => ({ ...prev, winners }));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [boardId, period, liveRound, refreshKey]);
  return state;
}
