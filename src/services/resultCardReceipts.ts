/**
 * THE RESULT CARD'S RECEIPTS (Dan 2026-12-30). See migration
 * 20261230231719_a_finished_game_waits_for_the_player_who_has_not_seen_it.
 *
 * The card is display, and so is this: a receipt that cannot be written never
 * holds up the card, and an unanswered question brings nothing back.
 */
import { supabase } from '../lib/supabase';
import { readLocalSession } from '../lib/authUtils';
import { reportError } from '../utils/errorReporter';
import { peekSessionSummary } from './pendingSessionSummary';
import { reportRemovedTournamentSeats } from './tournamentSeatExitReport';

export type ResultCardStep = 'shown' | 'play_again' | 'dismissed';

const written = new Set<string>();

export async function recordResultCardStep(
  tournamentId: string,
  step: ResultCardStep
): Promise<void> {
  const key = `${readLocalSession()?.userId}:${tournamentId}:${step}`;
  if (written.has(key)) return;
  written.add(key);
  try {
    const { error } = await supabase.rpc('ca_result_card_step', {
      p_tournament_id: tournamentId,
      p_step: step,
    });
    if (error) throw error;
  } catch (error) {
    written.delete(key);
    reportError(error, 'resultCardReceipts.step_failed', { tournamentId, step });
  }
}

let askedFor: string | null = null;

/**
 * Bring back the one finish this player never closed the card on. Asked once
 * per page load and account, never while a card is up and never at a table:
 * the felt a player is sitting at outranks a game that is over.
 */
export async function restoreUnseenFinish(isAtTable: () => boolean): Promise<void> {
  const userId = readLocalSession()?.userId;
  if (!userId || askedFor === userId || peekSessionSummary() || isAtTable()) return;
  askedFor = userId;
  try {
    const { data, error } = await supabase.rpc('ca_my_unseen_finish');
    if (error) throw error;
    const tableId = (data as { table_id?: unknown } | null)?.table_id;
    if (typeof tableId !== 'string') return;
    await reportRemovedTournamentSeats(
      [tableId],
      userId,
      () => readLocalSession()?.userId === userId && !peekSessionSummary() && !isAtTable()
    );
  } catch (error) {
    askedFor = null;
    reportError(error, 'resultCardReceipts.unseen_finish_failed');
  }
}

/** Tests only. */
export function resetResultCardReceipts(): void {
  written.clear();
  askedFor = null;
}
