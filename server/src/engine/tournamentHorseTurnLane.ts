/**
 * A TOURNAMENT'S HORSES NEVER STAND BETWEEN A CASH TABLE AND ITS NEXT HAND (2026-12-31).
 *
 * Every table on the engine shares one main thread. Preparing one Horse's turn
 * (its state, its opponents, its decision key, its post to the decision worker)
 * holds that thread for about 8 ms, and it ran the moment the turn began. On
 * 2026-12-31 from 8:30 to 9:30 PM Chicago tournaments began about 30 such turns
 * a second. They arrive in bunches, because the database answers that begin
 * them arrive in bunches, and every bunch ran to its end before the thread read
 * the next answer: one pass of the event loop took 250 ms at the median. A cash
 * hand needs several answers, one after another, before it can be dealt, and it
 * paid that pass for each of them. 95 of 2,070 cash hands waited over 0.8 s,
 * while the database itself answered as fast as it had at 8:10 PM.
 *
 * So one pass of the loop prepares tournament turns for a bounded time, then
 * goes back to read what has arrived. A turn that waits is not a slower turn: a
 * Horse thinks for between a third of a second and several seconds, and the
 * wait is part of that time (scheduleHorseAction counts from the turn's start).
 * A cash table's Horse never waits here, and neither does a tournament's while
 * the thread has time for it.
 *
 * Tournaments keep their share. At least one turn is prepared in every pass,
 * and once the oldest has waited a second the share grows fourfold until it has
 * not. The order is the order of arrival.
 */
import { AsyncResource } from 'node:async_hooks';
import { alwaysOnRegistry } from '../observability/engineInstruments.js';
import { reportError } from '../services/errorReporter.js';

/** What one pass may spend on tournament turns: about one turn. */
export const TOURNAMENT_TURN_PASS_MS = 8;
/** Past this the oldest turn's wait could show, so the share grows. */
export const TOURNAMENT_TURN_OVERDUE_MS = 1_000;
export const TOURNAMENT_TURN_OVERDUE_PASS_MS = 32;

// Bound at load: a test that replaces the global clock replaces the table's
// clocks, never the one this lane measures the real thread with.
const realNextPass = setImmediate;
const realClock = performance.now.bind(performance);

const waitedTotal = alwaysOnRegistry.counter(
  'poker_tournament_horse_turns_waited_total',
  'Tournament Horse turns prepared in a later pass of the event loop than the one they began in'
);
const waitedMsTotal = alwaysOnRegistry.counter(
  'poker_tournament_horse_turn_wait_ms_total',
  'Time tournament Horse turns waited for their preparation, inside their own think time, in ms'
);

interface WaitingTurn {
  since: number;
  prepare: () => void;
  signal: AbortSignal;
}

export interface TournamentHorseTurnLaneOptions {
  clock?: () => number;
  /** Runs its argument in the next pass of the event loop, after what has arrived was read. */
  nextPass?: (run: () => void) => void;
  onError?: (error: unknown) => void;
}

export class TournamentHorseTurnLane {
  private waiting: WaitingTurn[] = [];
  private spentMs = 0;
  private passArmed = false;
  private readonly clock: () => number;
  private readonly nextPass: (run: () => void) => void;

  constructor(private readonly options: TournamentHorseTurnLaneOptions = {}) {
    this.clock = options.clock ?? realClock;
    this.nextPass = options.nextPass ?? ((run) => void realNextPass(run));
  }

  /** True when this pass still has time and nobody is ahead. */
  hasRoomNow(): boolean {
    return this.waiting.length === 0 && this.spentMs < TOURNAMENT_TURN_PASS_MS;
  }

  /** A turn prepared at once: call the answer when it is done, and this pass is charged for it. */
  startNow(): () => void {
    const startedAt = this.clock();
    return () => {
      this.spentMs += Math.max(0, this.clock() - startedAt);
      this.arm();
    };
  }

  /** Prepare in a later pass, in order of arrival. An aborted turn is dropped. */
  wait(signal: AbortSignal, prepare: () => void): void {
    this.waiting.push({
      since: this.clock(),
      // The turn keeps its own async context (data authority, event priority),
      // not that of whichever turn opened the pass.
      prepare: AsyncResource.bind(prepare),
      signal,
    });
    this.arm();
  }

  waitingCount(): number {
    return this.waiting.length;
  }

  private arm(): void {
    if (this.passArmed) return;
    this.passArmed = true;
    this.nextPass(() => this.pass());
  }

  private pass(): void {
    this.passArmed = false;
    this.spentMs = 0;
    while (this.waiting.length > 0) {
      const turn = this.waiting[0]!;
      const startedAt = this.clock();
      const waitedMs = Math.max(0, startedAt - turn.since);
      const limit =
        waitedMs >= TOURNAMENT_TURN_OVERDUE_MS
          ? TOURNAMENT_TURN_OVERDUE_PASS_MS
          : TOURNAMENT_TURN_PASS_MS;
      if (this.spentMs >= limit) break;
      this.waiting.shift();
      if (turn.signal.aborted) continue;
      waitedTotal.inc(1);
      waitedMsTotal.inc(waitedMs);
      try {
        turn.prepare();
      } catch (error) {
        // One table's fault never costs the turns behind it.
        if (this.options.onError) this.options.onError(error);
        else reportError(error, 'TournamentHorseTurnLane.prepare');
      }
      this.spentMs += Math.max(0, this.clock() - startedAt);
    }
    if (this.waiting.length > 0 || this.spentMs > 0) this.arm();
  }
}

/** The one lane: every tournament table on the engine shares the one thread. */
export const tournamentHorseTurnLane = new TournamentHorseTurnLane();
