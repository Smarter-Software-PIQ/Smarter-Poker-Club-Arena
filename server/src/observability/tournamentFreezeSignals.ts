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
 *      (poker_tournament_unrecorded_bust_seconds).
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
        // The same manager's clock moves forward only when it recorded a bust.
        if (reporterSince > wait.reporterSince + 1_000) wait.since = reporterSince;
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

  /** The tournament finished or was cancelled. */
  forget(tournamentId: string): void {
    this.handoffs.delete(tournamentId);
    this.bustWaits.delete(tournamentId);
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
    const waits = [...this.bustWaits]
      .map(([id, wait]) => [id, Math.max(0, now - wait.since)] as const)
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
