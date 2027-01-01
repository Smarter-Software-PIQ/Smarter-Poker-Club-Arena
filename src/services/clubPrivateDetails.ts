import { supabase } from '../lib/supabase';

/**
 * A club's lobby message and settings, for the people in it.
 *
 * `clubs` answers anybody about any club, because the join page, club search and
 * an invitation need its name and picture. The message a club writes to its
 * members and its settings are not for strangers, so the app reads them here
 * (migration 20270101063252) and never names those columns in a read of `clubs`.
 * tests/a-clubs-message-is-read-through-its-own-door.law.test.ts holds that.
 */
export interface ClubPrivateDetails {
  club_id: string;
  lobby_message: string | null;
  settings: Record<string, any> | null;
  /** The revision these settings were read at. A save must name this one. */
  updated_at: string | null;
}

/** Every named club the signed-in player belongs to. The others are absent. */
export async function readClubsPrivateDetails(
  clubIds: string[],
  signal?: AbortSignal
): Promise<Map<string, ClubPrivateDetails>> {
  if (clubIds.length === 0) return new Map();
  const request = supabase.rpc('fn_club_private_details', { p_club_ids: clubIds });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  return new Map(((data || []) as ClubPrivateDetails[]).map((row) => [row.club_id, row]));
}

/** One club's, or null for somebody who is not in it. */
export async function readClubPrivateDetails(
  clubId: string,
  signal?: AbortSignal
): Promise<ClubPrivateDetails | null> {
  return (await readClubsPrivateDetails([clubId], signal)).get(clubId) ?? null;
}
