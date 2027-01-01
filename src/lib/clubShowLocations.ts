/**
 * THE CLUB'S "SHOW WHERE MEMBERS ARE" SWITCH (2026-12-31)
 *
 * Read with `fn_ca_club_show_locations(p_club_id)` (a boolean) and saved with
 * `fn_ca_set_club_show_locations(p_club_id, p_on)`, which only the club's
 * owner of record may call and which answers `{ok, show_locations}` or
 * `{ok: false, reason}`. Three outcomes on a read, never two: on, off, or
 * could not tell (null). A refused or failed save is never reported as saved.
 */
import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';

export const SHOW_LOCATIONS_LABEL = 'Show Where Members Are';

export const SHOW_LOCATIONS_REFUSAL: Record<string, string> = {
  not_owner: 'Only The Club Owner Can Change This Setting',
  not_signed_in: 'Sign In Again To Change This Setting',
};
export const SHOW_LOCATIONS_SAVE_FAILED = 'Could Not Save The Member Location Setting';

/** True or false as the database holds it; null when it could not be read. */
export async function readClubShowLocations(clubId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_club_show_locations', {
      p_club_id: clubId,
    });
    if (error) throw error;
    return typeof data === 'boolean' ? data : null;
  } catch (error) {
    reportError(error, 'clubShowLocations.read');
    return null;
  }
}

export type ShowLocationsSave =
  | { ok: true; showLocations: boolean }
  | { ok: false; message: string };

export async function saveClubShowLocations(
  clubId: string,
  on: boolean
): Promise<ShowLocationsSave> {
  try {
    const { data, error } = await supabase.rpc('fn_ca_set_club_show_locations', {
      p_club_id: clubId,
      p_on: on,
    });
    if (error) throw error;
    const answer = (data ?? {}) as { ok?: unknown; show_locations?: unknown; reason?: unknown };
    if (answer.ok === true && typeof answer.show_locations === 'boolean')
      return { ok: true, showLocations: answer.show_locations };
    const reason = typeof answer.reason === 'string' ? answer.reason : '';
    return { ok: false, message: SHOW_LOCATIONS_REFUSAL[reason] ?? SHOW_LOCATIONS_SAVE_FAILED };
  } catch (error) {
    reportError(error, 'clubShowLocations.save');
    return { ok: false, message: SHOW_LOCATIONS_SAVE_FAILED };
  }
}
