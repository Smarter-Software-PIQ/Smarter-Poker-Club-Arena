/**
 * How many unused tickets the signed-in player holds in one club (Dan
 * 2026-12-10: "make it more clear ... where to find the tickets, and how many
 * you have"). Drives the count on the footer's Cashier door.
 *
 * One head-only count, read when the club changes, when the tab comes back to
 * the front, and when the Cashier announces a ticket changed hands. No
 * subscription: Realtime capacity is the platform's scarce resource
 * (docs, club-arena-realtime-capacity), and a ticket waits for days, not
 * seconds. A read that fails leaves the last known count in place rather
 * than claiming zero.
 */
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuthUser } from './useAuthUser';
import { isEntityId } from '../utils/entityId';
import { resolveClubUUIDStrict } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';

/** Fired after any ticket changes hands in the Cashier, so the footer count
 *  refreshes. Lives here, not in CashierTicketBook, so the footer (which every
 *  player downloads before first paint) does not pull the Cashier's service. */
export const TICKETS_CHANGED_EVENT = 'cashier-tickets-changed';
export function announceTicketsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TICKETS_CHANGED_EVENT));
}

export function useHeldTicketCount(clubId: string | null | undefined): number {
  const { user } = useAuthUser();
  const userId = user?.id ?? null;
  const [count, setCount] = useState(0);

  useEffect(() => {
    setCount(0);
    if (!userId || !clubId) return;
    let live = true;
    let version = 0;
    // The footer can carry a club slug; the ticket table is keyed by its id.
    let clubUuid: Promise<string | null> | null = null;
    const club = () =>
      (clubUuid ??= isEntityId(clubId)
        ? Promise.resolve(clubId)
        : resolveClubUUIDStrict(clubId).catch(() => null));
    const read = async () => {
      const mine = ++version;
      const id = await club();
      if (!live || mine !== version || !id) return;
      const { count: held, error } = await supabase
        .from('tournament_tickets')
        .select('id', { count: 'exact', head: true })
        .eq('club_id', id)
        .eq('holder_id', userId)
        .eq('status', 'issued');
      if (!live || mine !== version) return;
      if (error) {
        reportError(error, 'useHeldTicketCount');
        return;
      }
      setCount(held ?? 0);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void read();
    };
    const onChanged = () => void read();
    void read();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(TICKETS_CHANGED_EVENT, onChanged);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(TICKETS_CHANGED_EVENT, onChanged);
    };
  }, [userId, clubId]);

  return count;
}
