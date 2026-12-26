/**
 * WHO MAY OPEN CLUB DATA, AND HOW MUCH OF IT (Dan 2026-10-17)
 * ============================================================================
 * "CLUB OWNERS SEE EVERYTHING, AGENTS SEE THERE GENERATED STATS + DOWNLINES,
 * REGULAR PLAYER ACCOUNTS DONT SEE THE DATA BUTTON OR PAGES."
 *
 * The answer comes from the database (fn_ca_club_data_scope), the same
 * function ca_club_data_screen enforces, so the footer never offers a door
 * the page would refuse:
 *   'club'      the owner, co-owner, admins (and platform admins)
 *   'downline'  agents of every rank: themselves and their downline
 *   null        everyone else: no Data door, and the page refuses
 *
 * The answer is remembered per account and club for the session, so the
 * footer does not change shape on every page. Until it is known the footer
 * shows the member doors (most accounts are players); an operator's Data
 * door appears as soon as the read lands.
 */
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useAuthUser } from './useAuthUser';
import { masterBus } from '../core/MasterBus';
import { isUUID, resolveClubUUID } from '../utils/clubIdResolver';

export type ClubDataScope = 'club' | 'downline' | null;

const memory = new Map<string, ClubDataScope>();
const STORAGE_PREFIX = 'ca.clubDataScope.';

function cacheKey(userId: string, club: string): string {
  return `${userId}:${club}`;
}

export function readCachedClubDataScope(
  userId: string | null | undefined,
  club: string | null | undefined
): ClubDataScope | undefined {
  if (!userId || !club) return undefined;
  const key = cacheKey(userId, club);
  if (memory.has(key)) return memory.get(key);
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + key);
    if (raw === 'club' || raw === 'downline') return raw;
    if (raw === 'none') return null;
  } catch {
    /* storage can be unavailable; the read below answers */
  }
  return undefined;
}

function writeCache(userId: string, club: string, scope: ClubDataScope): void {
  const key = cacheKey(userId, club);
  memory.set(key, scope);
  try {
    sessionStorage.setItem(STORAGE_PREFIX + key, scope ?? 'none');
  } catch {
    /* best effort */
  }
}

/** Test seam: forget every remembered answer. */
export function clearClubDataScopeCache(): void {
  memory.clear();
}

const inFlight = new Map<string, Promise<ClubDataScope | undefined>>();

/**
 * One read per account and club at a time, shared by the footer, the Club
 * Operations doors and ClubDataGuard (one RPC where there used to be two on
 * every Data visit). Resolves `undefined` when the answer is unknown; an
 * unknown permission never opens anything.
 */
export function fetchClubDataScope(
  userId: string,
  club: string
): Promise<ClubDataScope | undefined> {
  const key = cacheKey(userId, club);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const read = (async (): Promise<ClubDataScope | undefined> => {
    try {
      const id = isUUID(club) ? club : await resolveClubUUID(club);
      if (!id || !isUUID(id)) return undefined;
      const { data, error } = await supabase.rpc('fn_ca_club_data_scope', { p_club_id: id });
      if (error) return undefined;
      const scope: ClubDataScope = data === 'club' || data === 'downline' ? data : null;
      writeCache(userId, club, scope);
      return scope;
    } catch {
      return undefined;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, read);
  return read;
}

/**
 * THE REMEMBERED ANSWER IS A HINT, NOT THE ANSWER (Dan 2026-12-24). The
 * session cache paints the footer without a flicker, but the database is asked
 * again on every mount, when the tab comes back into view and when a member's
 * role changes. It used to be asked once per session: an agent promoted to
 * admin kept "Agent Data", and a removed agent kept the Data door, until the
 * app was closed.
 */
export function useClubDataScope(club: string | null | undefined): {
  scope: ClubDataScope;
  known: boolean;
} {
  const { user } = useAuthUser();
  const userId = user?.id ?? null;
  const cached = readCachedClubDataScope(userId, club);
  const [answer, setAnswer] = useState<{ key: string; scope: ClubDataScope } | null>(null);
  const [revision, setRevision] = useState(0);
  const key = userId && club ? cacheKey(userId, club) : null;

  useEffect(() => {
    if (!userId || !club) return;
    let dead = false;
    void fetchClubDataScope(userId, club).then((scope) => {
      if (!dead && scope !== undefined) setAnswer({ key: cacheKey(userId, club), scope });
    });
    return () => {
      dead = true;
    };
  }, [userId, club, revision]);

  useEffect(() => {
    const askAgain = () => setRevision((value) => value + 1);
    const onVisible = () => {
      if (document.visibilityState === 'visible') askAgain();
    };
    document.addEventListener('visibilitychange', onVisible);
    const unsubscribe = masterBus.subscribeDebounced('MEMBER_ROLE_CHANGED', askAgain, 150);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      unsubscribe();
    };
  }, []);

  if (answer && answer.key === key) return { scope: answer.scope, known: true };
  if (cached !== undefined) return { scope: cached, known: true };
  return { scope: null, known: false };
}
