/**
 * A TOURNAMENT CHAIR IS SHOWN THE MOMENT IT IS TAKEN (Dan 2026-11-18).
 *
 * Dan, verbatim: "WHEN A PLAYER JOINS A TABLE IN BETWEEN THE BLINDS OR ANY
 * OTHER REASON, THEIR STACK SHOULD SHOW, IT SHOULD NEVER SAY ZERO."
 *
 * ROOT CAUSE. A table engine reads its roster only at the hand boundary. A
 * tournament seat is never committed by that engine: the manager moves a
 * player in through fn_ca_move_tournament_seat (balancing, a table break), or
 * the database seats one (late registration, re-entry) or refills one (a
 * rebuy) and leaves a manager wake. The manager told the destination engine
 * only to stop sleeping (`wakeWaitingForPlayers`), which does nothing at a
 * table with a hand in the air or parked on a break. Until that table's next
 * hand boundary the chair was drawn empty, or as the busted player who used
 * to hold it, or as its own occupant with the zero read before the rebuy.
 * The cash repair of 2026-11-17 (SeatArrivalDisplay) refuses tournament
 * tables because its signal comes from the buyer's browser.
 *
 * THE REPAIR. The manager is the party that knows, so the manager tells the
 * engine, and the engine reads the committed rows itself:
 *
 *   moved    a move this manager's RPC certified. The destination table shows
 *            its committed rows now.
 *   request  the database committed a seat or a stack somewhere in this field
 *            (a `late_registration`, `rebuy` or `reentry` wake). One light
 *            read of the field's live seats; only a table whose rows differ
 *            from what it shows reads its roster.
 *
 * DISPLAY ONLY. Nothing here writes a row, and nothing an engine shows from
 * it enters a hand, a pot, the button, a blind, an elimination, a bounty or
 * any money path. Each table still adopts its hand roster only at its hand
 * boundary, which supersedes everything shown from here.
 *
 * ONE READ PER COMMITTED CHANGE, NOT PER DELIVERY (2026-12-31).
 *
 * A manager wake stays pending until the manager finishes a full sweep for
 * it, and every drain of the wake feed delivers every pending wake again.
 * Each delivery asked for the whole-field read again. The database keeps one
 * pending row per event and reason and counts each further committed change
 * on it (fn_emit_tournament_manager_wake: generation + 1). Measured on the
 * Nightly 35K (83 tables), 20:10 to 20:20 Chicago on December 30: 49 wake
 * rows carrying 131 committed changes, each row pending a median 4.0 seconds
 * (12.2 at most), and 185 reads of the whole field's live seats, 1.4 per
 * committed change and one about every three seconds.
 *
 * A committed change has one identity: its wake's row id and generation. Once
 * a pass that began after the wake was first delivered has read the field
 * completely and every table says those rows are on it, a later delivery of
 * the same wake has nothing new to show and asks for nothing. Otherwise the
 * pass settles nothing and the next delivery reads again exactly as before.
 * A table that is not running yet has shown nothing (review, 2026-12-31). A request without an identity is answered as it always was.
 */

/** Most wake identities remembered as shown; the oldest is forgotten first. */
export const SHOWN_WAKES_REMEMBERED = 512;

export interface CommittedSeatRow {
  table_id: string;
  user_id: string;
  occupancy_id: string | null;
  seat_number: number;
  stack: number;
}

export interface SeatShowingEngine {
  tournamentSeatsNeedShowing(rows: ReadonlyArray<CommittedSeatRow>): boolean;
  /** Everything in these rows is on the table now; false while it cannot show anything. */
  tournamentSeatsAreShown(rows: ReadonlyArray<CommittedSeatRow>): boolean;
  showCommittedTournamentSeats(): Promise<void>;
}

export interface CommittedSeatShowDeps {
  /** The table engines this manager owns right now. */
  tables(): Array<[string, SeatShowingEngine]>;
  /** Live seats of those tables; null when the read was not complete. */
  readSeats(tableIds: string[]): Promise<CommittedSeatRow[] | null>;
  /** False once the manager has stopped or lost its field. */
  active(): boolean;
  report(error: unknown, context: string): void;
}

export class CommittedSeatShow {
  private inFlight: Promise<void> | null = null;
  private again = false;
  /** Wakes whose committed change a complete pass has already shown. */
  private shown = new Set<string>();
  private shownOrder: string[] = [];
  /** Wakes delivered and not yet shown by a complete pass. */
  private wanted = new Set<string>();
  /** The wanted wakes the pass now in flight began after. */
  private inPass = new Set<string>();
  private fieldReads = 0;
  private deliveriesAlreadyShown = 0;

  /** Whole-field reads made, and deliveries that needed none. */
  stats(): { fieldReads: number; deliveriesAlreadyShown: number } {
    return { fieldReads: this.fieldReads, deliveriesAlreadyShown: this.deliveriesAlreadyShown };
  }

  constructor(private readonly deps: CommittedSeatShowDeps) {}

  /** A certified move landed at this table. */
  moved(tableId: string): void {
    // Called inside the move path, after the move is certified: showing the
    // chair is never allowed to throw into it.
    try {
      if (!this.deps.active()) return;
      const engine = this.deps.tables().find(([id]) => id === tableId)?.[1];
      if (typeof engine?.showCommittedTournamentSeats !== 'function') return;
      engine
        .showCommittedTournamentSeats()
        .catch((error) => this.deps.report(error, 'Tournament.committed_seat_show_move_failed'));
    } catch (error) {
      this.deps.report(error, 'Tournament.committed_seat_show_move_failed');
    }
  }

  /**
   * The database committed a seat or a stack in this field. One pass in
   * flight; a request that arrives during it is answered by one more pass.
   *
   * `wakeKey` is the identity of the wake that carries the change. A wake a
   * complete pass has already shown asks for nothing, and one the pass in
   * flight began after is answered by that pass.
   */
  request(wakeKey?: string): Promise<void> {
    if (!this.deps.active()) return Promise.resolve();
    if (wakeKey !== undefined) {
      if (this.shown.has(wakeKey)) {
        this.deliveriesAlreadyShown++;
        return Promise.resolve();
      }
      this.wanted.add(wakeKey);
    }
    if (this.inFlight) {
      if (wakeKey !== undefined && this.inPass.has(wakeKey)) {
        this.deliveriesAlreadyShown++;
        return this.inFlight;
      }
      this.again = true;
      return this.inFlight;
    }
    const run = (async () => {
      do {
        this.again = false;
        const keys = new Set(this.wanted);
        this.inPass = keys;
        const settled = await this.pass(keys.size > 0);
        this.inPass = new Set();
        if (settled) for (const key of keys) this.rememberShown(key);
      } while (this.again && this.deps.active());
    })()
      .catch((error) => this.deps.report(error, 'Tournament.committed_seat_show_failed'))
      .finally(() => {
        if (this.inFlight === run) this.inFlight = null;
        this.again = false;
        this.inPass = new Set();
      });
    this.inFlight = run;
    return run;
  }

  private rememberShown(key: string): void {
    this.wanted = new Set([...this.wanted].filter((wanted) => wanted !== key));
    if (this.shown.has(key)) return;
    this.shownOrder.push(key);
    if (this.shownOrder.length > SHOWN_WAKES_REMEMBERED)
      this.shownOrder = this.shownOrder.slice(-SHOWN_WAKES_REMEMBERED);
    this.shown = new Set(this.shownOrder);
  }

  /**
   * True only when the field was read completely and no table is left
   * needing its committed rows shown: the change every wake delivered before
   * this pass began carries is on the felt.
   */
  private async pass(settles: boolean): Promise<boolean> {
    const tables = this.deps.tables();
    // No table to show anything at: nothing was read, so nothing is settled.
    if (tables.length === 0) return false;
    this.fieldReads++;
    const rows = await this.deps.readSeats(tables.map(([id]) => id));
    // An incomplete read is unknown, never "nobody sits there".
    if (rows === null || !this.deps.active()) return false;
    const byTable = new Map<string, CommittedSeatRow[]>();
    for (const row of rows) {
      const list = byTable.get(row.table_id);
      if (list) list.push(row);
      else byTable.set(row.table_id, [row]);
    }
    const owned = new Map(this.deps.tables());
    await Promise.all(
      tables.map(async ([tableId, engine]) => {
        if (owned.get(tableId) !== engine) return;
        if (typeof engine.tournamentSeatsNeedShowing !== 'function') return;
        if (!engine.tournamentSeatsNeedShowing(byTable.get(tableId) ?? [])) return;
        await engine.showCommittedTournamentSeats();
      })
    );
    // No wake is waiting on this pass: nothing to settle, nothing more asked.
    if (!settles || !this.deps.active()) return false;
    // Settled only when every table this event has NOW was read by this pass,
    // is still the same table, and says these rows are on it. A table that has
    // not started or loaded, one opened or replaced since the read, one whose
    // own read failed, or a stack that waits for its hand to end has shown
    // nothing: the next delivery of the same wake must read again. No reads here.
    const read = new Map(tables);
    return this.deps
      .tables()
      .every(
        ([tableId, engine]) =>
          read.get(tableId) === engine && engine.tournamentSeatsAreShown(byTable.get(tableId) ?? [])
      );
  }
}

/** The manager wake reasons that mean a seat row or its stack was committed. */
export function wakeCommitsASeat(reason: unknown): boolean {
  return (
    reason === 'late_registration' ||
    reason === 'rebuy' ||
    reason === 'reentry' ||
    reason === 'addon'
  );
}
