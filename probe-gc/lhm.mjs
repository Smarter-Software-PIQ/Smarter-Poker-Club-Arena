import { clearLoopSections, takeLoopSections } from "./ls.mjs";
const LOOP_HOLD_THRESHOLD_MS = 400;
const LOOP_HOLD_SAMPLE_MS = 50;
const LOOP_HOLD_REPORT_WINDOW_MS = 6e4;
const LOOP_HOLD_UNKNOWN_AFTER_MS = 3e4;
const SETTLE_SAMPLES = 4;
const MAX_GC_ENTRIES = 256;
const MAX_WAITING = 16;
const overlap = (from, to, start, end) => Math.max(0, Math.min(to, end) - Math.max(from, start));
const round = (value) => Math.round(value * 10) / 10;
class LoopHoldMonitor {
  constructor(options) {
    this.options = options;
    this.now = options.now ?? (() => performance.now());
    this.thresholdMs = options.thresholdMs ?? LOOP_HOLD_THRESHOLD_MS;
  }
  now;
  thresholdMs;
  lastTickAt = null;
  gc = [];
  waiting = [];
  windowStartedAt = null;
  heldBack = 0;
  heldBackMs = 0;
  heldBackInGcCycleMs = 0;
  longestHeldBackMs = 0;
  noteGc(entry) {
    this.gc.push(entry);
    if (this.gc.length > MAX_GC_ENTRIES) this.gc.splice(0, MAX_GC_ENTRIES / 2);
  }
  /** The sampler ran. Nearly always one subtraction. */
  tick() {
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
  settle(at) {
    for (const hold of this.waiting) hold.samples++;
    while (this.waiting.length > 0 && this.waiting[0].samples > SETTLE_SAMPLES) {
      const { from, to, sections } = this.waiting.shift();
      const named = sections.reduce((sum, s) => sum + s.ms, 0);
      const hold = {
        heldMs: round(to - from),
        inGcCycleMs: round(this.gcCycleMs(from, to)),
        reportedGcMs: round(
          this.gc.reduce(
            (sum, e) => sum + overlap(from, to, e.startTime, e.startTime + e.duration),
            0
          )
        ),
        sections: sections.map((s) => ({ ...s, ms: round(s.ms) })),
        unclaimedMs: round(Math.max(0, to - from - named))
      };
      this.options.count(hold);
      this.file(hold, at);
    }
  }
  gcCycleMs(from, to) {
    let total = 0;
    let markingSince = null;
    for (const e of [...this.gc].sort((a, b) => a.startTime - b.startTime)) {
      if (e.kind === "incremental") markingSince ??= e.startTime;
      else if (e.kind === "major") {
        total += overlap(from, to, markingSince ?? e.startTime, e.startTime + e.duration);
        markingSince = null;
      }
    }
    if (markingSince !== null) total += overlap(from, to, markingSince, to);
    return total;
  }
  file(hold, at) {
    if (this.windowStartedAt !== null && at - this.windowStartedAt < LOOP_HOLD_REPORT_WINDOW_MS) {
      this.heldBack++;
      this.heldBackMs += hold.heldMs;
      this.heldBackInGcCycleMs += hold.inGcCycleMs;
      this.longestHeldBackMs = Math.max(this.longestHeldBackMs, hold.heldMs);
      return;
    }
    this.windowStartedAt = at;
    const report = {
      ...hold,
      thresholdMs: this.thresholdMs,
      heldBack: this.heldBack,
      heldBackMs: round(this.heldBackMs),
      heldBackInGcCycleMs: round(this.heldBackInGcCycleMs),
      longestHeldBackMs: this.longestHeldBackMs
    };
    this.heldBack = 0;
    this.heldBackMs = 0;
    this.heldBackInGcCycleMs = 0;
    this.longestHeldBackMs = 0;
    this.options.report(report);
  }
}
function describeLoopHold(report) {
  const named = report.sections.map((s) => `${s.section} ${Math.round(s.ms)} ms in ${s.runs}`);
  return `The event loop was held ${Math.round(report.heldMs)} ms, ${Math.round(report.inGcCycleMs)} ms of it inside a full garbage-collection cycle (V8 reported stops of ${Math.round(report.reportedGcMs)} ms). Named work: ${named.length > 0 ? named.join(", ") : "none"}; nobody claimed ${Math.round(report.unclaimedMs)} ms` + (report.heldBack > 0 ? `. ${report.heldBack} more since the last report, ${Math.round(report.heldBackMs)} ms in all, ${Math.round(report.heldBackInGcCycleMs)} ms inside a cycle, longest ${Math.round(report.longestHeldBackMs)} ms` : "");
}
export {
  LOOP_HOLD_REPORT_WINDOW_MS,
  LOOP_HOLD_SAMPLE_MS,
  LOOP_HOLD_THRESHOLD_MS,
  LOOP_HOLD_UNKNOWN_AFTER_MS,
  LoopHoldMonitor,
  describeLoopHold
};
