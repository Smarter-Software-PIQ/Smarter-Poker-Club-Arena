/**
 * WORK IS COUNTED, NOT TIMED (2026-12-25, PLO lead-26 worker seat37).
 *
 * A ratio of two wall times is steadier than a number of milliseconds (relativeCost.ts), but it is still time. On a
 * machine at load 60 to 79 the cost law of aTournamentBreakKeepsTheHorsesMemory read 1.62 (limit 1.25) and failed, then
 * read 0.97 and passed, on the same code. A law that fails because the machine is busy blocks every push and says
 * nothing about the code (docs/horse-root-causes.d/a-cost-law-failed-on-a-busy-machine.md).
 *
 * A work counter runs a synchronous function once and returns what it executed. The counts are the same on an idle and on a
 * busy machine:
 *  - calls: how often each function of our own source was entered, by name and file;
 *  - blocks: the summed execution counts of every function and block V8 reports (precise coverage): a loop counts
 *    each turn of its body, a helper each time it is called;
 *  - reads: property reads on the values wrapped by countReads, at any depth: a native call that walks the input
 *    (JSON.stringify, structuredClone of a wrapped value) is seen here though it is one block above.
 * NOT seen: a native call that touches none of the wrapped input (a hash of a constant). Time is for a grade or a
 * printed line, never for a law's verdict.
 */
import { Session } from 'node:inspector';

export interface CountedWork {
  readonly calls: ReadonlyMap<string, number>;
  readonly blocks: number;
}

interface CoverageRange {
  readonly count: number;
}
interface ScriptCoverage {
  readonly url: string;
  readonly functions: readonly {
    readonly functionName: string;
    readonly ranges: readonly CoverageRange[];
    readonly isBlockCoverage: boolean;
  }[];
}

export interface WorkCounter {
  /** What `work` executed in our own source, run once. */
  count(work: () => unknown): CountedWork;
  stop(): void;
}

/**
 * Starts counting. Call it in beforeAll, before anything in the test file calls the code under test. The order is the
 * point: V8 puts block counters into a function when it compiles it, at its first call, so a function that ran before
 * reports its calls and none of its blocks, and a loop added to it would not be seen. A fresh import does not help: V8
 * hands the same source its earlier compilation. count() throws when a function it entered has no block counters.
 * Files whose path ends with one of `ignore` are left out.
 */
export function startWorkCounter(ignore: readonly string[] = []): WorkCounter {
  const session = new Session();
  session.connect();
  const post = (method: string, params?: object): unknown => {
    let failure: Error | null = null;
    let result: unknown;
    // The in-process inspector answers synchronously.
    session.post(method, params, (error: Error | null, value: unknown) => {
      failure = error;
      result = value;
    });
    if (failure) throw failure as Error;
    return result;
  };
  post('Profiler.enable');
  post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const count = (work: () => unknown): CountedWork => {
    post('Profiler.takePreciseCoverage'); // the counters start at zero here
    work();
    const taken = post('Profiler.takePreciseCoverage') as { result: ScriptCoverage[] };
    const calls = new Map<string, number>();
    let blocks = 0;
    for (const script of taken.result) {
      const file = script.url.replace(/[?#].*$/, '');
      if (!file.startsWith('file://') || file.includes('/node_modules/')) continue;
      if (file.endsWith('/testing/countedWork.ts') || ignore.some((end) => file.endsWith(end)))
        continue;
      for (const fn of script.functions) {
        const entered = fn.ranges[0]?.count ?? 0;
        if (entered === 0) continue;
        // the test runner's own accessor for an import (`get() { return x }`), not code of ours
        if (fn.functionName === 'get') continue;
        const name = `${fn.functionName || '(anonymous)'} ${file.slice(file.lastIndexOf('/') + 1)}`;
        if (!fn.isBlockCoverage)
          throw new Error(
            `${name} was compiled before counting began, so its blocks are not counted: call startWorkCounter in beforeAll, before anything calls it`
          );
        calls.set(name, (calls.get(name) ?? 0) + entered);
        for (const range of fn.ranges) blocks += range.count;
      }
    }
    return { calls, blocks };
  };
  const stop = (): void => {
    post('Profiler.stopPreciseCoverage');
    session.disconnect();
  };
  return { count, stop };
}

/** A view of `value` that counts every property read, membership test and key listing on it, at any depth. */
export function countReads<T extends object>(value: T): { view: T; reads: () => number } {
  let reads = 0;
  const seen = new WeakMap<object, object>();
  const wrap = <V>(v: V): V => {
    if (v === null || typeof v !== 'object') return v;
    const known = seen.get(v);
    if (known) return known as V;
    const view = new Proxy(v as object, {
      get(target, key, receiver) {
        reads++;
        return wrap(Reflect.get(target, key, receiver));
      },
      has(target, key) {
        reads++;
        return Reflect.has(target, key);
      },
      ownKeys(target) {
        reads++;
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, key) {
        reads++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    seen.set(v as object, view);
    return view as V;
  };
  return { view: wrap(value), reads: () => reads };
}
