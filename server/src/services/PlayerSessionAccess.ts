import { supabase } from './supabase/client.js';

export type PlayerSessionVerdict = 'alive' | 'revoked' | 'unknown';
interface SessionDatabase {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}
export function tokenSessionId(token: string): string | null {
  try {
    const value = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
    ).session_id;
    return typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
      ? value
      : null;
  } catch {
    return null;
  }
}
/** Cryptographic identity must be verified before this helper is called. No grant cache. */
export async function playerSessionVerdict(
  userId: string,
  token: string,
  db: SessionDatabase = supabase
): Promise<PlayerSessionVerdict> {
  try {
    const { data, error } = await db.rpc('fn_ca_player_session_live', {
      p_user_id: userId,
      p_session_id: tokenSessionId(token),
    });
    if (error || typeof data !== 'boolean') return 'unknown';
    return data ? 'alive' : 'revoked';
  } catch {
    return 'unknown';
  }
}
const REVOKED_CLUB_MEMBER_STATUSES = new Set([
  'banned',
  'suspended',
  'kicked',
  'removed',
  'left',
  'rejected',
]);

const SUSPENDED_ACCOUNT_STATUSES = new Set(['banned', 'suspended', 'closed', 'disabled']);

/** Extract userId when a Sign Out Everywhere security audit row commits. */
export function extractSignOutEverywhereUserId(payload: {
  new?: Record<string, unknown> | null;
}): string | null {
  const row = payload?.new;
  if (!row || typeof row !== 'object') return null;
  if (row.event !== 'sign_out_everywhere' || row.outcome !== 'revoked') return null;
  return typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : null;
}

/** Extract (userId, clubId) when a club blacklist or member kick/suspend event commits. */
export function extractClubAccessRevocation(
  table: 'club_blacklist' | 'club_members',
  eventType: string,
  payload: { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
): { userId: string; clubId: string | null } | null {
  if (table === 'club_blacklist') {
    const row = payload?.new;
    if (!row || typeof row !== 'object') return null;
    if (row.is_active === false) return null;
    const userId = typeof row.user_id === 'string' ? row.user_id : null;
    const clubId = typeof row.club_id === 'string' ? row.club_id : null;
    return userId ? { userId, clubId } : null;
  }
  if (eventType === 'DELETE') {
    const row = payload?.old;
    if (!row || typeof row !== 'object') return null;
    const userId = typeof row.user_id === 'string' ? row.user_id : null;
    const clubId = typeof row.club_id === 'string' ? row.club_id : null;
    return userId ? { userId, clubId } : null;
  }
  const row = payload?.new;
  if (!row || typeof row !== 'object') return null;
  const status = typeof row.status === 'string' ? row.status.toLowerCase() : '';
  const banned = row.is_banned === true || REVOKED_CLUB_MEMBER_STATUSES.has(status);
  if (!banned) return null;
  const userId = typeof row.user_id === 'string' ? row.user_id : null;
  const clubId = typeof row.club_id === 'string' ? row.club_id : null;
  return userId ? { userId, clubId } : null;
}

/** Extract userId when a profile transitions to banned/suspended/closed. */
export function extractAccountSuspensionUserId(payload: {
  new?: Record<string, unknown> | null;
}): string | null {
  const row = payload?.new;
  if (!row || typeof row !== 'object') return null;
  const status =
    typeof row.account_status === 'string'
      ? row.account_status.toLowerCase()
      : typeof row.status === 'string'
        ? row.status.toLowerCase()
        : '';
  const suspended =
    row.is_banned === true || row.is_suspended === true || SUSPENDED_ACCOUNT_STATUSES.has(status);
  if (!suspended) return null;
  const userId =
    typeof row.id === 'string' ? row.id : typeof row.user_id === 'string' ? row.user_id : null;
  return userId && userId.length > 0 ? userId : null;
}

/** Explicit transaction event, no correctness/repair polling or scheduled work. */
export function subscribePlayerSessionRevocations(
  onRevoke: (userId: string) => void,
  onRecovered?: (isCurrent: () => boolean) => void
): () => void {
  let disposed = false,
    subscribed = false,
    generation = 0;
  const channel = supabase
    .channel('engine-player-session-revocations')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'ca_player_session_revocations' },
      (payload) => {
        if (disposed) return;
        const userId = (payload.new as Record<string, unknown>)?.user_id;
        if (typeof userId === 'string') onRevoke(userId);
      }
    )
    .subscribe((status) => {
      if (disposed) return;
      if (status !== 'SUBSCRIBED') {
        subscribed = false;
        generation++;
        return;
      }
      if (subscribed) return;
      subscribed = true;
      const original = ++generation;
      onRecovered?.(() => !disposed && subscribed && generation === original);
    });
  return () => {
    disposed = true;
    generation++;
    void supabase.removeChannel(channel);
  };
}

/**
 * Prompt club-kick / club-ban / account-suspension push subscription.
 * Avoids waiting up to REAUTH_INTERVAL_MS (5 minutes) before closing or
 * evicting sockets after a staff kick, blacklist insert, or account suspension.
 */
export function subscribePlayerAccessRevocations(handlers: {
  onSignOutEverywhere?: (userId: string) => void;
  onClubAccessRevoked: (userId: string, clubId: string | null) => void;
  onAccountSuspended: (userId: string) => void;
}): () => void {
  let disposed = false;
  const channel = supabase
    .channel('engine-player-access-revocations')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'account_security_events' },
      (payload) => {
        if (disposed) return;
        const userId = extractSignOutEverywhereUserId(
          payload as { new?: Record<string, unknown> | null }
        );
        if (userId) handlers.onSignOutEverywhere?.(userId);
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'club_blacklist' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
          'club_blacklist',
          String((payload as { eventType?: string }).eventType ?? 'INSERT'),
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) handlers.onClubAccessRevoked(hit.userId, hit.clubId);
      }
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'club_members' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
          'club_members',
          'UPDATE',
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) handlers.onClubAccessRevoked(hit.userId, hit.clubId);
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'club_members' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
          'club_members',
          'DELETE',
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) handlers.onClubAccessRevoked(hit.userId, hit.clubId);
      }
    )
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, (payload) => {
      if (disposed) return;
      const userId = extractAccountSuspensionUserId(
        payload as { new?: Record<string, unknown> | null }
      );
      if (userId) handlers.onAccountSuspended(userId);
    })
    .subscribe();
  return () => {
    disposed = true;
    void supabase.removeChannel(channel);
  };
}
