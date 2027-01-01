/**
 * AN EVENT THAT HAS DEALT A HAND HAS DEALT ONE FOR GOOD (Nightly 35K follow-up,
 * December 30 2026).
 *
 * Import-free. The never-dealt sweep in GameServer.discoverTournaments looks,
 * on every discovery pass, at up to fifteen RUNNING events older than fifteen
 * minutes and proves for each that it has dealt nothing: one read of every
 * table of the event and one exact count of hand_history across all of them.
 * Its comment says "in steady state it is empty", and the recovery it guards
 * is; the candidate list is not. Every healthy RUNNING event older than
 * fifteen minutes is on it, on every pass, for the rest of its life.
 *
 * Measured from the gateway log, engine calls only, 2026-12-31 02:10-02:20Z
 * (20:10-20:20 Chicago, the Nightly 35K at 83 tables, 1,785 hands dealt):
 * the exact hand_history count ran 67 times in ten minutes for that one event,
 * which by then had dealt hundreds of hands, and 195 times across the fleet in
 * the ten minutes before, beside 184 reads of the events' table lists.
 *
 * "Has dealt a hand" can only ever become true. So the first time the count
 * answers above zero the event is remembered here, and the sweep passes it
 * without asking again. Only a proven positive count is remembered: an
 * unreadable count is not, so an event is never skipped on a guess.
 */
export class EventsKnownToHaveDealt {
  private readonly ids = new Set<string>();

  constructor(private readonly capacity = 4096) {}

  has(eventId: string): boolean {
    return this.ids.has(eventId);
  }

  /** Remember an event only on a readable count above zero. */
  record(eventId: string, dealtCount: unknown, error: unknown): boolean {
    if (error) return false;
    if (typeof dealtCount !== 'number' || !Number.isSafeInteger(dealtCount) || dealtCount <= 0)
      return false;
    // Forgetting costs one read; an unbounded set costs memory for ever.
    if (this.ids.size >= this.capacity) this.ids.clear();
    this.ids.add(eventId);
    return true;
  }

  get size(): number {
    return this.ids.size;
  }
}
