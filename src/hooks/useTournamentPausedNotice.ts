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
import { serverNow } from '../utils/serverClock';
import {
  MID_HAND_FROZEN_NOTICE_MS,
  MID_HAND_QUIET_MS,
  TOURNAMENT_IDLE_NOTICE_MS,
  selectTournamentPausedNotice,
  type TournamentPausedInput,
  type TournamentPausedNotice,
} from '../utils/tournamentPausedNotice';

export interface UseTournamentPausedNoticeInput extends Omit<
  TournamentPausedInput,
  | 'msSinceProgress'
  | 'handNotRecorded'
  | 'tableHasDealt'
  | 'msEngineNoProgress'
  | 'msSinceTableChange'
  | 'decisionClockLive'
> {
  /** False for a backgrounded table in the multi-table view. */
  isActive: boolean;
  tableId: string | undefined;
  handNumber: number;
  /** When the engine last said a hand is not recorded yet; null when it has not. */
  handNotRecordedAtMs: number | null;
  /**
   * Everything a player can see change within a hand, joined: the street, the
   * board, whose turn it is, the pot. A new value is a change on the felt.
   */
  tableChangeKey?: string;
  /** The latest decision deadline shown on this client, server epoch ms; null for none. */
  decisionClockEndsAtMs?: number | null;
  /** A time bank, Run It Twice or insurance offer is open on this client. */
  decisionOfferOpen?: boolean;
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
  // Anything visible changing in the hand restarts the mid-hand quiet clock.
  const changeKey = `${progressKey}:${input.tableChangeKey ?? ''}`;
  const change = useRef({ key: changeKey, at: Date.now() });
  if (change.current.key !== changeKey) change.current = { key: changeKey, at: Date.now() };
  const changeAt = change.current.at;
  const [, setTick] = useState(0);

  const now = Date.now();
  const serverNowMs = serverNow();
  const engineSince =
    typeof input.engineNoProgressSinceMs === 'number' && input.engineNoProgressSinceMs > 0
      ? input.engineNoProgressSinceMs
      : null;
  const clockEndsAt = input.decisionClockEndsAtMs ?? 0;
  const decisionClockLive = input.decisionOfferOpen === true || clockEndsAt > serverNowMs;
  const notice = input.isActive
    ? selectTournamentPausedNotice({
        ...input,
        tableHasDealt: dealt.current.seen,
        handNotRecorded:
          input.handNotRecordedAtMs !== null && input.handNotRecordedAtMs >= progressAt,
        msSinceProgress: now - progressAt,
        msEngineNoProgress: engineSince === null ? 0 : serverNowMs - engineSince,
        msSinceTableChange: now - changeAt,
        decisionClockLive,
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

  // Mid-hand: the engine has said the hand is not advancing and something
  // here still holds the line back. Look again when the last of them is due.
  const waitingMidHand =
    input.isActive &&
    input.isTournament &&
    input.isHandInProgress &&
    engineSince !== null &&
    notice === null &&
    input.decisionOfferOpen !== true;
  useEffect(() => {
    if (!waitingMidHand || engineSince === null) return undefined;
    const due = Math.max(
      engineSince + MID_HAND_FROZEN_NOTICE_MS - serverNow(),
      changeAt + MID_HAND_QUIET_MS - Date.now(),
      clockEndsAt - serverNow()
    );
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.max(250, due + 50));
    return () => window.clearTimeout(timer);
  }, [waitingMidHand, engineSince, changeAt, clockEndsAt]);

  return notice;
}
