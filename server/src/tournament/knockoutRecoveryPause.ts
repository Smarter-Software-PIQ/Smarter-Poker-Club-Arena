/**
 * AN EVENT OUT OF RESTARTS TAKES AN ANNOUNCED PAUSE (owner order, 2026-12-30).
 *
 * When the stalled-bust watchdog has spent its three hand-offs in an hour
 * (GameServer.TOURNAMENT_WATCHDOG_MAX_HANDOFFS) it stops restarting the event,
 * and until now it did nothing else: the tables kept dealing while no knockout
 * could be recorded, so busted players sat in chairs at zero chips, no table
 * could break and nothing told anybody why.
 *
 * A restart cannot cure a full database lane, because every restart reloads
 * every table through that lane. A field that is not dealing can: parked
 * tables write nothing, the lane drains, and the bust stage records its
 * backlog. So the event takes its own break, by the break's own machinery
 * (TournamentManagerBase.pauseForBreak): every hand in the air is played to
 * its end, the level clock stops, the row says on_break, and players see the
 * break card with the title below and a countdown. Nothing here pauses a
 * table, stops a clock or moves a chip itself.
 *
 *   announced  the last hand is called. When every table has parked (or the
 *              park wait ceiling passes) the end time is fixed, once.
 *   counting   the countdown players see. At its end: no knockout is stalled
 *              -> resumeFromBreak, ended(cured). One still is -> held.
 *   held       the break stays on and the clock stays stopped. Reported once.
 *              The moment the bust stage is no longer stalled it resumes,
 *              ended(cured_late). Nothing here restarts or pauses it again.
 *   ended      remembered for an hour: one announced pause per event an hour.
 *
 * While a pause is open the freeze signals keep counting the unrecorded bust
 * (GameServer passes isOpen to observeBustStage), so the critical
 * TournamentBustsNotRecorded alert is never silenced by this break.
 *
 * Pinned by server/src/tournament/anEventOutOfRestartsTakesAnAnnouncedPause.law.test.ts.
 */
import { reportError } from '../services/errorReporter.js';

/** The countdown players are shown. */
export const KNOCKOUT_RECOVERY_PAUSE_MS = 3 * 60_000;
/** A hand still in the air this long after the announcement no longer holds the end time. */
export const KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS = 5 * 60_000;
/** One announced pause per event in this window. */
export const KNOCKOUT_RECOVERY_WINDOW_MS = 60 * 60_000;
/** A refused pause (a format that takes no break, a day ending) is asked again no sooner. */
export const KNOCKOUT_RECOVERY_REFUSAL_RETRY_MS = 60_000;
/** Title Case, plain words, no em dashes: the break card's title. */
export const KNOCKOUT_RECOVERY_PAUSE_TITLE = 'Tournament Paused To Record Knockouts';
/** The stalled-bust watchdog's own thresholds (GameServer.STALLED_ELIMINATION_SWEEP_*). */
export const BUST_STAGE_STALLED_MS = 2 * 60_000;
export const BUST_STAGE_STALLED_MAX_IN_FLIGHT_MS = 10 * 60_000;
/** Most events that get their own labelled series at one time. */
const SERIES_CAP = 20;

export interface StalledBustStage {
  msInFlight: number;
  msBustWaiting: number;
  step: string | null;
  msInStep: number;
}

/** The watchdog's own verdict: is a knockout of this event unable to record right now. */
export function bustStageIsStalled(stalled: StalledBustStage | null | undefined): boolean {
  if (!stalled) return false;
  const msInCurrentStep = stalled.step !== null ? stalled.msInStep : stalled.msInFlight;
  return (
    msInCurrentStep >= BUST_STAGE_STALLED_MS ||
    stalled.msBustWaiting >= BUST_STAGE_STALLED_MS ||
    stalled.msInFlight >= BUST_STAGE_STALLED_MAX_IN_FLIGHT_MS
  );
}

/** What the pause needs of a tournament manager. Every member is its break's own. */
export interface KnockoutRecoveryManager {
  pauseForKnockoutRecovery?(durationMs: number, title: string): Promise<boolean>;
  getScheduledBreakState?(): { onBreak: boolean; countdownEndsAtMs: number };
  areAllTablesParked?(): boolean;
  beginBreakCountdown?(durationMs: number, deadlineMs?: number): Promise<void>;
  resumeFromBreak?(): Promise<void>;
}

export type KnockoutRecoveryPhase = 'announced' | 'counting' | 'held' | 'ended';
export type KnockoutRecoveryOutcome =
  | 'cured'
  | 'cured_late'
  | 'refused'
  | 'manager_replaced'
  | 'released_elsewhere';
const OUTCOMES: readonly KnockoutRecoveryOutcome[] = [
  'cured',
  'cured_late',
  'refused',
  'manager_replaced',
  'released_elsewhere',
];

interface Entry {
  phase: KnockoutRecoveryPhase;
  manager: KnockoutRecoveryManager;
  announcedAtMs: number;
  /** The one end time of this pause; 0 until every table parked or the ceiling passed. */
  endsAtMs: number;
  /** An awaited call of the manager's break is in flight; nothing else is started. */
  busy: boolean;
  heldSinceMs: number;
  endedAtMs: number;
  outcome: KnockoutRecoveryOutcome | null;
}

const label = (value: string): string => value.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64);

export interface KnockoutRecoveryOptions {
  /** A pause ended with a knockout still unrecorded and the event stays paused. Once per pause. */
  onHeld?(tournamentId: string, message: string): void;
}

export class KnockoutRecoveryPauses {
  constructor(private readonly options: KnockoutRecoveryOptions = {}) {}

  private readonly events = new Map<string, Entry>();
  private readonly outcomes = new Map<KnockoutRecoveryOutcome, number>();
  private announcedTotal = 0;
  private heldTotal = 0;

  phaseOf(tournamentId: string): KnockoutRecoveryPhase | null {
    return this.events.get(tournamentId)?.phase ?? null;
  }

  outcomeOf(tournamentId: string): KnockoutRecoveryOutcome | null {
    return this.events.get(tournamentId)?.outcome ?? null;
  }

  /** A pause that is announced, counting down or held. */
  isOpen(tournamentId: string): boolean {
    const phase = this.events.get(tournamentId)?.phase;
    return phase === 'announced' || phase === 'counting' || phase === 'held';
  }

  private end(
    tournamentId: string,
    entry: Entry,
    outcome: KnockoutRecoveryOutcome,
    now: number
  ): void {
    entry.phase = 'ended';
    entry.outcome = outcome;
    entry.endedAtMs = now;
    entry.busy = false;
    this.outcomes.set(outcome, (this.outcomes.get(outcome) ?? 0) + 1);
    console.info(
      `[KnockoutRecoveryPause] Tournament ${tournamentId.slice(0, 8)} pause ended: ${outcome}`
    );
  }

  /**
   * The restart budget is spent and a knockout still cannot be recorded.
   * True only when this call announced a pause.
   */
  request(
    tournamentId: string,
    manager: KnockoutRecoveryManager,
    now: number,
    maintenanceFrozen: boolean
  ): boolean {
    // Called inside the watchdog's pass over every event: one event's pause
    // must never be able to throw into the others' watchdog.
    try {
      return this.requestPause(tournamentId, manager, now, maintenanceFrozen);
    } catch (error) {
      reportError(error, 'KnockoutRecoveryPause.request_threw', { tournamentId });
      return false;
    }
  }

  private requestPause(
    tournamentId: string,
    manager: KnockoutRecoveryManager,
    now: number,
    maintenanceFrozen: boolean
  ): boolean {
    const known = this.events.get(tournamentId);
    if (known) {
      const retryAfter =
        known.outcome === 'refused'
          ? KNOCKOUT_RECOVERY_REFUSAL_RETRY_MS
          : KNOCKOUT_RECOVERY_WINDOW_MS;
      if (known.phase !== 'ended' || now - known.endedAtMs < retryAfter) return false;
      this.events.delete(tournamentId);
    }
    // A frozen platform deals nothing already, and a break that is running has
    // the field parked and the clock stopped: neither needs a second pause.
    if (maintenanceFrozen) return false;
    if (typeof manager.pauseForKnockoutRecovery !== 'function') return false;
    if (manager.getScheduledBreakState?.().onBreak !== false) return false;
    const entry: Entry = {
      phase: 'announced',
      manager,
      announcedAtMs: now,
      endsAtMs: 0,
      busy: true,
      heldSinceMs: 0,
      endedAtMs: 0,
      outcome: null,
    };
    this.events.set(tournamentId, entry);
    // A call that throws on the spot is a refusal like any other: the entry
    // is never left announced with nothing in flight behind it.
    let announced: Promise<boolean>;
    try {
      announced = Promise.resolve(
        manager.pauseForKnockoutRecovery(KNOCKOUT_RECOVERY_PAUSE_MS, KNOCKOUT_RECOVERY_PAUSE_TITLE)
      );
    } catch (error) {
      announced = Promise.reject(error);
    }
    void announced.then(
      (accepted) => {
        if (entry.phase !== 'announced') return;
        entry.busy = false;
        if (accepted) {
          this.announcedTotal++;
          console.info(
            `[KnockoutRecoveryPause] Tournament ${tournamentId.slice(0, 8)} is out of restarts ` +
              'and a knockout cannot be recorded: last hand called, announced pause begins'
          );
        } else this.end(tournamentId, entry, 'refused', Date.now());
      },
      (error) => {
        reportError(error, 'KnockoutRecoveryPause.announce_failed', { tournamentId });
        if (entry.phase === 'announced') this.end(tournamentId, entry, 'refused', Date.now());
      }
    );
    return true;
  }

  /** Every watchdog pass, for every manager: move this event's pause one step, if it has one. */
  drive(
    tournamentId: string,
    manager: KnockoutRecoveryManager,
    stalled: StalledBustStage | null | undefined,
    now: number
  ): void {
    if (!this.events.has(tournamentId)) return;
    try {
      this.step(tournamentId, manager, stalled, now);
    } catch (error) {
      reportError(error, 'KnockoutRecoveryPause.drive_threw', { tournamentId });
    }
  }

  private step(
    tournamentId: string,
    manager: KnockoutRecoveryManager,
    stalled: StalledBustStage | null | undefined,
    now: number
  ): void {
    const entry = this.events.get(tournamentId);
    if (!entry) return;
    if (entry.phase === 'ended') {
      if (now - entry.endedAtMs >= KNOCKOUT_RECOVERY_WINDOW_MS) this.events.delete(tournamentId);
      return;
    }
    if (entry.busy) return;
    // The break belongs to the manager that took it. A successor adopts the
    // durable break from its row and ends it itself (resume(), on_break).
    if (manager !== entry.manager) return this.end(tournamentId, entry, 'manager_replaced', now);
    const state = manager.getScheduledBreakState?.() ?? { onBreak: false, countdownEndsAtMs: 0 };
    const stalledNow = bustStageIsStalled(stalled);
    if (!state.onBreak) {
      // Another authority of the break released it (the hourly break's own
      // timer, an operator). It is not taken again.
      if (stalledNow) this.reportUncured(tournamentId, entry, stalled, 'released_elsewhere');
      return this.end(tournamentId, entry, 'released_elsewhere', now);
    }
    if (entry.phase === 'held') {
      if (!stalledNow) this.resume(tournamentId, entry, 'cured_late');
      return;
    }
    // A countdown some other caller of this break made durable is the end.
    if (state.countdownEndsAtMs > 0) {
      entry.endsAtMs = state.countdownEndsAtMs;
      entry.phase = 'counting';
    }
    const parked = manager.areAllTablesParked?.() === true;
    if (
      entry.endsAtMs === 0 &&
      (parked || now - entry.announcedAtMs >= KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS)
    )
      entry.endsAtMs = now + KNOCKOUT_RECOVERY_PAUSE_MS;
    if (entry.endsAtMs > 0 && now >= entry.endsAtMs) {
      if (!stalledNow) return this.resume(tournamentId, entry, 'cured');
      entry.phase = 'held';
      entry.heldSinceMs = now;
      this.heldTotal++;
      this.reportUncured(tournamentId, entry, stalled, 'held');
      return;
    }
    if (entry.phase === 'announced' && entry.endsAtMs > 0 && parked) {
      // The countdown players see starts only once no hand is in the air. A
      // refused write keeps the same end time and is asked again next pass.
      entry.busy = true;
      const endsAtMs = entry.endsAtMs;
      void Promise.resolve()
        .then(() => manager.beginBreakCountdown?.(Math.max(1000, endsAtMs - now), endsAtMs))
        .then(
          () => {
            entry.busy = false;
          },
          (error) => {
            entry.busy = false;
            reportError(error, 'KnockoutRecoveryPause.countdown_failed', { tournamentId });
          }
        );
    }
  }

  private resume(tournamentId: string, entry: Entry, outcome: 'cured' | 'cured_late'): void {
    entry.busy = true;
    void Promise.resolve()
      .then(() => entry.manager.resumeFromBreak?.())
      .then(
        () => {
          entry.busy = false;
          // resumeFromBreak declines honestly (a maintenance freeze, a write
          // that did not land) and retries itself; the next pass reads again.
          if (entry.manager.getScheduledBreakState?.().onBreak === false)
            this.end(tournamentId, entry, outcome, Date.now());
        },
        (error) => {
          entry.busy = false;
          reportError(error, 'KnockoutRecoveryPause.resume_failed', { tournamentId });
        }
      );
  }

  private reportUncured(
    tournamentId: string,
    entry: Entry,
    stalled: StalledBustStage | null | undefined,
    how: 'held' | 'released_elsewhere'
  ): void {
    const message =
      `Tournament ${tournamentId} spent its restart budget, took an announced pause at ` +
      `${new Date(entry.announcedAtMs).toISOString()} and still cannot record a knockout ` +
      `(sweep in flight ${Math.round((stalled?.msInFlight ?? 0) / 1000)}s, oldest bust waiting ` +
      `${Math.round((stalled?.msBustWaiting ?? 0) / 1000)}s` +
      (stalled?.step ? `, in ${stalled.step}` : '') +
      `). ` +
      (how === 'held'
        ? 'It stays on its break with the level clock stopped and resumes the moment a ' +
          'knockout records; it is not restarted or paused again by this watchdog'
        : 'Its break was released by another authority and it is dealing again') +
      ' - read its engine log and docs/runbooks/tournament-frozen.md';
    reportError(
      new Error(message),
      how === 'held'
        ? 'GameServer.knockout_recovery_pause_did_not_cure'
        : 'GameServer.knockout_recovery_pause_released_uncured',
      { tournamentId, announcedAt: new Date(entry.announcedAtMs).toISOString() }
    );
    if (how !== 'held') return;
    try {
      this.options.onHeld?.(tournamentId, message);
    } catch (error) {
      reportError(error, 'KnockoutRecoveryPause.held_alert_threw', { tournamentId });
    }
  }

  /** Drop what is remembered of events this engine no longer runs, once their window is over. */
  forgetAbsent(present: { has(tournamentId: string): boolean }, now: number): void {
    for (const [tournamentId, entry] of this.events) {
      if (present.has(tournamentId)) continue;
      const lastAt = entry.phase === 'ended' ? entry.endedAtMs : entry.announcedAtMs;
      if (now - lastAt >= KNOCKOUT_RECOVERY_WINDOW_MS) this.events.delete(tournamentId);
    }
  }

  prometheusLines(): string[] {
    const open = [...this.events].filter(([, entry]) => entry.phase !== 'ended');
    return [
      '# HELP poker_tournament_knockout_recovery_pauses_total Announced pauses a tournament took after its watchdog restart budget was spent, since this engine process started',
      '# TYPE poker_tournament_knockout_recovery_pauses_total counter',
      `poker_tournament_knockout_recovery_pauses_total ${this.announcedTotal}`,
      '# HELP poker_tournament_knockout_recovery_held_total Announced pauses that ended with a knockout still unrecorded and stayed paused, since this engine process started',
      '# TYPE poker_tournament_knockout_recovery_held_total counter',
      `poker_tournament_knockout_recovery_held_total ${this.heldTotal}`,
      '# HELP poker_tournament_knockout_recovery_ended_total How announced knockout recovery pauses ended, since this engine process started',
      '# TYPE poker_tournament_knockout_recovery_ended_total counter',
      ...OUTCOMES.map(
        (outcome) =>
          `poker_tournament_knockout_recovery_ended_total{outcome="${outcome}"} ${this.outcomes.get(outcome) ?? 0}`
      ),
      '# HELP poker_tournament_knockout_recovery_pause_open A tournament in an announced knockout recovery pause, by phase; a series exists only while the pause is open',
      '# TYPE poker_tournament_knockout_recovery_pause_open gauge',
      ...open
        .slice(0, SERIES_CAP)
        .map(
          ([id, entry]) =>
            `poker_tournament_knockout_recovery_pause_open{tournament_id="${label(id)}",phase="${entry.phase}"} 1`
        ),
    ];
  }
}
