/**
 * WHAT HELD THE ENGINE'S ONE THREAD (2027-01-02).
 *
 * Every evening the event loop stops for 0.6 to 1.5 s and every table with it.
 * The loop histogram says how long and not why, and the garbage-collection
 * number said "not me": V8's own `gc` entries time the last stop of a full
 * collection (68 ms in the median on January 1) and leave out the marking the
 * main thread does before it, which was most of a 432 ms hold. That number
 * ruled the real cause out.
 *
 * So a full collection is read here as a CYCLE, from the moment V8 starts
 * marking (its `incremental` entry) to the end of the `major` one. When the
 * loop was held for LOOP_HOLD_THRESHOLD_MS this records:
 *   - how long, and how much of it lay inside a collection cycle;
 *   - the stops V8 itself reported;
 *   - the time of each named piece of work (loopSections.ts) and how often it ran;
 *   - the part nobody claimed.
 * Marking runs in slices inside whatever work is running, so a cycle overlaps
 * the sections: "in a collection cycle" and a section are two views of the same
 * milliseconds and are never added up.
 *
 * It finds the cause; it is not the fix.
 *
 * WHO READS IT. `engine_lifecycle_logs`, event `event_loop_hold`, at most one
 * row a minute with the holds kept back counted into it: the agent working the
 * EngineMainThreadFull warning reads it there (the alert names the query). The
 * counters on /metrics are never throttled.
 */
import { recordEngineLifecycleLog } from '../services/engineLifecycleLog.js';
import { alwaysOnRegistry } from './engineInstruments.js';
import { clearLoopSections, LOOP_SECTIONS, takeLoopSections } from './loopSections.js';
import type { LoopSectionTime } from './loopSections.js';

export const LOOP_HOLD_THRESHOLD_MS = 400;
export const LOOP_HOLD_SAMPLE_MS = 50;
export const LOOP_HOLD_REPORT_WINDOW_MS = 60_000;
/** A gap this long is a suspended process, not work. */
export const LOOP_HOLD_UNKNOWN_AFTER_MS = 30_000;
/** Node hands over `gc` entries on a later turn, so a hold is read this many samples after it ended. */
const SETTLE_SAMPLES = 4;
const MAX_GC_ENTRIES = 256;
const MAX_WAITING = 16;

export interface LoopGcEntry {
  kind: string;
  startTime: number;
  duration: number;
}

export interface LoopHold {
  /** How much later than due the sampler ran. */
  heldMs: number;
  /** Time of the hold inside a full collection cycle, from the start of marking to its end. */
  inGcCycleMs: number;
  /** The stops V8 reported in the hold, every kind. Far below the truth for a full collection. */
  reportedGcMs: number;
  sections: LoopSectionTime[];
  /** The hold less every named section. */
  unclaimedMs: number;
}

export interface LoopHoldReport extends LoopHold {
  thresholdMs: number;
  /** Holds since the last report that were counted and not written. */
  heldBack: number;
  heldBackMs: number;
  heldBackInGcCycleMs: number;
  longestHeldBackMs: number;
}

export interface LoopHoldMonitorOptions {
  now?: () => number;
  thresholdMs?: number;
  /** Every hold, never throttled. */
  count: (hold: LoopHold) => void;
  /** At most one a window. */
  report: (report: LoopHoldReport) => void;
}

const overlap = (from: number, to: number, start: number, end: number): number =>
  Math.max(0, Math.min(to, end) - Math.max(from, start));
const round = (value: number): number => Math.round(value * 10) / 10;

export class LoopHoldMonitor {
  private readonly now: () => number;
  private readonly thresholdMs: number;
  private lastTickAt: number | null = null;
  private readonly gc: LoopGcEntry[] = [];
  private waiting: { from: number; to: number; sections: LoopSectionTime[]; samples: number }[] =
    [];
  private windowStartedAt: number | null = null;
  private heldBack = 0;
  private heldBackMs = 0;
  private heldBackInGcCycleMs = 0;
  private longestHeldBackMs = 0;

  constructor(private readonly options: LoopHoldMonitorOptions) {
    this.now = options.now ?? (() => performance.now());
    this.thresholdMs = options.thresholdMs ?? LOOP_HOLD_THRESHOLD_MS;
  }

  noteGc(entry: LoopGcEntry): void {
    this.gc.push(entry);
    if (this.gc.length > MAX_GC_ENTRIES) this.gc.splice(0, MAX_GC_ENTRIES / 2);
  }

  /** The sampler ran. Nearly always one subtraction. */
  tick(): void {
    const at = this.now();
    const due = this.lastTickAt === null ? at : this.lastTickAt + LOOP_HOLD_SAMPLE_MS;
    this.lastTickAt = at;
    const late = at - due;
    if (late >= this.thresholdMs && late < LOOP_HOLD_UNKNOWN_AFTER_MS) {
      if (this.waiting.length < MAX_WAITING)
        this.waiting.push({ from: due, to: at, sections: takeLoopSections(), samples: 0 });
    }
    clearLoopSections();
    if (this.waiting.length > 0) this.settle(at);
  }

  private settle(at: number): void {
    for (const hold of this.waiting) hold.samples++;
    while (this.waiting.length > 0 && this.waiting[0]!.samples > SETTLE_SAMPLES) {
      const { from, to, sections } = this.waiting.shift()!;
      const named = sections.reduce((sum, s) => sum + s.ms, 0);
      const hold: LoopHold = {
        heldMs: round(to - from),
        inGcCycleMs: round(this.gcCycleMs(from, to)),
        reportedGcMs: round(
          this.gc.reduce(
            (sum, e) => sum + overlap(from, to, e.startTime, e.startTime + e.duration),
            0
          )
        ),
        sections: sections.map((s) => ({ ...s, ms: round(s.ms) })),
        unclaimedMs: round(Math.max(0, to - from - named)),
      };
      this.options.count(hold);
      this.file(hold, at);
    }
  }

  private gcCycleMs(from: number, to: number): number {
    let total = 0;
    let markingSince: number | null = null;
    for (const e of [...this.gc].sort((a, b) => a.startTime - b.startTime)) {
      if (e.kind === 'incremental') markingSince ??= e.startTime;
      else if (e.kind === 'major') {
        total += overlap(from, to, markingSince ?? e.startTime, e.startTime + e.duration);
        markingSince = null;
      }
    }
    // Marking that has not finished yet still held the loop.
    if (markingSince !== null) total += overlap(from, to, markingSince, to);
    return total;
  }

  private file(hold: LoopHold, at: number): void {
    if (this.windowStartedAt !== null && at - this.windowStartedAt < LOOP_HOLD_REPORT_WINDOW_MS) {
      this.heldBack++;
      this.heldBackMs += hold.heldMs;
      this.heldBackInGcCycleMs += hold.inGcCycleMs;
      this.longestHeldBackMs = Math.max(this.longestHeldBackMs, hold.heldMs);
      return;
    }
    this.windowStartedAt = at;
    const report: LoopHoldReport = {
      ...hold,
      thresholdMs: this.thresholdMs,
      heldBack: this.heldBack,
      heldBackMs: round(this.heldBackMs),
      heldBackInGcCycleMs: round(this.heldBackInGcCycleMs),
      longestHeldBackMs: this.longestHeldBackMs,
    };
    this.heldBack = 0;
    this.heldBackMs = 0;
    this.heldBackInGcCycleMs = 0;
    this.longestHeldBackMs = 0;
    this.options.report(report);
  }
}

/**
 * Buffer memory at a written hold, and its growth since the one before. V8
 * starts a full collection when memory held outside its heap grows, so the row
 * says whether that is what was happening.
 */
export function bufferMemoryDetail(
  memory: { external: number; arrayBuffers: number },
  before: { external: number; arrayBuffers: number } | null
): Record<string, number | null> {
  const mb = (bytes: number) => round(bytes / 1_048_576);
  return {
    externalMb: mb(memory.external),
    arrayBuffersMb: mb(memory.arrayBuffers),
    externalGrewMb: before ? mb(memory.external - before.external) : null,
    arrayBuffersGrewMb: before ? mb(memory.arrayBuffers - before.arrayBuffers) : null,
  };
}

export function describeLoopHold(report: LoopHoldReport): string {
  const named = report.sections.map((s) => `${s.section} ${Math.round(s.ms)} ms in ${s.runs}`);
  return (
    `The event loop was held ${Math.round(report.heldMs)} ms, ` +
    `${Math.round(report.inGcCycleMs)} ms of it inside a full garbage-collection cycle ` +
    `(V8 reported stops of ${Math.round(report.reportedGcMs)} ms). ` +
    `Named work: ${named.length > 0 ? named.join(', ') : 'none'}; ` +
    `nobody claimed ${Math.round(report.unclaimedMs)} ms` +
    (report.heldBack > 0
      ? `. ${report.heldBack} more since the last report, ${Math.round(report.heldBackMs)} ms in all, ` +
        `${Math.round(report.heldBackInGcCycleMs)} ms inside a cycle, longest ${Math.round(report.longestHeldBackMs)} ms`
      : '')
  );
}

const holds = alwaysOnRegistry.counter(
  'poker_engine_loop_hold_total',
  'Times the main event loop was held at or past the hold threshold (400 ms)'
);
const holdMs = alwaysOnRegistry.counter(
  'poker_engine_loop_hold_ms_total',
  'Milliseconds of those holds. part: all, in_gc_cycle (marking included), unclaimed, or a named section; the parts overlap and do not add up'
);
const longestHoldMs = alwaysOnRegistry.gauge(
  'poker_engine_loop_hold_longest_ms',
  'Longest main event-loop hold since boot, in ms'
);
// The series exist at boot, so a rule can tell zero from absent.
holds.inc(0);
for (const part of ['all', 'in_gc_cycle', 'unclaimed', ...LOOP_SECTIONS]) holdMs.inc(0, { part });
longestHoldMs.set(0);

let monitor: LoopHoldMonitor | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let longestSeenMs = 0;
let memoryAtLastReport: NodeJS.MemoryUsage | null = null;

/** Watch the loop for the life of the process. Idempotent. */
export function startLoopHoldMonitor(): void {
  if (monitor) return;
  monitor = new LoopHoldMonitor({
    count: (hold) => {
      holds.inc(1);
      holdMs.inc(hold.heldMs, { part: 'all' });
      holdMs.inc(hold.inGcCycleMs, { part: 'in_gc_cycle' });
      holdMs.inc(hold.unclaimedMs, { part: 'unclaimed' });
      for (const s of hold.sections) holdMs.inc(s.ms, { part: s.section });
      if (hold.heldMs > longestSeenMs) {
        longestSeenMs = hold.heldMs;
        longestHoldMs.set(Math.round(hold.heldMs));
      }
    },
    report: (report) => {
      const message = describeLoopHold(report);
      console.warn(`[LoopHoldMonitor] ${message}`);
      const memory = process.memoryUsage();
      const buffers = bufferMemoryDetail(memory, memoryAtLastReport);
      memoryAtLastReport = memory;
      void recordEngineLifecycleLog({
        level: 'warn',
        event: 'event_loop_hold',
        message,
        detail: { ...report, ...buffers },
      });
    },
  });
  const running = monitor;
  timer = setInterval(() => running.tick(), LOOP_HOLD_SAMPLE_MS);
  timer.unref?.();
}

/** gcPauseMonitor.ts owns the one `gc` observer and passes every entry on. */
export function noteLoopGc(entry: LoopGcEntry): void {
  monitor?.noteGc(entry);
}

/** Test seam. */
export function _stopLoopHoldMonitorForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
  monitor = null;
  longestSeenMs = 0;
  memoryAtLastReport = null;
}
