/**
 * A FROZEN TOURNAMENT IS A NUMBER THE PAGER CAN READ (owner order, 2026-12-30).
 *
 * On 2026-12-30, 20:45 to 21:25 Chicago, the Nightly 35K (8dc7e413, 83 tables,
 * 669 players) was handed to a successor generation by its own watchdog about
 * nine times in 40 minutes. Tables froze for up to ten minutes each and busted
 * players waited up to 25 minutes to be recorded out. Each hand-off wrote one
 * line to the engine log through reportError, which is console output and
 * reaches nobody. No metric counted a hand-off, and the bust wait clock lives
 * in the tournament manager, so every successor started it again from zero.
 * Nothing paged for the loop; a player told the owner after 15 minutes.
 *
 * This keeps two facts per tournament, outside any manager, so they survive
 * the hand-off that used to erase them:
 *
 *   1. how many times the stall watchdogs handed the event on in the last ten
 *      minutes (poker_tournament_watchdog_handoffs_10m);
 *   2. how long busted players have been waiting to be recorded out, counted
 *      across generations and standing still during a break
 *      (poker_tournament_unrecorded_bust_seconds). It is published only while
 *      a manager is reporting on the event and ends when the event finishes
 *      (UNWITNESSED_SILENCE_MS, forget): a finished event is never "frozen".
 *
 * A series carries a tournament_id label only while that tournament is in
 * trouble, and at most TROUBLE_SERIES_CAP of them, so the alert can name the
 * event and a healthy fleet adds nothing per tournament to /metrics. The rules
 * are TournamentRestartLoop and TournamentBustsNotRecorded in
 * infra/monitoring/tournament-rules.yml.
 */

/** A hand-off older than this is not part of a loop. */
export const HANDOFF_WINDOW_MS = 10 * 60_000;
/** Most tournaments that get their own labelled series at one time. */
export const TROUBLE_SERIES_CAP = 20;
/** A bust wait shorter than this is ordinary and is not published per event. */
export const UNRECORDED_BUST_PUBLISH_MS = 60_000;
/** A sweep in flight this long cannot vouch that no bust is waiting. */
export const SWEEP_CANNOT_VOUCH_MS = 60_000;
/** A successor must report a clean bust stage this long before the wait ends. */
export const SUCCESSOR_CLEAN_CONFIRM_MS = 30_000;
/** A tournament no manager has reported for this long is forgotten. */
export const UNOBSERVED_FORGET_MS = 15 * 60_000;
/**
 * A wait no manager has reported on for this long is not published.
 *
 * 2026-12-31, 01:49 to 02:05 Chicago: three heads-up Sit & Gos (PLO4 Heads-Up 2
 * f632cb4e and two NLH Heads-Up 1 Turbo, 4d2e30b9 and 5d96876c) each finished
 * and paid in full within two seconds of their last bust. One watchdog pass
 * read each manager inside those two seconds, so a wait was opened; the
 * manager then left with its finished event, nothing reported on that
 * tournament again, and the wait kept counting with nobody behind it.
 * TournamentBustsNotRecorded paged the owner "frozen" for all three, five
 * minutes after each had ended.
 *
 * A bust can only be waiting in an event some manager is running. The engine
 * watchdog reads every live manager on each discovery pass (about five
 * seconds), so a minute of silence means no manager holds the event: it ended,
 * or it is between generations. The entry is kept so a successor that finds
 * the busts still waiting continues the first clock, silence included; it is
 * only withheld from /metrics until a manager is reporting again.
 */
export const UNWITNESSED_SILENCE_MS = 60_000;

export type WatchdogHandoffReason = 'stuck_table' | 'manager_rebuilt' | 'stalled_bust_stage';
const HANDOFF_REASONS: readonly WatchdogHandoffReason[] = [
  'stuck_table',
  'manager_rebuilt',
  'stalled_bust_stage',
];

export interface BustStageObservation {
  /** How long the manager's oldest known bust has waited; 0 when none. */
  msBustWaiting: number;
  /** How long the manager's elimination sweep has been in flight; 0 when idle. */
  msSweepInFlight: number;
}

interface BustWait {
  /** When the oldest unrecorded bust started waiting, moved forward by pauses. */
  since: number;
  /** The manager that last reported a bust waiting. */
  reporter: object;
  /** That manager's own wait start when it last reported. */
  reporterSince: number;
  /** When another manager first reported a clean bust stage; 0 when it has not. */
  cleanSince: number;
  lastObservedAt: number;
}

const label = (value: string): string => value.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64);

export class TournamentFreezeSignals {
  private readonly handoffs = new Map<string, number[]>();
  private readonly handoffTotals = new Map<WatchdogHandoffReason, number>();
  private readonly bustWaits = new Map<string, BustWait>();

  /** A stall watchdog handed this tournament to a successor or rebuilt its manager. */
  noteWatchdogHandoff(tournamentId: string, reason: WatchdogHandoffReason, now: number): void {
    this.handoffTotals.set(reason, (this.handoffTotals.get(reason) ?? 0) + 1);
    const recent = (this.handoffs.get(tournamentId) ?? []).filter(
      (at) => now - at < HANDOFF_WINDOW_MS
    );
    recent.push(now);
    this.handoffs.set(tournamentId, recent);
  }

  /** Hand-offs of one tournament inside the window. */
  handoffsInWindow(tournamentId: string, now: number): number {
    return (this.handoffs.get(tournamentId) ?? []).filter((at) => now - at < HANDOFF_WINDOW_MS)
      .length;
  }

  /**
   * One manager's view of its bust stage, read on every watchdog pass.
   *
   * `paused` is a break or the maintenance freeze: nothing is dealt and
   * nothing is expected to be recorded, so the wait stands still.
   */
  observeBustStage(
    tournamentId: string,
    manager: object,
    observed: BustStageObservation | null,
    paused: boolean,
    now: number
  ): void {
    const msBustWaiting = Math.max(0, observed?.msBustWaiting ?? 0);
    const msSweepInFlight = Math.max(0, observed?.msSweepInFlight ?? 0);
    const wait = this.bustWaits.get(tournamentId);
    if (wait) {
      if (paused) wait.since = Math.min(now, wait.since + (now - wait.lastObservedAt));
      wait.lastObservedAt = now;
    }
    if (msBustWaiting > 0) {
      const reporterSince = now - msBustWaiting;
      if (!wait) {
        this.bustWaits.set(tournamentId, {
          since: reporterSince,
          reporter: manager,
          reporterSince,
          cleanSince: 0,
          lastObservedAt: now,
        });
        return;
      }
      if (wait.reporter === manager) {
        // The same manager's clock moves forward only when it recorded a bust,
        // and never rewinds backward over pause shifts accumulated during a break.
        if (reporterSince > wait.reporterSince + 1_000) {
          wait.since = Math.max(wait.since, reporterSince);
        }
      } else {
        // A successor found busts waiting: the wait it inherited goes on.
        wait.reporter = manager;
        wait.since = Math.min(wait.since, reporterSince);
      }
      wait.reporterSince = reporterSince;
      wait.cleanSince = 0;
      return;
    }
    if (!wait) return;
    // A sweep that has run this long may be the one that cannot record them.
    if (msSweepInFlight >= SWEEP_CANNOT_VOUCH_MS) {
      wait.cleanSince = 0;
      return;
    }
    if (wait.reporter === manager) {
      // The manager that reported the busts now has none: they were recorded.
      this.bustWaits.delete(tournamentId);
      return;
    }
    if (wait.cleanSince === 0) wait.cleanSince = now;
    if (now - wait.cleanSince >= SUCCESSOR_CLEAN_CONFIRM_MS) this.bustWaits.delete(tournamentId);
  }

  /** How long this tournament's oldest unrecorded bust has waited; 0 when none. */
  unrecordedBustMs(tournamentId: string, now: number): number {
    const wait = this.bustWaits.get(tournamentId);
    return wait ? Math.max(0, now - wait.since) : 0;
  }

  /**
   * How long the oldest unrecorded bust has waited, as a live manager sees it;
   * 0 when none is waiting or no manager has reported inside
   * UNWITNESSED_SILENCE_MS. This is the number /metrics publishes.
   */
  witnessedUnrecordedBustMs(tournamentId: string, now: number): number {
    const wait = this.bustWaits.get(tournamentId);
    if (!wait || now - wait.lastObservedAt >= UNWITNESSED_SILENCE_MS) return 0;
    return Math.max(0, now - wait.since);
  }

  /**
   * The tournament finished or was cancelled: it has no bust left to record
   * and no generation to hand on to. GameServer calls this from the watchdog
   * pass for every manager whose finish is committed.
   */
  forget(tournamentId: string): void {
    this.handoffs.delete(tournamentId);
    this.bustWaits.delete(tournamentId);
  }

  /**
   * Reconcile against a complete fresh read of the RUNNING board: any tracked
   * tournament that is no longer RUNNING in the database and has no live
   * manager in memory (e.g. completed, cancelled, or operator-aborted) is
   * forgotten immediately so neither handoff loops nor bust waits linger.
   */
  settleRunningBoard(
    running: ReadonlyArray<{ id: string | number }>,
    hasLiveManager: (tournamentId: string) => boolean
  ): void {
    const runningIds = new Set(running.map((row) => String(row.id)));
    for (const id of [...this.handoffs.keys()]) {
      if (!runningIds.has(id) && !hasLiveManager(id)) this.handoffs.delete(id);
    }
    for (const id of [...this.bustWaits.keys()]) {
      if (!runningIds.has(id) && !hasLiveManager(id)) this.bustWaits.delete(id);
    }
  }

  private prune(now: number): void {
    for (const [id, times] of this.handoffs) {
      const recent = times.filter((at) => now - at < HANDOFF_WINDOW_MS);
      if (recent.length === 0) this.handoffs.delete(id);
      else if (recent.length !== times.length) this.handoffs.set(id, recent);
    }
    for (const [id, wait] of this.bustWaits) {
      if (now - wait.lastObservedAt >= UNOBSERVED_FORGET_MS) this.bustWaits.delete(id);
    }
  }

  prometheusLines(now: number = Date.now()): string[] {
    this.prune(now);
    const loops = [...this.handoffs]
      .map(([id, times]) => [id, times.length] as const)
      .sort((a, b) => b[1] - a[1]);
    // Only a wait a live manager is reporting on is published (see
    // UNWITNESSED_SILENCE_MS): a finished event has no manager and no series.
    const waits = [...this.bustWaits.keys()]
      .map((id) => [id, this.witnessedUnrecordedBustMs(id, now)] as const)
      .filter(([, ms]) => ms > 0)
      .sort((a, b) => b[1] - a[1]);
    const lines = [
      '# HELP poker_tournament_watchdog_handoffs_total Times a stall watchdog handed a tournament to a successor generation or rebuilt its manager, by reason, since this engine process started',
      '# TYPE poker_tournament_watchdog_handoffs_total counter',
      ...HANDOFF_REASONS.map(
        (reason) =>
          `poker_tournament_watchdog_handoffs_total{reason="${reason}"} ${this.handoffTotals.get(reason) ?? 0}`
      ),
      '# HELP poker_tournament_restart_loop_tournaments Tournaments a stall watchdog handed on two or more times in the last 10 minutes',
      '# TYPE poker_tournament_restart_loop_tournaments gauge',
      `poker_tournament_restart_loop_tournaments ${loops.filter(([, n]) => n >= 2).length}`,
      '# HELP poker_tournament_watchdog_handoffs_10m Watchdog hand-offs of one tournament in the last 10 minutes; a series exists only while the count is above zero',
      '# TYPE poker_tournament_watchdog_handoffs_10m gauge',
      ...loops
        .slice(0, TROUBLE_SERIES_CAP)
        .map(
          ([id, n]) => `poker_tournament_watchdog_handoffs_10m{tournament_id="${label(id)}"} ${n}`
        ),
      '# HELP poker_tournament_unrecorded_bust_oldest_seconds Longest time any tournament has had a busted player waiting to be recorded out, counted across manager generations and standing still during a break',
      '# TYPE poker_tournament_unrecorded_bust_oldest_seconds gauge',
      `poker_tournament_unrecorded_bust_oldest_seconds ${Math.round((waits[0]?.[1] ?? 0) / 1000)}`,
      '# HELP poker_tournament_unrecorded_bust_seconds Time one tournament has had a busted player waiting to be recorded out; a series exists only past one minute',
      '# TYPE poker_tournament_unrecorded_bust_seconds gauge',
      ...waits
        .filter(([, ms]) => ms >= UNRECORDED_BUST_PUBLISH_MS)
        .slice(0, TROUBLE_SERIES_CAP)
        .map(
          ([id, ms]) =>
            `poker_tournament_unrecorded_bust_seconds{tournament_id="${label(id)}"} ${Math.round(ms / 1000)}`
        ),
    ];
    return lines;
  }
}

/** The engine process's one instance; GameServer feeds it and /metrics reads it. */
export const tournamentFreezeSignals = new TournamentFreezeSignals();
