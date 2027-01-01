import { supabase } from '../lib/supabase';
import { readClubPrivateDetails } from './clubPrivateDetails';
import {
  bombFinish,
  DEFAULT_FINISH,
  objectSettings,
  ownsFinishes,
  standalone,
  type BombFinish,
} from '../lib/bombFinish';

const fields = 'id, owner_id, is_platform, is_union, union_id';
async function readClub(id: string) {
  const [{ data, error }, details] = await Promise.all([
    supabase.from('clubs').select(fields).eq('id', id).maybeSingle(),
    readClubPrivateDetails(id),
  ]);
  if (error) throw error;
  // The revision travels with the settings it belongs to, never from a second read.
  return data && details
    ? { ...data, settings: details.settings, updated_at: details.updated_at }
    : null;
}

export async function readBombFinish(id: string, game: string) {
  const club = await readClub(id);
  return standalone(club) ? bombFinish(club.settings, game) : DEFAULT_FINISH;
}

// clubs UPDATE is owner-only under RLS. Its BEFORE UPDATE trigger advances updated_at.
// Compare that revision so a simultaneous save can never overwrite unrelated settings.
export async function saveBombFinish(
  id: string,
  owner: string,
  game: string,
  expected: BombFinish,
  next: BombFinish
) {
  const club = await readClub(id);
  if (!ownsFinishes(club, owner) || !game || !club.updated_at)
    throw new Error('Club Owner Required');
  const current = bombFinish(club.settings, game);
  if (current === next) return;
  if (current !== expected) throw new Error('Bomb Pot Design Changed');
  const settings = club.settings ?? {};
  if (!objectSettings(settings)) throw new Error('Invalid Club Settings');
  const old = settings.bomb_pot_finishes ?? {};
  if (!objectSettings(old)) throw new Error('Invalid Bomb Pot Designs');
  const choices = { ...old };
  if (next === DEFAULT_FINISH) delete choices[game];
  else choices[game] = next;
  const { error } = await supabase
    .from('clubs')
    .update({ settings: { ...settings, bomb_pot_finishes: choices } })
    .eq('id', id)
    .eq('owner_id', owner)
    .is('union_id', null)
    .eq('is_union', false)
    .eq('is_platform', false)
    .eq('updated_at', club.updated_at)
    .select('id')
    .maybeSingle();
  // A dropped response may have followed a successful commit. Never repeat a write blindly.
  const saved = await readClub(id);
  if (!ownsFinishes(saved, owner) || bombFinish(saved.settings, game) !== next)
    throw error ?? new Error('Reload The Game Before Saving');
}
