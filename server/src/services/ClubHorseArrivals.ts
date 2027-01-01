/**
 * HORSES IN A CLUB OUTSIDE EVERY UNION (owner order, 2027-01-01).
 *
 * An owner may turn on Horses in Club Settings. The database owns all of it: who may, how many, the limit on the club's
 * own bank, the pace, the chair, and the way home (public.fn_club_horses_arrive, 20270101202711). It lends one Horse
 * and seats it through the same buy-in door in one transaction, or does neither.
 *
 * This is the floor's part, once a cycle and after every other chair has been filled: it names the Horses that are on
 * duty with no chair and no booking, so a Horse another game wants is never offered. A floor that is held names nobody,
 * and the call is still made, because the same door gives chairs back to people and sends Horses home.
 */
import { supabase } from './supabase/client.js';
import { reportError } from './errorReporter.js';

export type ClubHorseArrival = { table_id: string; cluster_id: string | null; horse_id: string };

/** Whether the fleet fills chairs in this club by itself: one in a union, a union's own club, or the Diamond Arena. */
export function fleetSeatsIn(
  clubId: string | null | undefined,
  unionClubs: ReadonlyMap<string, readonly string[]>,
  diamondArenaId: string | null | undefined
): boolean {
  if (!clubId) return false;
  if (clubId === diamondArenaId || unionClubs.has(clubId)) return true;
  return [...unionClubs.values()].some((clubs) => clubs.includes(clubId));
}

/** The Horses nobody else needs now, in the fleet's own order. */
export function freeForAClub(
  horseIds: readonly string[],
  held: boolean,
  seated: ReadonlySet<string>,
  booked: ReadonlyMap<string, number>,
  onDuty: (horseId: string) => boolean
): string[] {
  if (held) return [];
  return horseIds.filter((id) => !seated.has(id) && !(booked.get(id) ?? 0) && onDuty(id));
}

export async function clubHorseArrivals(free: readonly string[]): Promise<ClubHorseArrival[]> {
  try {
    const { data, error } = await supabase.rpc('fn_club_horses_arrive', { p_candidates: free });
    if (error) {
      reportError(new Error(error.message), 'HorseFleet.club_horses_arrive');
      return [];
    }
    const answer = data as { seated?: ClubHorseArrival[]; refused?: unknown[] } | null;
    if (answer?.refused?.length)
      console.log(
        `[HorseFleet] club Horses refused: ${JSON.stringify(answer.refused).slice(0, 600)}`
      );
    return Array.isArray(answer?.seated) ? answer.seated : [];
  } catch (err) {
    reportError(err, 'HorseFleet.club_horses_arrive');
    return [];
  }
}
