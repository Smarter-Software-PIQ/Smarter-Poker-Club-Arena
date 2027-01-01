/**
 * Who an agent should follow up with today (fn_ca_promo_follow_up_list). The
 * database decides whose list the caller may read and who is never on one.
 */
import { supabase } from '../lib/supabase';

/** 'other' is a reason the database has added and this build has no words for yet. */
export type FollowUpKind = 'expiring' | 'close' | 'out' | 'low' | 'unplayed' | 'other';

export interface FollowUpPlayer {
  userId: string;
  name: string;
  kind: FollowUpKind;
  chips: number;
  fees: number | null;
  lastPlayedAt: string | null;
  /** When the first of these promo chips ends; only for 'expiring'. */
  expiresAt: string | null;
  /** Undefined where automatic messages are not installed. */
  lastAutoMessageAt?: string | null;
}

export type FollowUpRead =
  | { state: 'ready'; total: number; players: FollowUpPlayer[] }
  /** Not installed yet, or not this person's to read: the page shows nothing. */
  | { state: 'none' }
  | { state: 'error' };

const KINDS: readonly string[] = ['expiring', 'close', 'out', 'low', 'unplayed'];
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function playerOf(row: Record<string, unknown>): FollowUpPlayer | null {
  const chips = Number(row.chips);
  if (typeof row.user_id !== 'string' || typeof row.kind !== 'string' || !Number.isFinite(chips))
    return null;
  return {
    userId: row.user_id,
    name: text(row.name) || 'Player',
    // The player is on the list whatever the reason is called: never dropped for it.
    kind: KINDS.includes(row.kind) ? (row.kind as FollowUpKind) : 'other',
    chips,
    fees: typeof row.fees === 'number' ? row.fees : null,
    lastPlayedAt: text(row.last_played_at),
    expiresAt: text(row.expires_at),
    ...('last_auto_message_at' in row ? { lastAutoMessageAt: text(row.last_auto_message_at) } : {}),
  };
}

export async function readPromoFollowUps(clubUuid: string): Promise<FollowUpRead> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_promo_follow_up_list', {
      p_club_id: clubUuid,
    });
    if (error)
      return { state: error.code === 'PGRST202' || error.code === '42883' ? 'none' : 'error' };
    if (data?.ok === false) return { state: 'none' };
    if (data?.ok !== true || !Array.isArray(data.players)) return { state: 'error' };
    const players = (data.players as Record<string, unknown>[])
      .map(playerOf)
      .filter((p): p is FollowUpPlayer => p !== null);
    return { state: 'ready', total: Number(data.total) || players.length, players };
  } catch {
    return { state: 'error' };
  }
}
