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

/**
 * ITS SIT & GOS AND TOURNAMENTS (owner order, 2027-01-02). The database owns these too: which event, the pace, the loan,
 * the entry and the way home (public.fn_club_horses_arrive_at_events, 20270102073255).
 *
 * The engine only asks, on a short beat of its own. A Horse comes in over two looks, and the floor's cycle is thirty
 * seconds at best and can overrun by minutes, so a person in a Spin would be left waiting. What a beat offers is what the
 * floor last found free; the database checks each one again. When the floor has not looked for a while nobody is offered,
 * and the call is still made, because the same door brings Horses home.
 */
export const CLUB_EVENT_BEAT_MS = 10_000;
const FREE_IS_KNOWN_MS = 5 * 60_000;
/** Until the door is installed it is asked for once in a while, and nothing is reported. */
const NOT_INSTALLED_MS = 10 * 60_000;

export class ClubHorseEvents {
  private free: readonly string[] = [];
  private freeAt = Number.NEGATIVE_INFINITY;
  private asking = false;
  private notBefore = 0;

  /** The floor found these free just now. */
  remember(horseIds: readonly string[], nowMs: number): void {
    this.free = horseIds;
    this.freeAt = nowMs;
  }

  async beat(nowMs: number): Promise<void> {
    if (this.asking || nowMs < this.notBefore) return;
    this.asking = true;
    try {
      const offered = nowMs - this.freeAt <= FREE_IS_KNOWN_MS ? this.free : [];
      const { data, error } = await supabase.rpc('fn_club_horses_arrive_at_events', {
        p_candidates: offered,
      });
      if (error?.code === 'PGRST202' || error?.code === '42883') {
        this.notBefore = nowMs + NOT_INSTALLED_MS;
        return;
      }
      if (error) {
        reportError(new Error(error.message), 'HorseFleet.club_horses_arrive_at_events');
        return;
      }
      const answer = data as { joined?: unknown[]; refused?: unknown[] } | null;
      if (answer?.joined?.length || answer?.refused?.length)
        console.log(
          `[HorseFleet] club Horses in events: ${JSON.stringify({ joined: answer.joined, refused: answer.refused }).slice(0, 600)}`
        );
    } catch (err) {
      reportError(err, 'HorseFleet.club_horses_arrive_at_events');
    } finally {
      this.asking = false;
    }
  }
}
