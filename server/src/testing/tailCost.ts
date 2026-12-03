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

/** Runs `fn` once and measures it (see TailSample). */
export function measureOnce(fn: () => unknown): TailSample {
  const Profiler = (v8 as unknown as { GCProfiler: new () => { start(): void; stop(): unknown } })
    .GCProfiler;
  const used0 = v8.getHeapStatistics().used_heap_size;
  const p = new Profiler();
  p.start();
  const c0 = cpuMs();
  fn();
  const c1 = cpuMs();
  const r = p.stop() as { statistics?: Parameters<typeof optionShadowStageMajorGcMs>[0] };
  const used1 = v8.getHeapStatistics().used_heap_size;
  const gc = optionShadowStageMajorGcMs(r?.statistics ?? null);
  return {
    ms: Math.max(0, c1 - c0 - (Number.isFinite(gc) ? gc : 0)),
    bytes: optionShadowStageAllocatedBytes(used0, used1, r?.statistics ?? null),
  };
}

export interface TailCost {
  off: TailSample[];
  on: TailSample[];
}

/**
 * Per node, in the live order: `off(node)` then `on(node)`, each measured once, after `warmup` untimed passes of both
 * over the first nodes (the JIT). The fastest of `rounds` such passes is kept per node and arm (a stolen slice or a
 * cache line can only make a pass slower).
 */
export function measureTailCost<N>(
  nodes: readonly N[],
  off: (n: N) => unknown,
  on: (n: N) => unknown,
  { warmup = 12, rounds = 2 }: { warmup?: number; rounds?: number } = {}
): TailCost {
  for (const n of nodes.slice(0, warmup)) {
    off(n);
    on(n);
  }
  const res: TailCost = { off: [], on: [] };
  for (let r = 0; r < rounds; r++)
    nodes.forEach((n, i) => {
      const a = measureOnce(() => off(n));
      const b = measureOnce(() => on(n));
      res.off[i] =
        r === 0
          ? a
          : { ms: Math.min(res.off[i]!.ms, a.ms), bytes: Math.min(res.off[i]!.bytes, a.bytes) };
      res.on[i] =
        r === 0
          ? b
          : { ms: Math.min(res.on[i]!.ms, b.ms), bytes: Math.min(res.on[i]!.bytes, b.bytes) };
    });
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

/** The figures and the bars they break (empty when the option's tail and allocation are within them). Pure. */
export function tailCostGaps(
  m: TailCost,
  bars: TailBars
): { tail: number; max: number; alloc: number; allocTail: number; gaps: string[] } {
  const offMs = m.off.map((s) => s.ms);
  const onMs = m.on.map((s) => s.ms);
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
  const tail = tailMean(onMs) / Math.max(1e-6, tailMean(offMs));
  const max = Math.max(...onMs) / Math.max(1e-6, Math.max(...offMs));
  const alloc = mean(m.on.map((s) => s.bytes)) / Math.max(1, mean(m.off.map((s) => s.bytes)));
  const allocTail =
    tailMean(m.on.map((s) => s.bytes)) / Math.max(1, tailMean(m.off.map((s) => s.bytes)));
  const gaps: string[] = [];
  if (!(tail <= bars.tail)) gaps.push(`tail ${tail.toFixed(2)} > ${bars.tail}`);
  if (!(max <= bars.max)) gaps.push(`max ${max.toFixed(2)} > ${bars.max}`);
  if (!(alloc <= bars.alloc)) gaps.push(`allocation ${alloc.toFixed(2)} > ${bars.alloc}`);
  if (!(allocTail <= bars.allocTail))
    gaps.push(`allocation tail ${allocTail.toFixed(2)} > ${bars.allocTail}`);
  return { tail, max, alloc, allocTail, gaps };
}
