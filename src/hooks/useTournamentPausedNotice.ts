/**
 * The clock behind the calm "Tournament Paused" line (2026-12-30).
 *
 * The selector in utils/tournamentPausedNotice is pure; this supplies the two
 * things it cannot know: how long the table has gone without a new hand, and
 * whether the engine's "hand not recorded" event is still about the hand on
 * the felt. One timer, armed only while a tournament table is between hands,
 * and no polling.
 */
import { useEffect, useRef, useState } from 'react';
import {
  TOURNAMENT_IDLE_NOTICE_MS,
  selectTournamentPausedNotice,
  type TournamentPausedInput,
  type TournamentPausedNotice,
} from '../utils/tournamentPausedNotice';

export interface UseTournamentPausedNoticeInput extends Omit<
  TournamentPausedInput,
  'msSinceProgress' | 'handNotRecorded' | 'tableHasDealt'
> {
  /** False for a backgrounded table in the multi-table view. */
  isActive: boolean;
  tableId: string | undefined;
  handNumber: number;
  /** When the engine last said a hand is not recorded yet; null when it has not. */
  handNotRecordedAtMs: number | null;
}

export function useTournamentPausedNotice(
  input: UseTournamentPausedNoticeInput
): TournamentPausedNotice | null {
  const progressKey = `${input.tableId ?? ''}:${input.handNumber}:${input.isHandInProgress ? 1 : 0}`;
  const progress = useRef({ key: progressKey, at: Date.now() });
  if (progress.current.key !== progressKey) progress.current = { key: progressKey, at: Date.now() };
  const progressAt = progress.current.at;
  // Latched per table: a rebuilt table may report hand 0 until it deals again.
  const dealt = useRef({ tableId: input.tableId, seen: false });
  if (dealt.current.tableId !== input.tableId)
    dealt.current = { tableId: input.tableId, seen: false };
  if (input.handNumber > 0 || input.isHandInProgress) dealt.current.seen = true;
  const [, setTick] = useState(0);

  const now = Date.now();
  const notice = input.isActive
    ? selectTournamentPausedNotice({
        ...input,
        tableHasDealt: dealt.current.seen,
        handNotRecorded:
          input.handNotRecordedAtMs !== null && input.handNotRecordedAtMs >= progressAt,
        msSinceProgress: now - progressAt,
      })
    : null;

  const waiting =
    input.isActive && input.isTournament && !input.isHandInProgress && notice === null;
  useEffect(() => {
    if (!waiting) return undefined;
    const due = progressAt + TOURNAMENT_IDLE_NOTICE_MS - Date.now();
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(250, due + 50));
    return () => window.clearTimeout(timer);
  }, [waiting, progressAt]);

  return notice;
}
