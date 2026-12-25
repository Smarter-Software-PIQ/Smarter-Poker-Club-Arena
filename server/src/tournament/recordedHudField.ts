/**
 * PLAYERS LEFT IS THE RECORDED FIELD, NEVER A COUNT OF CHAIRS (2026-12-22).
 *
 * The table bar's Left, "N Off Money", "On The Bubble" and "In The Money" all
 * read one published number. From 2026-12-16 that number was made by adding up
 * every table's hand roster. A roster is adopted only at a table's own hand
 * boundary, so a player moved by a table break left the closing table at once
 * and joined the total only when the new table dealt its next hand. Nightly 35K
 * 18f7c294, 126 paid, 2026-12-22 04:16Z: 134 players were in and the bar went
 * "2 Off Money", "4 Off Money", "In The Money", "2 Off Money" while two tables
 * broke. The database count of `status = 'playing'`, which finishing places,
 * payouts and hand-for-hand read, was right the whole time.
 *
 * So the count has one source: that same database count, read by the serialized
 * elimination sweep. While entry is open the field also grows and no sweep
 * reports that, so nothing is published and the client uses its own read of the
 * recorded field. Rosters supply chips only (the average), and only when they
 * account for every recorded player.
 */
export interface HudRosterSeat {
  userId: string;
  stack: number;
}

export interface RecordedHudField {
  playersRemaining: number;
  /** Absent until one complete chip total has been seen. */
  averageStack?: number;
}

export class RecordedHudFieldTracker {
  private playing: number | null = null;
  private totalChips: number | null = null;

  /**
   * One successful `status = 'playing'` count. `entryClosedAtRead` is the state
   * BEFORE the query was sent: a count that began while entry was open cannot
   * speak for the closed field. True when the published count changed.
   */
  noteRecordedPlaying(count: number | null | undefined, entryClosedAtRead: boolean): boolean {
    if (!entryClosedAtRead) return false;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return false;
    if (this.playing === count) return false;
    this.playing = count;
    return true;
  }

  /** A new lifecycle must read the field before it may publish one. */
  reset(): void {
    this.playing = null;
    this.totalChips = null;
  }

  /** Chips on every table. A roster set that misses a recorded player is ignored. */
  noteRosters(rosters: ReadonlyArray<ReadonlyArray<HudRosterSeat>>): boolean {
    if (this.playing === null) return false;
    const stackByUser = new Map<string, number>();
    for (const roster of rosters) {
      for (const seat of roster) {
        if (!seat.userId || !Number.isFinite(seat.stack)) continue;
        // A mover may be on both tables for a moment: one player, one stack.
        stackByUser.set(seat.userId, Math.max(stackByUser.get(seat.userId) ?? 0, seat.stack));
      }
    }
    if (stackByUser.size < this.playing) return false;
    let total = 0;
    for (const stack of stackByUser.values()) total += stack;
    if (!(total > 0)) return false;
    this.totalChips = total;
    return true;
  }

  current(entryClosed: boolean): RecordedHudField | null {
    if (!entryClosed || this.playing === null) return null;
    return {
      playersRemaining: this.playing,
      ...(this.totalChips !== null
        ? { averageStack: Math.trunc(this.totalChips / this.playing) }
        : {}),
    };
  }
}
