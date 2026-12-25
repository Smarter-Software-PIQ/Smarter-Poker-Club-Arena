// ---------------------------------------------------------------------------
// A COST IS MEASURED AGAINST OTHER WORK ON THE SAME MACHINE, NEVER AGAINST A
// NUMBER OF MILLISECONDS.
//
// WHY THIS FILE EXISTS (2026-11-24, PR #11910, run 45375939160).
//
// "Server Engine shard 4/4" went red on unchanged code:
//
//   FAIL src/engine/HoldemHotpathLatencyBitIdentical.law.test.ts
//   AssertionError: expected 29.081768999999895 to be less than 25
//
// and passed on a rerun. The work it timed takes about 1.6 ms. A hosted runner
// that shares its cores took the thread away for 27 ms in the middle of one
// timed window, and an absolute ceiling cannot tell that from a regression.
// The same shards gate every merge, and the engine prequalification runs them
// on the exact commit of every release candidate, so one stolen time slice
// costs a merge or a three-hour release cycle with nothing wrong in the code.
//
// THE FORM THAT DOES NOT DEPEND ON THE RUNNER. Time the subject and a
// reference that does comparable work, in the same process, in alternating
// rounds, and keep the fastest round of each. A stall can only make a round
// slower, so the minimum of several rounds is the code's own cost; a slow or
// busy machine slows both sides alike, so their quotient stays put. A real
// regression slows every round of the subject and none of the reference, so
// the quotient moves by the size of the regression. Assert the quotient.
//
// theServerSuiteAssertsNoTightWallClockBound.law.test.ts keeps the absolute
// form from coming back.
// ---------------------------------------------------------------------------
import { performance } from 'node:perf_hooks';

export interface RelativeCost {
  /** The fastest timed round of the subject, in milliseconds. */
  subjectMs: number;
  /** The fastest timed round of the reference, in milliseconds. */
  referenceMs: number;
  /** subjectMs / referenceMs: the only figure a test may hold a bound on. */
  ratio: number;
  /** How many timed rounds each side ran. */
  rounds: number;
  /** How many blocks of rounds were timed (1 unless `settle` was asked for). */
  blocks: number;
  /**
   * With `settle`: whether both minima had stopped improving when the measurement ended. False at the cap: the
   * caller must FAIL then (the quotient of unsettled minima is not a result). Without `settle`: always false.
   */
  settled: boolean;
}

export interface RelativeCostOptions {
  /** Untimed rounds of each side first, so the JIT has compiled both. Default 3. */
  warmupRounds?: number;
  /** Timed, alternating rounds of each side. Default 15. */
  rounds?: number;
  /** The clock, in milliseconds. Injected by this file's own test only. */
  now?: () => number;
  /**
   * MEASURE UNTIL BOTH MINIMA HAVE STOPPED IMPROVING (2026-12-24).
   *
   * WHY. The fastest of N rounds is the code's own cost only once a round has run undisturbed. On 2026-12-24 a law
   * with a 1.10 limit and a true quotient of 1.00 (0.98 to 1.03 in 12 runs alone) failed the merge check of two
   * unrelated pull requests at 1.1017: its 41 rounds read the reference at 21.7 ms and the subject at 23.9 ms, and
   * the next test of the same file, seconds later, read the same reference at 15.9 ms. The whole first block had run
   * beside other files and half-compiled code, so NEITHER minimum was a floor yet, and the quotient of two unsettled
   * minima is a reading of the runner. A tight limit cannot be held on one block.
   *
   * WHAT IT DOES. After the first block of `rounds`, further blocks of `rounds` are timed, the minima carried over,
   * until a whole block improves neither minimum by more than `tolerance` (default 1%), or `maxBlocks` (default 8)
   * have run, or `maxMs` (default 60 s) of clock have passed at the end of a block. THE STOP RULE READS EACH SIDE'S
   * OWN MINIMUM ONLY, never the quotient and never a limit: it cannot keep going until a test passes. It drops no
   * round. A minimum can only fall towards its floor, and a real regression raises the subject's floor in every
   * round of every block, so the quotient still moves by the size of the regression. At a cap without settling the
   * result says `settled: false` and the caller fails. Off by default: every other caller measures as before.
   */
  settle?: boolean | { maxBlocks?: number; tolerance?: number; maxMs?: number };
}

/**
 * The `settle` of a law whose true quotient sits within a fifth of its limit (2026-12-24: every such law read one block
 * before, and two of them refused a merge check or a switch preflight on unchanged code).
 */
export const SETTLE_NEAR_LIMIT = Object.freeze({ tolerance: 0.02, maxBlocks: 20, maxMs: 120_000 });

/** One line a law prints with its settled reading, so a failure and a near miss both show their figures. */
export function settledCostLine(name: string, cost: RelativeCost): string {
  return `[${name}] settled ${cost.settled} after ${cost.blocks} blocks: ratio ${cost.ratio.toFixed(3)} (${cost.subjectMs.toFixed(2)} / ${cost.referenceMs.toFixed(2)} ms)`;
}

/** What a law says when its measurement has not settled at the cap: a failure, never a pass. */
export function unsettledCostMessage(cost: RelativeCost): string {
  return (
    `not settled after ${cost.blocks} blocks (the cap): the minima were still falling (subject ${cost.subjectMs.toFixed(2)} ms, ` +
    `reference ${cost.referenceMs.toFixed(2)} ms), so their quotient ${cost.ratio.toFixed(3)} is a reading of the machine, not of ` +
    `the code. Not a pass: run the file again alone.`
  );
}

/**
 * The fastest of `rounds` alternating timed runs of `subject` and of
 * `reference`, after `warmupRounds` untimed runs of each, and their quotient.
 * Both callbacks must do the same work on every call.
 */
export function measureRelativeCost(
  subject: () => unknown,
  reference: () => unknown,
  options: RelativeCostOptions = {}
): RelativeCost {
  const warmupRounds = options.warmupRounds ?? 3;
  const rounds = options.rounds ?? 15;
  const now = options.now ?? (() => performance.now());
  if (!Number.isInteger(rounds) || rounds < 3)
    throw new Error(`measureRelativeCost needs at least 3 timed rounds, got ${rounds}`);
  if (!Number.isInteger(warmupRounds) || warmupRounds < 1)
    throw new Error(`measureRelativeCost needs at least 1 warm-up round, got ${warmupRounds}`);
  for (let i = 0; i < warmupRounds; i++) {
    reference();
    subject();
  }
  const settle = options.settle === true ? {} : options.settle || null;
  const maxBlocks = settle ? (settle.maxBlocks ?? 8) : 1;
  const tolerance = settle?.tolerance ?? 0.01;
  const maxMs = settle?.maxMs ?? 60_000;
  if (settle && (!Number.isInteger(maxBlocks) || maxBlocks < 2))
    throw new Error(`measureRelativeCost needs at least 2 blocks to settle, got ${maxBlocks}`);
  if (!(tolerance >= 0 && tolerance < 0.5))
    throw new Error(
      `measureRelativeCost: the settle tolerance is a fraction under 0.5, got ${tolerance}`
    );
  let subjectMs = Number.POSITIVE_INFINITY;
  let referenceMs = Number.POSITIVE_INFINITY;
  let blocks = 0;
  let settled = false;
  // read only when settling: a caller's injected clock sees exactly the reads it saw before
  const startedAt = settle ? now() : 0;
  while (blocks < maxBlocks && !settled) {
    const subjectBefore = subjectMs;
    const referenceBefore = referenceMs;
    for (let i = 0; i < rounds; i++) {
      const r0 = now();
      reference();
      const r1 = now();
      subject();
      const r2 = now();
      if (r1 - r0 < referenceMs) referenceMs = r1 - r0;
      if (r2 - r1 < subjectMs) subjectMs = r2 - r1;
    }
    blocks++;
    // settled: a whole block (never the first) found neither side measurably faster than the blocks before it
    settled =
      settle !== null &&
      blocks > 1 &&
      subjectMs >= subjectBefore * (1 - tolerance) &&
      referenceMs >= referenceBefore * (1 - tolerance);
    if (settle && now() - startedAt >= maxMs) break;
  }
  if (!(referenceMs > 0))
    throw new Error(
      'measureRelativeCost: the reference finished inside the clock resolution; give it more work'
    );
  return {
    subjectMs,
    referenceMs,
    ratio: subjectMs / referenceMs,
    rounds: rounds * blocks,
    blocks,
    settled,
  };
}
