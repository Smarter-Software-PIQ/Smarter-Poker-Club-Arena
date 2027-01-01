/**
 * EVERY WAITING KNOCKOUT COUNTS FROM ITS OWN START (freeze rehearsal, 2027-01-01).
 *
 * The bust stage had one clock for the whole field, and a pass that ended without
 * recording anybody started it again. With one busted player's row locked by
 * another transaction the database cancelled each attempt after eight seconds, the
 * pass ended as "progress", and for seven minutes the knockout read a few seconds
 * old: the watchdog never handed the event on, its announced pause could not start,
 * TournamentBustsNotRecorded could not fire, and the restart budget was given back.
 *
 * So each player has an entry from the first pass that saw them busted until they
 * are recorded, buy back in or leave the roster. Three things can happen to it:
 *
 *   still deciding   an open rebuy window is not a wait: it counts from now
 *   refused          the knockout door answered no. A restart asks the same door
 *                    the same question, so the watchdog does not count it
 *                    (one-refused-bust-does-not-freeze-an-event); the alert does
 *   no answer        an error or a timeout: nothing is known, nothing was recorded.
 *                    The watchdog counts from the first such attempt
 *
 * Progress for one player never touches another's entry.
 */
interface Wait {
  sinceMs: number;
  unansweredSinceMs: number;
}

export class KnockoutWaits {
  private readonly waits = new Map<string, Wait>();

  /** The busted players of one complete roster read: new ones start, those gone from it are over. */
  observe(userIds: Iterable<string>, now: number): void {
    const present = new Set(userIds);
    for (const id of this.waits.keys()) if (!present.has(id)) this.waits.delete(id);
    for (const id of present)
      if (!this.waits.has(id)) this.waits.set(id, { sinceMs: now, unansweredSinceMs: 0 });
  }

  /** Recorded, or bought back in. */
  resolved(userId: string): void {
    this.waits.delete(userId);
  }
  stillDeciding(userId: string, now: number): void {
    if (this.waits.has(userId)) this.waits.set(userId, { sinceMs: now, unansweredSinceMs: 0 });
  }
  refused(userId: string): void {
    const wait = this.waits.get(userId);
    if (wait) wait.unansweredSinceMs = 0;
  }
  gotNoAnswer(userId: string, now: number): void {
    const wait = this.waits.get(userId);
    if (wait && wait.unansweredSinceMs === 0) wait.unansweredSinceMs = now;
  }
  clear(): void {
    this.waits.clear();
  }

  has(userId: string): boolean {
    return this.waits.has(userId);
  }
  ids(): string[] {
    return [...this.waits.keys()];
  }
  /** How long the oldest knockout has waited, whatever the door said: the number the alert reads. */
  oldestMs(now: number): number {
    return this.longest(now, (wait) => wait.sinceMs);
  }
  /** How long the door has given no answer about some one player: the number the watchdog reads. */
  unansweredMs(now: number): number {
    return this.longest(now, (wait) => wait.unansweredSinceMs);
  }
  private longest(now: number, since: (wait: Wait) => number): number {
    let longest = 0;
    for (const wait of this.waits.values())
      if (since(wait) > 0) longest = Math.max(longest, now - since(wait));
    return longest;
  }
}
