/**
 * A SIT OUT OR I'M BACK FOR A CHAIR THE ENGINE HAS NOT ADOPTED YET (2026-12-10).
 *
 * The engine reads its roster (`loadSeatedPlayers`) between hands. A player
 * who reaches a table in the middle of a hand, by a tournament balance move,
 * a Lightning or cash seat move or a fresh buy-in, holds a committed seat row
 * the engine will adopt at the next boundary, and until then is absent from
 * `seatedPlayers`. The client already shows that player in the chair (the
 * database and the seat-arrival paint say so), and a Sit Out or I'm Back
 * pressed in that window used to be refused with "Original Seat Required":
 * 211 refusals for 31 players between 2026-11-30 and 2026-12-10, 112 of them
 * in tournaments, a median 15 seconds after a balance move.
 *
 * The request is legitimate and is now kept. It is bound to the occupancy the
 * database committed, and applied through the one sit-out door the moment
 * the roster holds that same occupancy. A different stay (left and sat again)
 * or an intent older than TTL_MS is dropped, never applied to the wrong chair.
 */
export interface ArrivalSitOutIntent {
  occupancyId: string;
  sittingOut: boolean;
  requestedByClient: boolean;
  at: number;
}

export interface DueArrivalSitOutIntent extends ArrivalSitOutIntent {
  userId: string;
}

export type UnadoptedSeatAnswer = 'queue' | 'not_seated' | 'hand_required';

/**
 * How a sit-out request is answered for a chair missing from the engine roster.
 *
 *  - no committed seat row: the player is not seated here (busted, moved on,
 *    left). Nothing to change; the client is told so and refreshes.
 *  - a cash Sit Out: the chair has not been dealt a hand at this table, and
 *    Dan's rule (2026-08-28) is that a player plays one hand before sitting
 *    out. That is the answer the engine gives a second later anyway.
 *  - otherwise (a tournament Sit Out, any I'm Back): kept for the adoption.
 */
export function unadoptedSeatAnswer(
  committedOccupancyId: string | null,
  sittingOut: boolean,
  tournament: boolean
): UnadoptedSeatAnswer {
  if (!committedOccupancyId) return 'not_seated';
  if (sittingOut && !tournament) return 'hand_required';
  return 'queue';
}

export class ArrivalSitOutIntents {
  static readonly TTL_MS = 10 * 60_000;
  private readonly byUser = new Map<string, ArrivalSitOutIntent>();

  /** The newest press wins: one intent per player. */
  record(
    userId: string,
    occupancyId: string,
    sittingOut: boolean,
    now = Date.now(),
    requestedByClient = false
  ): void {
    this.byUser.set(userId, { occupancyId, sittingOut, requestedByClient, at: now });
  }

  /**
   * Re-queue a failed intent only if no newer press replaced it and its
   * original TTL has not expired.
   */
  requeue(intent: DueArrivalSitOutIntent, now = Date.now()): boolean {
    if (this.byUser.has(intent.userId)) return false;
    if (now - intent.at > ArrivalSitOutIntents.TTL_MS) return false;
    this.byUser.set(intent.userId, {
      occupancyId: intent.occupancyId,
      sittingOut: intent.sittingOut,
      requestedByClient: intent.requestedByClient,
      at: intent.at,
    });
    return true;
  }

  get size(): number {
    return this.byUser.size;
  }

  /**
   * The intents whose exact occupancy the roster now holds. Each is returned
   * once. Expired intents and intents for another stay are dropped.
   */
  take(
    roster: ReadonlyArray<{ user_id: string; occupancy_id?: string | null }>,
    now = Date.now()
  ): DueArrivalSitOutIntent[] {
    const due: DueArrivalSitOutIntent[] = [];
    for (const [userId, intent] of [...this.byUser]) {
      if (now - intent.at > ArrivalSitOutIntents.TTL_MS) {
        this.byUser.delete(userId);
        continue;
      }
      const seat = roster.find((p) => p.user_id === userId);
      if (!seat || !seat.occupancy_id) continue;
      this.byUser.delete(userId);
      if (seat.occupancy_id === intent.occupancyId)
        due.push({
          userId,
          occupancyId: intent.occupancyId,
          sittingOut: intent.sittingOut,
          requestedByClient: intent.requestedByClient,
          at: intent.at,
        });
    }
    return due;
  }
}
