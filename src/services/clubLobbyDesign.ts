import { masterBus } from '../core/MasterBus';
import { getAuthUser, supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { readClubPrivateDetails } from './clubPrivateDetails';
import {
  normalizeLobbyDesign,
  parseClubLobbyDesign,
  type ClubLobbyDesign,
} from '../lib/clubLobbyDesign';

export {
  parseClubLobbyDesign,
  type ClubLobbyDesign,
  type LobbyDesignChoice,
} from '../lib/clubLobbyDesign';

async function readClub(clubId: string) {
  const [{ data, error }, details] = await runWithRequestDeadline((signal) =>
    Promise.all([
      supabase
        .from('clubs')
        .select('id, owner_id')
        .eq('id', clubId)
        .abortSignal(signal)
        .maybeSingle(),
      readClubPrivateDetails(clubId, signal),
    ])
  );
  if (error) throw error;
  if (!data || data.id !== clubId || !details) throw new Error('Club Not Found');
  // The revision travels with the settings it belongs to, never from a second read.
  return { ...data, settings: details.settings, updated_at: details.updated_at };
}

export async function readClubLobbyDesign(clubId: string): Promise<ClubLobbyDesign> {
  return parseClubLobbyDesign((await readClub(clubId)).settings);
}

// Like BombFinishService, write under owner-only clubs RLS using the revision
// advanced by clubs_updated_at. Never replace settings from the editor snapshot.
export async function saveClubLobbyDesign(
  clubId: string,
  ownerId: string,
  expected: ClubLobbyDesign,
  next: ClubLobbyDesign
): Promise<ClubLobbyDesign> {
  const design = normalizeLobbyDesign(next, true);
  const baseline = normalizeLobbyDesign(expected, true);
  const { data: auth } = await getAuthUser();
  if (!ownerId || auth.user?.id !== ownerId) throw new Error('Club Owner Required');
  const current = await readClub(clubId);
  if (current.owner_id !== ownerId) throw new Error('Club Owner Required');
  if (
    !current.updated_at ||
    (current.settings != null &&
      (typeof current.settings !== 'object' || Array.isArray(current.settings)))
  ) {
    throw new Error('Reload Club Settings Before Saving');
  }

  const existing = JSON.stringify(parseClubLobbyDesign(current.settings));
  const intended = JSON.stringify(design);
  if (existing !== intended) {
    if (existing !== JSON.stringify(baseline))
      throw new Error('Lobby Changed. Reload Before Saving.');
    const settings = { ...current.settings };
    if (intended === JSON.stringify(parseClubLobbyDesign(null))) delete settings.lobby_design;
    else settings.lobby_design = design;

    // A timeout or dropped response might follow a committed write. Read the club
    // back once for the outcome, without issuing another mutation.
    await runWithRequestDeadline((signal) =>
      supabase
        .from('clubs')
        .update({ settings })
        .eq('id', clubId)
        .eq('owner_id', ownerId)
        .eq('updated_at', current.updated_at)
        .select('id')
        .abortSignal(signal)
        .maybeSingle()
    ).catch(() => null);
    const saved = await readClub(clubId);
    if (
      saved.id !== clubId ||
      saved.owner_id !== ownerId ||
      JSON.stringify(parseClubLobbyDesign(saved.settings)) !== intended
    ) {
      throw new Error('Lobby Changed Or Access Was Removed. Reload Before Saving.');
    }
  }
  masterBus.emit('CLUB_SETTINGS_UPDATED', { clubId });
  return design;
}
