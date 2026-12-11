// ---------------------------------------------------------------------------
// A MEAN-RATIO COST LAW HIDES A RARE SLOW NODE: THE TAIL IS MEASURED TOO, WITH THE GARBAGE COLLECTOR TAKEN OUT.
//
// WHY THIS FILE EXISTS (2026-12-02, PLO-OWNER lead-13 lane cost). Two default-off Omaha options re-decided in
// 74-127 ms on rare live decisions while their cost laws (relativeCost.ts: the fastest round of a whole fixture, on
// over off) read 1.0-1.9. A whole-fixture quotient cannot see one slow node, and neither law could tell an option's
// own computation from a major garbage collection landing inside it (that is what those readings were: the
// re-decision charge counted the collection, HorseOptionShadowStage optionShadowStageChargedMs). This measures each
// node on its own, in the live order (the decide without the option, then with it, as the shadow re-decision and
// the switched-on second look see it), on the thread's own CPU (a descheduled thread costs nothing) less the major
// collection inside the decide (v8.GCProfiler), with the bytes each decide allocated (an option that allocates
// heavily causes the collections it is excused for). Bars are quotients of the two arms on the same machine and the
// same nodes, never a number of milliseconds (theServerSuiteAssertsNoTightWallClockBound).
// ---------------------------------------------------------------------------
import v8 from 'node:v8';
import {
  optionShadowStageAllocatedBytes,
  optionShadowStageMajorGcMs,
} from '../engine/HorseOptionShadowStage.js';

/** One decide's cost: thread CPU less the major collection inside it (ms), and the bytes it allocated. */
export interface TailSample {
  ms: number;
  bytes: number;
}

const cpuMs = (): number => {
  const read = (process as unknown as { threadCpuUsage?: () => { user: number; system: number } })
    .threadCpuUsage;
  const u = typeof read === 'function' ? read.call(process) : process.cpuUsage();
  return (u.user + u.system) / 1000;
};

const wallMs = (): number => Number(process.hrtime.bigint()) / 1e6;

// A CPU CLOCK THAT TICKS IN WHOLE MILLISECONDS CANNOT TIME A 3 MS DECIDE (2026-12-07).
// On the Mac the thread CPU clock moves in microseconds. On the hosted runners it moves in steps of about a
// millisecond: the readings in Server Engine shard 4 of 2026-12-07 were whole numbers ("max ms on 10.0 off 5.0",
// "5.0 off 5.0" 25 times), and a decide takes 3-6 ms, so one reading carried up to a third of its own size in
// rounding. omahaMultiwayValueBetIsPriced, 1.28-1.51 on the Mac, then read 2.05 against its bar of 2 and failed a
// pull request that did not touch it. The bar is not moved. When the CPU clock is that coarse, a decide is timed on
// the nanosecond monotonic clock instead, and a reading the thread was descheduled during (wall time above CPU time
// by more than the CPU clock can hide) is taken again, up to RETRIES times, keeping the least disturbed one. The
// descheduled thread still costs nothing, which is what the CPU clock was chosen for.
export const FINE_CPU_CLOCK_MS = 0.05;
const RETRIES = 3;
const DESCHEDULED_SLACK_MS = 0.5;

/**
 * The step `clock` TYPICALLY moves in: the median of the steps seen in `budgetMs` of busy work (Infinity when it never
 * moved twice). Pure in its clocks, so a test can hand it a coarse one.
 *
 * THE MEDIAN, NOT THE SMALLEST (2026-12-10). Linux accounts thread CPU time per scheduler tick (getrusage
 * RUSAGE_THREAD): measured in a CI-class container the clock moved 4.00 ms per step 27 times in 200 ms of busy work
 * and by 0.001-1.4 ms a handful of times (a context switch settles the partial tick). The smallest step was 0.001 ms,
 * so the clock was judged fine and every decide (3-13 ms) was timed in whole ticks: readings of 4.0, 8.0, 12.0,
 * 16.0 ms. The slowest-three tail of such readings moved by a whole tick between runs, which is what put
 * omahaMultiwayValueBetIsPriced at "tail 2.04" and "tail 2.07" on hosted runners with the per-node median already in
 * place, while it reads 1.3-1.6 on a fine clock. A sporadic fine step no longer decides the clock.
 */
export function clockStepMs(
  clock: () => number,
  budgetMs = 100,
  wall: () => number = wallMs
): number {
  const end = wall() + budgetMs;
  let prev = clock();
  const steps: number[] = [];
  let sink = 0;
  while (wall() < end) {
    for (let i = 0; i < 200; i++) sink += i;
    const now = clock();
    if (now > prev) {
      steps.push(now - prev);
      prev = now;
    }
  }
  if (!(sink >= 0) || steps.length < 2) return Infinity;
  steps.sort((a, b) => a - b);
  return steps[steps.length >> 1]!;
}

let cpuStep: number | undefined;
/** The thread CPU clock's step on this machine, measured once. */
export function cpuClockStepMs(): number {
  if (cpuStep === undefined) cpuStep = clockStepMs(cpuMs);
  return cpuStep;
}

/**
 * One reading of a decide from its CPU and wall deltas: the CPU delta when that clock is fine, else the wall delta,
 * flagged `descheduled` when wall time exceeds CPU time by more than one CPU step and the slack.
 */
export function readingOf(
  cpuDeltaMs: number,
  wallDeltaMs: number,
  stepMs: number
): { ms: number; descheduled: boolean } {
  if (stepMs <= FINE_CPU_CLOCK_MS) return { ms: cpuDeltaMs, descheduled: false };
  return {
    ms: wallDeltaMs,
    descheduled:
      wallDeltaMs - cpuDeltaMs > (Number.isFinite(stepMs) ? stepMs : 0) + DESCHEDULED_SLACK_MS,
  };
}

function measureAttempt(fn: () => unknown, step: number): TailSample & { descheduled: boolean } {
  const Profiler = (v8 as unknown as { GCProfiler: new () => { start(): void; stop(): unknown } })
    .GCProfiler;
  const used0 = v8.getHeapStatistics().used_heap_size;
  const p = new Profiler();
  p.start();
  const w0 = wallMs();
  const c0 = cpuMs();
  fn();
  const c1 = cpuMs();
  const w1 = wallMs();
  const r = p.stop() as { statistics?: Parameters<typeof optionShadowStageMajorGcMs>[0] };
  const used1 = v8.getHeapStatistics().used_heap_size;
  const gc = optionShadowStageMajorGcMs(r?.statistics ?? null);
  const reading = readingOf(c1 - c0, w1 - w0, step);
  return {
    ms: Math.max(0, reading.ms - (Number.isFinite(gc) ? gc : 0)),
    bytes: optionShadowStageAllocatedBytes(used0, used1, r?.statistics ?? null),
    descheduled: reading.descheduled,
  };
}

/** Runs `fn` once (more on a coarse CPU clock when a reading was descheduled) and measures it (see TailSample). */
export function measureOnce(fn: () => unknown): TailSample {
  const step = cpuClockStepMs();
  let best = measureAttempt(fn, step);
  for (let i = 1; i < RETRIES && best.descheduled; i++) {
    const next = measureAttempt(fn, step);
    if (!next.descheduled || next.ms < best.ms) best = next;
  }
  return { ms: best.ms, bytes: best.bytes };
}

export interface TailCost {
  /** Per node, the fastest reading of each arm over the rounds (for display). */
  off: TailSample[];
  on: TailSample[];
  /** Every round's readings, per node: the figures are taken per round and their median is judged. */
  rounds: Array<{ off: TailSample[]; on: TailSample[] }>;
}

/**
 * Per node, in the live order and PAIRED: `off(node)` then at once `on(node)`, each measured once, after `warmup`
 * untimed passes of both over the first nodes (the JIT); `rounds` such passes over every node. The bars are judged on
 * each node's MEDIAN reading over the rounds (tailCostGaps, perNodeMedian; until 2026-12-10 the median of the per-round
 * figures): a stolen slice disturbs one reading of one round, a slow path slows every reading of its node, so the
 * figures are the code's own (2026-12-02 ruling: a bar is never loosened for runner noise; the measurement is made
 * robust instead).
 */
export function measureTailCost<N>(
  nodes: readonly N[],
  off: (n: N) => unknown,
  on: (n: N) => unknown,
  { warmup = 12, rounds = 5 }: { warmup?: number; rounds?: number } = {}
): TailCost {
  for (const n of nodes.slice(0, warmup)) {
    off(n);
    on(n);
  }
  const res: TailCost = { off: [], on: [], rounds: [] };
  for (let r = 0; r < rounds; r++) {
    const round = { off: [] as TailSample[], on: [] as TailSample[] };
    nodes.forEach((n, i) => {
      const a = measureOnce(() => off(n));
      const b = measureOnce(() => on(n));
      round.off[i] = a;
      round.on[i] = b;
      res.off[i] =
        r === 0
          ? a
          : { ms: Math.min(res.off[i]!.ms, a.ms), bytes: Math.min(res.off[i]!.bytes, a.bytes) };
      res.on[i] =
        r === 0
          ? b
          : { ms: Math.min(res.on[i]!.ms, b.ms), bytes: Math.min(res.on[i]!.bytes, b.bytes) };
    });
    res.rounds.push(round);
  }
  return res;
}

/** The mean of the slowest max(3, 1%) values (the tail, robust to one stray reading). */
export function tailMean(values: readonly number[]): number {
  const v = [...values].sort((a, b) => b - a);
  const k = Math.min(v.length, Math.max(3, Math.ceil(v.length / 100)));
  let s = 0;
  for (let i = 0; i < k; i++) s += v[i]!;
  return k ? s / k : 0;
}

export interface TailBars {
  /** tailMean(on) / tailMean(off) at most this. */
  tail: number;
  /** max(on) / max(off) at most this. */
  max: number;
  /** mean bytes on / mean bytes off at most this. */
  alloc: number;
  /** tailMean(bytes on) / tailMean(bytes off) at most this (a burst on a few nodes hides in the mean). */
  allocTail: number;
}

/** The four figures of one set of paired readings. */
function figuresOf(off: TailSample[], on: TailSample[]) {
  const offMs = off.map((s) => s.ms);
  const onMs = on.map((s) => s.ms);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  return {
    tail: tailMean(onMs) / Math.max(1e-6, tailMean(offMs)),
    max: Math.max(...onMs) / Math.max(1e-6, Math.max(...offMs)),
    alloc: mean(on.map((s) => s.bytes)) / Math.max(1, mean(off.map((s) => s.bytes))),
    allocTail: tailMean(on.map((s) => s.bytes)) / Math.max(1, tailMean(off.map((s) => s.bytes))),
  };
}

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2;
};

/**
 * Per node, the median of its readings over the rounds, for each arm and each of ms and bytes.
 *
 * A NOISE SPIKE IS ONE READING; A SLOW NODE IS EVERY READING (2026-12-10, Server Engine shard, "tail 2.04 > 2" on a
 * pull request that touched no engine code). The tail figure is the mean of the slowest three readings of 180, so a
 * per-round figure is decided by whatever three readings a shared runner disturbed most in that round: with 360
 * decides a round, one stolen time slice or interrupt landing in the "on" arm is enough to move it, and the median of
 * five such figures moves as soon as three rounds are disturbed anywhere. Taking each node's median over the rounds
 * first removes a disturbance unless it hits the SAME node in most rounds, which noise does not do and a real slow
 * path always does (it is slow every time the node is decided). So an option that is slow on 1% of nodes still
 * breaks the tail bar, a uniform slowdown still breaks it by its full size, and the runner's noise does not.
 * tailCost.test.ts pins both directions on synthetic readings; the staged-option law's mutation checks pin them on
 * real decides.
 */
export function perNodeMedian(rounds: ReadonlyArray<{ off: TailSample[]; on: TailSample[] }>): {
  off: TailSample[];
  on: TailSample[];
} {
  const arm = (pick: (r: { off: TailSample[]; on: TailSample[] }) => TailSample[]): TailSample[] => {
    const n = Math.min(...rounds.map((r) => pick(r).length));
    return Array.from({ length: n }, (_, i) => ({
      ms: median(rounds.map((r) => pick(r)[i]!.ms)),
      bytes: median(rounds.map((r) => pick(r)[i]!.bytes)),
    }));
  };
  return { off: arm((r) => r.off), on: arm((r) => r.on) };
}

/**
 * The figures and the bars they break. With three or more rounds the figures are those of each node's median reading
 * over the rounds (perNodeMedian: a reading disturbed in one round does not count, a node slow in every round does);
 * with fewer, the median over the rounds of each per-round figure; one set of readings when `rounds` is absent.
 * `tailSpread` is the spread over the rounds (max - min) of the per-round tail figure, for display. Pure.
 */
export function tailCostGaps(
  m: TailCost,
  bars: TailBars
): {
  tail: number;
  max: number;
  alloc: number;
  allocTail: number;
  tailSpread: number;
  gaps: string[];
} {
  const per =
    m.rounds && m.rounds.length > 0
      ? m.rounds.map((r) => figuresOf(r.off, r.on))
      : [figuresOf(m.off, m.on)];
  const judged =
    m.rounds && m.rounds.length >= 3
      ? (() => {
          const nodeMedian = perNodeMedian(m.rounds);
          return figuresOf(nodeMedian.off, nodeMedian.on);
        })()
      : {
          tail: median(per.map((f) => f.tail)),
          max: median(per.map((f) => f.max)),
          alloc: median(per.map((f) => f.alloc)),
          allocTail: median(per.map((f) => f.allocTail)),
        };
  const { tail, max, alloc, allocTail } = judged;
  const tails = per.map((f) => f.tail);
  const tailSpread = Math.max(...tails) - Math.min(...tails);
  const gaps: string[] = [];
  if (!(tail <= bars.tail)) gaps.push(`tail ${tail.toFixed(2)} > ${bars.tail}`);
  if (!(max <= bars.max)) gaps.push(`max ${max.toFixed(2)} > ${bars.max}`);
  if (!(alloc <= bars.alloc)) gaps.push(`allocation ${alloc.toFixed(2)} > ${bars.alloc}`);
  if (!(allocTail <= bars.allocTail))
    gaps.push(`allocation tail ${allocTail.toFixed(2)} > ${bars.allocTail}`);
  return { tail, max, alloc, allocTail, tailSpread, gaps };
}
