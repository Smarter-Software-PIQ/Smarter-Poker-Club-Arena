import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import type { PaidEntryHistory } from './tournamentStartHere';

/**
 * HAS THIS PLAYER EVER ENTERED A PAID TOURNAMENT? (2026-12-31)
 *
 * The lobby already reads the viewer's `tournament_players` rows, but only
 * their tournament ids, and it knows the price only of events still on the
 * board. So the question needs one read of its own: the viewer's own entries
 * (the row policy `tournament_players_select` and the index on `user_id`),
 * joined to the event's price, first match only. No migration, no new function.
 *
 * "Yes" never changes back, so it is kept on the device and the read is not
 * repeated. "No" is asked again on the next visit. A read that fails answers
 * `null`, which shows nothing (CLAUDE.md 10.86 rule 1).
 */
const STORAGE_PREFIX = 'ca_paid_tournament_entry:';

function remembered(userId: string): boolean {
  try {
    return localStorage.getItem(STORAGE_PREFIX + userId) === '1';
  } catch {
    return false;
  }
}

function remember(userId: string): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + userId, '1');
  } catch {
    /* Storage is only a saved round trip; the answer is still shown. */
  }
}

/** One indexed read: is there any entry of this player in an event with a price? */
export async function readPaidEntryHistory(
  userId: string,
  signal?: AbortSignal
): Promise<PaidEntryHistory> {
  try {
    let query = supabase
      .from('tournament_players')
      .select('tournament_id, tournaments!inner(buy_in_amount)')
      .eq('user_id', userId)
      .gt('tournaments.buy_in_amount', 0)
      .limit(1);
    if (signal) query = query.abortSignal(signal);
    const { data, error } = await query;
    if (signal?.aborted) return null;
    if (error || !Array.isArray(data)) {
      reportError(error, 'usePaidEntryHistory.unreadable');
      return null;
    }
    return data.length > 0;
  } catch (error) {
    if (!signal?.aborted) reportError(error, 'usePaidEntryHistory.unreadable');
    return null;
  }
}

/**
 * `paidOnBoard`: the loaded board already shows the viewer holding a paid
 * entry, which answers the question without a read.
 */
export function usePaidEntryHistory(
  userId: string | null | undefined,
  paidOnBoard: boolean
): PaidEntryHistory {
  const [answer, setAnswer] = useState<{ userId: string; value: PaidEntryHistory } | null>(null);

  useEffect(() => {
    if (!userId) return;
    if (paidOnBoard || remembered(userId)) {
      remember(userId);
      setAnswer({ userId, value: true });
      return;
    }
    const abort = new AbortController();
    void readPaidEntryHistory(userId, abort.signal).then((value) => {
      if (abort.signal.aborted) return;
      if (value === true) remember(userId);
      setAnswer({ userId, value });
    });
    return () => abort.abort();
  }, [userId, paidOnBoard]);

  // An answer read for another account is never shown to this one.
  return userId && answer?.userId === userId ? answer.value : null;
}
