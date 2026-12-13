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
  /** Monotonic per-occupancy sit-out generation captured when this intent was recorded. */
  generation?: number;
  /** Number of transient retry re-queues already consumed by this intent. */
  attempts?: number;
  /** Earliest epoch ms when a re-queued intent may be taken again (exponential backoff). */
  retryAfter?: number;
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
  /** Bound transient retry passes so one failing persist cannot stall every hand for 10 min. */
  static readonly MAX_REQUEUE_ATTEMPTS = 5;
  /** Exponential backoff base (2s, 4s, 8s, 16s, 32s) between transient arrival sit-out retries. */
  static readonly REQUEUE_BACKOFF_BASE_MS = 2_000;
  private static readonly MAX_TRACKED_GENERATIONS = 2_000;

  private readonly byUser = new Map<string, ArrivalSitOutIntent>();
  private readonly occupancyGenerations = new Map<string, number>();

  private static generationKey(userId: string, occupancyId: string): string {
    return `${userId}:${occupancyId}`;
  }

  /** Current monotonic sit-out generation for a specific player stay. */
  generationOf(userId: string, occupancyId: string): number {
    return (
      this.occupancyGenerations.get(ArrivalSitOutIntents.generationKey(userId, occupancyId)) ?? 0
    );
  }

  /**
   * Advance the monotonic sit-out generation for this occupancy so any in-flight
   * arrival intent captured before a newer explicit sit-out press cannot re-queue.
   */
  advanceGeneration(userId: string, occupancyId: string): number {
    const key = ArrivalSitOutIntents.generationKey(userId, occupancyId);
    const next = (this.occupancyGenerations.get(key) ?? 0) + 1;
    // Delete-before-set preserves LRU eviction order.
    if (this.occupancyGenerations.has(key)) {
      this.occupancyGenerations.delete(key);
    } else if (this.occupancyGenerations.size >= ArrivalSitOutIntents.MAX_TRACKED_GENERATIONS) {
      const oldest = this.occupancyGenerations.keys().next();
      if (!oldest.done) this.occupancyGenerations.delete(oldest.value);
    }
    this.occupancyGenerations.set(key, next);
    return next;
  }

  /**
   * Clear any queued arrival intent for `userId` once an adopted `sitOutAndWait`
   * runs. When `occupancyId` is supplied, also advances that occupancy's
   * monotonic generation so an in-flight failing arrival apply never re-queues
   * and reverses the newer press.
   */
  clear(userId: string, occupancyId?: string): boolean {
    const removed = this.byUser.delete(userId);
    if (occupancyId) {
      this.advanceGeneration(userId, occupancyId);
    }
    return removed;
  }

  /** The newest press wins: one intent per player. */
  record(
    userId: string,
    occupancyId: string,
    sittingOut: boolean,
    now = Date.now(),
    requestedByClient = false
  ): void {
    const generation = this.generationOf(userId, occupancyId);
    this.byUser.set(userId, {
      occupancyId,
      sittingOut,
      requestedByClient,
      at: now,
      generation,
    });
  }

  /**
   * Re-queue a failed intent only if no newer press replaced it, no newer
   * adopted sitOutAndWait ran for this occupancy, retry budget remains, and
   * its original TTL has not expired. Applies exponential backoff so a
   * transiently failing persist does not stall every subsequent loop pass.
   */
  requeue(intent: DueArrivalSitOutIntent, now = Date.now()): boolean {
    if (this.byUser.has(intent.userId)) return false;
    if (now - intent.at > ArrivalSitOutIntents.TTL_MS) return false;
    const intentGeneration = intent.generation ?? 0;
    if (this.generationOf(intent.userId, intent.occupancyId) !== intentGeneration) {
      return false;
    }
    const nextAttempts = (intent.attempts ?? 0) + 1;
    if (nextAttempts > ArrivalSitOutIntents.MAX_REQUEUE_ATTEMPTS) return false;
    const backoffMs = ArrivalSitOutIntents.REQUEUE_BACKOFF_BASE_MS * 2 ** (nextAttempts - 1);
    const retryAfter = now + backoffMs;
    if (retryAfter - intent.at > ArrivalSitOutIntents.TTL_MS) return false;
    this.byUser.set(intent.userId, {
      occupancyId: intent.occupancyId,
      sittingOut: intent.sittingOut,
      requestedByClient: intent.requestedByClient,
      at: intent.at,
      generation: intentGeneration,
      attempts: nextAttempts,
      retryAfter,
    });
    return true;
  }

  get size(): number {
    return this.byUser.size;
  }

  /**
   * The intents whose exact occupancy the roster now holds and whose retry
   * backoff (if any) has elapsed. Each is returned once. Expired intents,
   * superseded generations, and intents for another stay are dropped.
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
      if (
        intent.generation !== undefined &&
        this.generationOf(userId, intent.occupancyId) !== intent.generation
      ) {
        this.byUser.delete(userId);
        continue;
      }
      const seat = roster.find((p) => p.user_id === userId);
      if (!seat || !seat.occupancy_id) continue;
      if (seat.occupancy_id !== intent.occupancyId) {
        this.byUser.delete(userId);
        continue;
      }
      if (intent.retryAfter !== undefined && now < intent.retryAfter) {
        continue;
      }
      this.byUser.delete(userId);
      const taken: DueArrivalSitOutIntent = {
        userId,
        occupancyId: intent.occupancyId,
        sittingOut: intent.sittingOut,
        requestedByClient: intent.requestedByClient,
        at: intent.at,
      };
      if (intent.generation !== undefined) taken.generation = intent.generation;
      if (intent.attempts !== undefined) taken.attempts = intent.attempts;
      if (intent.retryAfter !== undefined) taken.retryAfter = intent.retryAfter;
      due.push(taken);
    }
    return due;
  }
}
