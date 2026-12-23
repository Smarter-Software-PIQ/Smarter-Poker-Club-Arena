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

export const HELD_TICKET_COUNT_TTL_MS = 15_000;
export const HELD_TICKET_COUNT_MAX_ENTRIES = 128;

interface CachedTicketCountEntry {
  count: number;
  fetchedAt: number;
  generation: number;
}

interface InFlightTicketCountEntry {
  promise: Promise<{ count: number | null; error: unknown }>;
  generation: number;
}

interface TicketCountScopeState {
  generation: number;
  cache: Map<string, CachedTicketCountEntry>;
  inFlight: Map<string, InFlightTicketCountEntry>;
  authSubWired: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const ticketCountScopes = new WeakMap<Function, TicketCountScopeState>();
const activeTicketCountScopes = new Set<TicketCountScopeState>();

function getTicketCountScope(): TicketCountScopeState | null {
  const fromFn = (supabase as unknown as { from?: unknown })?.from;
  if (typeof fromFn !== 'function') return null;
  let scope = ticketCountScopes.get(fromFn);
  if (!scope) {
    scope = {
      generation: 0,
      cache: new Map(),
      inFlight: new Map(),
      authSubWired: false,
    };
    ticketCountScopes.set(fromFn, scope);
    activeTicketCountScopes.add(scope);
  }
  if (!scope.authSubWired) {
    const onAuth = (
      supabase as unknown as {
        auth?: { onAuthStateChange?: (cb: (event: string) => void) => unknown };
      }
    )?.auth?.onAuthStateChange;
    if (typeof onAuth === 'function') {
      scope.authSubWired = true;
      try {
        onAuth((event: string) => {
          if (event === 'SIGNED_OUT') {
            invalidateHeldTicketCountCache();
          }
        });
      } catch {
        /* Test mocks without full GoTrue client remain isolated via WeakMap(supabase.from). */
      }
    }
  }
  return scope;
}

export function invalidateHeldTicketCountCache(userId?: string): void {
  for (const scope of activeTicketCountScopes) {
    scope.generation += 1;
    if (!userId) {
      scope.cache.clear();
      scope.inFlight.clear();
      continue;
    }
    const prefix = `${userId}:`;
    for (const k of scope.cache.keys()) {
      if (k.startsWith(prefix)) scope.cache.delete(k);
    }
    for (const k of scope.inFlight.keys()) {
      if (k.startsWith(prefix)) scope.inFlight.delete(k);
    }
  }
}

function readCoalescedHeldTicketCount(
  userId: string,
  clubUuid: string
): Promise<{ count: number | null; error: unknown }> {
  const scope = getTicketCountScope();
  const key = `${userId}:${clubUuid}`;
  const now = Date.now();

  if (scope) {
    const cached = scope.cache.get(key);
    if (cached && now >= cached.fetchedAt && now - cached.fetchedAt < HELD_TICKET_COUNT_TTL_MS) {
      return Promise.resolve({ count: cached.count, error: null });
    }
    const active = scope.inFlight.get(key);
    if (active && active.generation === scope.generation) {
      return active.promise;
    }
  }

  const generationAtStart = scope?.generation ?? 0;
  const queryPromise = Promise.resolve(
    supabase
      .from('tournament_tickets')
      .select('id', { count: 'exact', head: true })
      .eq('club_id', clubUuid)
      .eq('holder_id', userId)
      .eq('status', 'issued')
  ).then(({ count: held, error }) => {
    const normalized = held ?? 0;
    if (!error && scope && scope.generation === generationAtStart) {
      scope.cache.delete(key);
      scope.cache.set(key, {
        count: normalized,
        fetchedAt: Date.now(),
        generation: generationAtStart,
      });
      if (scope.cache.size > HELD_TICKET_COUNT_MAX_ENTRIES) {
        const oldestKey = scope.cache.keys().next().value;
        if (oldestKey !== undefined) scope.cache.delete(oldestKey);
      }
    }
    return { count: held, error };
  });

  if (scope) {
    const created: InFlightTicketCountEntry = {
      promise: queryPromise,
      generation: generationAtStart,
    };
    scope.inFlight.set(key, created);
    void queryPromise
      .finally(() => {
        if (scope.inFlight.get(key) === created) {
          scope.inFlight.delete(key);
        }
      })
      .catch(() => {
        /* Handled by caller. */
      });
  }

  return queryPromise;
}

/** Fired after any ticket changes hands in the Cashier, so the footer count
 *  refreshes. Lives here, not in CashierTicketBook, so the footer (which every
 *  player downloads before first paint) does not pull the Cashier's service. */
export const TICKETS_CHANGED_EVENT = 'cashier-tickets-changed';
export function announceTicketsChanged() {
  invalidateHeldTicketCountCache();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TICKETS_CHANGED_EVENT));
}

export function useHeldTicketCount(clubId: string | null | undefined): number {
  const { user } = useAuthUser();
  const userId = user?.id ?? null;
  const [count, setCount] = useState(0);

  useEffect(() => {
    setCount(0);
    if (!userId) {
      invalidateHeldTicketCountCache();
      return;
    }
    if (!clubId) return;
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
      const { count: held, error } = await readCoalescedHeldTicketCount(userId, id);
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
