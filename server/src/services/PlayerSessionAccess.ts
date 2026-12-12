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

/**
 * Extract (userId, clubId) when a `public.club_members` row is deleted or
 * transitions out of active membership (matching ChannelWebSocketServer's
 * membership gate: `is_active === true && membership_lifecycle_status === 'active'`).
 */
export function extractClubAccessRevocation(
  eventType: string,
  payload: { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
): { userId: string; clubId: string | null } | null {
  if (eventType === 'DELETE') {
    const row = payload?.old;
    if (!row || typeof row !== 'object') return null;
    const userId = typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : null;
    const clubId = typeof row.club_id === 'string' && row.club_id.length > 0 ? row.club_id : null;
    return userId ? { userId, clubId } : null;
  }
  const row = payload?.new;
  if (!row || typeof row !== 'object') return null;
  const status = typeof row.status === 'string' ? row.status.toLowerCase() : '';
  const lifecycle =
    typeof row.membership_lifecycle_status === 'string'
      ? row.membership_lifecycle_status.toLowerCase()
      : null;
  const revoked =
    row.is_active === false ||
    (lifecycle !== null && lifecycle !== 'active') ||
    REVOKED_CLUB_MEMBER_STATUSES.has(status);
  if (!revoked) return null;
  const userId = typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : null;
  const clubId = typeof row.club_id === 'string' && row.club_id.length > 0 ? row.club_id : null;
  return userId ? { userId, clubId } : null;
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
 * Prompt club-kick / club-ban / membership-deactivation push subscription on
 * `public.club_members` (which is published in `supabase_realtime`).
 * Avoids waiting up to REAUTH_INTERVAL_MS (5 minutes) before rechecking table
 * access or evicting club channel rooms. Session-wide revocations (Sign Out
 * Everywhere / account lockouts) are already propagated via
 * `public.ca_player_session_revocations` in `subscribePlayerSessionRevocations`.
 */
export function subscribePlayerAccessRevocations(handlers: {
  onClubAccessRevoked: (userId: string, clubId: string | null) => void;
  onRecovered?: (isCurrent: () => boolean) => void;
}): () => void {
  let disposed = false,
    subscribed = false,
    generation = 0;
  const channel = supabase
    .channel('engine-player-access-revocations')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'club_members' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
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
          'DELETE',
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) handlers.onClubAccessRevoked(hit.userId, hit.clubId);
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
      handlers.onRecovered?.(() => !disposed && subscribed && generation === original);
    });
  return () => {
    disposed = true;
    generation++;
    void supabase.removeChannel(channel);
  };
}
