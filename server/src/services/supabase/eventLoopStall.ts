/**
 * A STALLED EVENT LOOP IS NOT A SLOW DATABASE (2026-12-30, Nightly 35K).
 *
 * #15296 and #15302 stopped time in the engine's own queues from being
 * reported as database time: a call is timed from the moment it leaves for
 * the gateway. One channel was left. The clock stops when the engine READS
 * the reply, and the engine reads nothing while its one event loop is busy.
 * A reply that arrived in 100 ms and sat unread for two seconds behind a long
 * synchronous turn was still labelled a slow database, by every call open at
 * that moment at once: the same false evidence that held the Nightly 35K's
 * lane at 6 of 16.
 *
 * This measures the stall. A timer is due every EVENT_LOOP_STALL_SAMPLE_MS;
 * however late it runs, the loop was not turning for that long. The total
 * only grows, and a reading includes the lateness of a tick that is overdue
 * right now, so a reply read before the overdue tick has run sees the stall
 * that delayed it. A caller takes a reading when its request leaves and
 * another when the reply is read; the difference is time the reply may have
 * spent unread. eventDatabaseBulkhead.ts does not call an answer slow, or a
 * failed call congested, unless the time left after taking that off is still
 * past the slow mark.
 *
 * It fails toward the old behaviour. Lateness under EVENT_LOOP_STALL_IGNORE_MS
 * is timer jitter and is not counted. Lateness over
 * EVENT_LOOP_STALL_UNKNOWN_AFTER_MS is no measurement (a suspended process, a
 * sampler that is not running) and is not counted either. It runs only on the
 * runtime's own timers: where they have been replaced by a test's fake clock
 * it measures nothing and takes nothing off.
 */

import { eventDatabaseBulkhead } from './eventDatabaseBulkhead.js';

/** How often the sampler's timer is due. */
export const EVENT_LOOP_STALL_SAMPLE_MS = 50;
/** Lateness under this is timer jitter, not a stall. */
export const EVENT_LOOP_STALL_IGNORE_MS = 20;
/** Lateness over this is not believed: twice the engine's longest request deadline. */
export const EVENT_LOOP_STALL_UNKNOWN_AFTER_MS = 30_000;

export interface EventLoopStallClockOptions {
  now?: () => number;
  /** False keeps the clock from starting a timer; a test then calls tick() itself. */
  timer?: boolean;
  /** Optional listener invoked with each believed stall duration (ms) when a tick runs late. */
  onStall?: (stallMs: number) => void;
}

function timersAreFaked(): boolean {
  return (globalThis.setInterval as unknown as { clock?: unknown }).clock !== undefined;
}

export class EventLoopStallClock {
  private readonly now: () => number;
  private readonly useTimer: boolean;
  private readonly onStall: ((stallMs: number) => void) | undefined;
  private totalMs = 0;
  private lastTickAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: EventLoopStallClockOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.useTimer = options.timer ?? true;
    this.onStall = options.onStall;
    if (!this.useTimer) this.lastTickAt = this.now();
  }

  /** The sampler's timer ran: count how late. */
  tick(): void {
    const at = this.now();
    if (this.useTimer && timersAreFaked()) {
      // Not the runtime's clock: nothing is measured until it is back.
      this.lastTickAt = null;
      return;
    }
    if (this.lastTickAt !== null) {
      const stallMs = this.believed(at - this.lastTickAt);
      if (stallMs > 0) {
        this.totalMs += stallMs;
        this.onStall?.(stallMs);
      }
    }
    this.lastTickAt = at;
  }

  /**
   * Milliseconds the event loop has been stalled since this clock started,
   * including a stall still under way. Compare two readings; one alone means
   * nothing.
   */
  stalledMs(): number {
    if (this.useTimer) {
      if (timersAreFaked()) return this.totalMs;
      if (this.timer === null) {
        this.lastTickAt = this.now();
        this.timer = setInterval(() => this.tick(), EVENT_LOOP_STALL_SAMPLE_MS);
        (this.timer as { unref?: () => void }).unref?.();
        return this.totalMs;
      }
    }
    if (this.lastTickAt === null) return this.totalMs;
    return this.totalMs + this.believed(this.now() - this.lastTickAt);
  }

  /** Stall between an earlier reading and now. Never negative. */
  stalledSince(reading: number): number {
    return Math.max(0, this.stalledMs() - reading);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.lastTickAt = this.useTimer ? null : this.now();
  }

  private believed(sinceLastTickMs: number): number {
    const late = sinceLastTickMs - EVENT_LOOP_STALL_SAMPLE_MS;
    return late >= EVENT_LOOP_STALL_IGNORE_MS && late < EVENT_LOOP_STALL_UNKNOWN_AFTER_MS
      ? late
      : 0;
  }
}

/** The engine process's one stall clock. It starts with the first reading. */
export const eventLoopStallClock = new EventLoopStallClock({
  onStall: (stallMs) => eventDatabaseBulkhead.recordEventLoopStall(stallMs),
});
