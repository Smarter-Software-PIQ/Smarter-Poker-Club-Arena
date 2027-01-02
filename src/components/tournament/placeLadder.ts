/**
 * What each place pays on the prize pool as it stands. One reading for the
 * tournament bar and its pop-up, priced by the same ladder the lobby and the
 * engine use (payoutMath); nothing here estimates a future pool. Kept apart
 * from tournamentLadder.ts so the table's own chunk never carries the lobby's
 * types.
 */
import type { Tournament } from '../../types/database.types';
import { isSatelliteEvent } from '../../../server/src/tournament/isSatelliteEvent';
import { resolvePayoutStructure } from '../../lib/payoutStructure';
import { computePrizeLadder, prizePoolAvailableToPlaces } from '../../lib/payoutMath';

export interface LadderPlace {
  place: number;
  percentage: number;
  prize: number;
}

/** Every paid place priced on the pool as it stands. Empty for a satellite (it
 * pays seats) and while the event has published no payout structure. */
export function placeLadder(
  row: Tournament,
  unitCents: number,
  overridePool?: number
): LadderPlace[] {
  if (isSatelliteEvent(row)) return [];
  const places = resolvePayoutStructure(row);
  if (!places || places.length === 0) return [];
  const pool =
    typeof overridePool === 'number' && Number.isFinite(overridePool)
      ? overridePool
      : Number(row.prize_pool ?? 0);
  const terms = row as {
    bubble_protection?: boolean | null;
    current_players?: number | null;
    registered_players?: number | null;
    buy_in_amount?: number | null;
  };
  const available =
    Number.isFinite(pool) && pool > 0
      ? prizePoolAvailableToPlaces(
          pool,
          places,
          Number(terms.current_players ?? terms.registered_players ?? 0),
          terms.bubble_protection === true,
          Number(terms.buy_in_amount ?? 0)
        )
      : null;
  const prizes =
    available !== null && available > 0
      ? computePrizeLadder(available, places, unitCents)
      : new Map<number, number>();
  return places.map((p) => ({
    place: Number(p.place),
    percentage: Number(p.percentage),
    prize: prizes.get(Number(p.place)) ?? 0,
  }));
}
