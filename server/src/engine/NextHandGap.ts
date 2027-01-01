/**
 * NEXT-HAND GAP - what the felt actually waited between one hand's completion
 * and the next hand's deal, as a number on /health.
 *
 * Dan 2026-09-07: "LOTS OF HANDS ARE NOT STARTING THE NEXT HAND 2 SECONDS
 * AFTER THE HAND IS COMPLETED ... SOME UP TO 10 SECONDS+." Nothing in the
 * process measured that gap; it was inferred from hand_history timestamps by
 * hand, and from a one-second poll of /health's loopPhase strings, neither of
 * which an alert can read. This is the measurement: every engine records the
 * wall-clock distance from the end of its completion hold (the hand IS
 * completed - Dan 2026-08-21) to the instant it hands the roster to dealHand,
 * and how that distance split across loop phases. The fleet-wide window is
 * summarised on /health as `nextHandGap`.
 *
 * The number to watch is `over`: gaps that exceeded the rest by more than the
 * slack. The rest itself (HAND_COMPLETION.NEXT_HAND_REST_MS) is Dan's number
 * and a gap equal to it is the design; a gap well past it means the
 * bookkeeping did not fit inside the rest and the felt waited on a database.
 * The rebuy pause is excluded from the sample on purpose: it is a beat Dan
 * asked for, five seconds long, and counting it would page about a feature.
 */

export type NextHandGapMode = 'cash' | 'tournament';

export interface NextHandGapSample {
  readonly tableId: string;
  /** Game mode; defaults to 'cash' when omitted by legacy callers/tests. */
  readonly mode?: NextHandGapMode;
  /** ms from completion to the deal. */
  readonly gapMs: number;
  /** ms spent in each loop phase between completion and the deal. */
  readonly phases: Readonly<Record<string, number>>;
  /** True when the gap contained a rebuy pause; such samples are kept but reported separately. */
  readonly rebuyPaused: boolean;
  /** True when the gap contained intentional cluster/Lightning dealing halt dwell. */
  readonly clusterHalted?: boolean;
  readonly at: number;
}

export interface NextHandGapModeSnapshot {
  samples: number;
  p50Ms: number | null;
  p90Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  over: number;
  withRebuyPause: number;
  withClusterHalt: number;
  phaseP50Ms: Record<string, number>;
  phaseP90Ms: Record<string, number>;
  phaseP95Ms: Record<string, number>;
}

export interface NextHandGapSnapshot {
  samples: number;
  restMs: number;
  p50Ms: number | null;
  p90Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  /** Samples (without a rebuy pause or cluster halt) whose gap exceeded restMs + slackMs. */
  over: number;
  slackMs: number;
  withRebuyPause: number;
  /** Samples containing intentional cluster/Lightning halt dwell, excluded from live over/maxMs. */
  withClusterHalt: number;
  /** p50 of each phase's share, over the samples that visited it. */
  phaseP50Ms: Record<string, number>;
  /** p90 by phase; percentiles from different samples must not be added. */
  phaseP90Ms: Record<string, number>;
  /** p95 by phase; percentiles from different samples must not be added. */
  phaseP95Ms: Record<string, number>;
  /** Mode-split breakdown so tournament and cash lag cannot mask each other. */
  byMode: Record<NextHandGapMode, NextHandGapModeSnapshot>;
  /** Five slowest live (non-rebuy, non-cluster-halt) gaps over the threshold, with their own phase timings. */
  slowest: NextHandGapSample[];
  windowMs: number;
}

const WINDOW_MS = 10 * 60_000;
const MAX_SAMPLES = 10_000;
/** How far past the rest a gap may run before it counts as over. */
export const NEXT_HAND_GAP_SLACK_MS = 500;
/** Loop phases representing intentional cluster/Lightning dealing halts, not live hand-gap lag. */
export const CLUSTER_HALT_GAP_PHASES: ReadonlySet<string> = new Set([
  'cluster_dealing_halted',
  'recover_busted_horses_halted',
]);

export function isClusterHaltedSample(
  sample: Pick<NextHandGapSample, 'phases' | 'clusterHalted'>
): boolean {
  if (sample.clusterHalted === true) return true;
  for (const phase of Object.keys(sample.phases)) {
    if (CLUSTER_HALT_GAP_PHASES.has(phase)) return true;
  }
  return false;
}

function percentile(sorted: Float64Array, p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[i]!;
}

/** The samples of one mode, or of both, as they are counted. */
interface GapTally {
  samples: number;
  withClusterHalt: number;
  withRebuyPause: number;
  gaps: number[];
  phases: Map<string, number[]>;
}

const emptyTally = (): GapTally => ({
  samples: 0,
  withClusterHalt: 0,
  withRebuyPause: 0,
  gaps: [],
  phases: new Map(),
});

/** Ascending, in native numeric order: a comparator called per pair was most of what /health cost. */
function ascending(...parts: ReadonlyArray<readonly number[] | undefined>): Float64Array {
  const out = new Float64Array(parts.reduce((n, part) => n + (part?.length ?? 0), 0));
  let at = 0;
  for (const part of parts) {
    if (!part) continue;
    out.set(part, at);
    at += part.length;
  }
  return out.sort();
}

/** One mode, or both together: each tally was filled once, in one walk of the window. */
function summarizeTallies(
  tallies: readonly GapTally[],
  phaseOrder: Iterable<string>,
  restMs: number
): NextHandGapModeSnapshot {
  const gaps = ascending(...tallies.map((t) => t.gaps));
  const phaseP50Ms: Record<string, number> = {};
  const phaseP90Ms: Record<string, number> = {};
  const phaseP95Ms: Record<string, number> = {};
  for (const phase of phaseOrder) {
    const sorted = ascending(...tallies.map((t) => t.phases.get(phase)));
    if (sorted.length === 0) continue;
    phaseP50Ms[phase] = Math.round(percentile(sorted, 0.5) ?? 0);
    phaseP90Ms[phase] = Math.round(percentile(sorted, 0.9) ?? 0);
    phaseP95Ms[phase] = Math.round(percentile(sorted, 0.95) ?? 0);
  }
  let over = 0;
  for (let i = gaps.length - 1; i >= 0 && gaps[i]! > restMs + NEXT_HAND_GAP_SLACK_MS; i--) over++;
  return {
    samples: tallies.reduce((n, t) => n + t.samples, 0),
    p50Ms: percentile(gaps, 0.5),
    p90Ms: percentile(gaps, 0.9),
    p95Ms: percentile(gaps, 0.95),
    maxMs: gaps.length ? gaps[gaps.length - 1]! : null,
    over,
    withRebuyPause: tallies.reduce((n, t) => n + t.withRebuyPause, 0),
    withClusterHalt: tallies.reduce((n, t) => n + t.withClusterHalt, 0),
    phaseP50Ms,
    phaseP90Ms,
    phaseP95Ms,
  };
}

export class NextHandGapRecorder {
  private samples: NextHandGapSample[] = [];
  private mutationGen = 0;
  private cachedSnapshot: {
    gen: number;
    nowMs: number;
    secondBucket: number;
    value: NextHandGapSnapshot;
  } | null = null;

  constructor(private readonly restMs: number) {}

  record(sample: NextHandGapSample): void {
    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES)
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    this.mutationGen++;
  }

  private static cloneSnapshot(src: NextHandGapSnapshot): NextHandGapSnapshot {
    return {
      ...src,
      phaseP50Ms: { ...src.phaseP50Ms },
      phaseP90Ms: { ...src.phaseP90Ms },
      phaseP95Ms: { ...src.phaseP95Ms },
      byMode: {
        cash: {
          ...src.byMode.cash,
          phaseP50Ms: { ...src.byMode.cash.phaseP50Ms },
          phaseP90Ms: { ...src.byMode.cash.phaseP90Ms },
          phaseP95Ms: { ...src.byMode.cash.phaseP95Ms },
        },
        tournament: {
          ...src.byMode.tournament,
          phaseP50Ms: { ...src.byMode.tournament.phaseP50Ms },
          phaseP90Ms: { ...src.byMode.tournament.phaseP90Ms },
          phaseP95Ms: { ...src.byMode.tournament.phaseP95Ms },
        },
      },
      slowest: src.slowest.map((s) => ({ ...s, phases: { ...s.phases } })),
    };
  }

  snapshot(now: number = Date.now()): NextHandGapSnapshot {
    const secondBucket = Math.floor(now / 1000);
    if (
      this.cachedSnapshot !== null &&
      this.cachedSnapshot.gen === this.mutationGen &&
      now >= this.cachedSnapshot.nowMs &&
      secondBucket === this.cachedSnapshot.secondBucket
    ) {
      return NextHandGapRecorder.cloneSnapshot(this.cachedSnapshot.value);
    }
    const cutoff = now - WINDOW_MS;
    this.samples = this.samples.filter((s) => s.at >= cutoff);
    const tallies = { cash: emptyTally(), tournament: emptyTally() };
    const phaseOrder = new Set<string>();
    const overSlack: NextHandGapSample[] = [];
    for (const s of this.samples) {
      const tally = s.mode === 'tournament' ? tallies.tournament : tallies.cash;
      tally.samples++;
      if (isClusterHaltedSample(s)) {
        tally.withClusterHalt++;
        continue;
      }
      if (s.rebuyPaused) {
        tally.withRebuyPause++;
        continue;
      }
      tally.gaps.push(s.gapMs);
      if (s.gapMs > this.restMs + NEXT_HAND_GAP_SLACK_MS) overSlack.push(s);
      for (const phase of Object.keys(s.phases)) {
        let times = tally.phases.get(phase);
        if (times === undefined) {
          phaseOrder.add(phase);
          tally.phases.set(phase, (times = []));
        }
        times.push(s.phases[phase]!);
      }
    }
    const cash = summarizeTallies([tallies.cash], phaseOrder, this.restMs);
    const tournament = summarizeTallies([tallies.tournament], phaseOrder, this.restMs);
    const all = summarizeTallies([tallies.cash, tallies.tournament], phaseOrder, this.restMs);
    const computed: NextHandGapSnapshot = {
      samples: all.samples,
      restMs: this.restMs,
      p50Ms: all.p50Ms,
      p90Ms: all.p90Ms,
      p95Ms: all.p95Ms,
      maxMs: all.maxMs,
      over: all.over,
      slackMs: NEXT_HAND_GAP_SLACK_MS,
      withRebuyPause: all.withRebuyPause,
      withClusterHalt: all.withClusterHalt,
      phaseP50Ms: all.phaseP50Ms,
      phaseP90Ms: all.phaseP90Ms,
      phaseP95Ms: all.phaseP95Ms,
      byMode: { cash, tournament },
      slowest: overSlack
        .sort((a, b) => b.gapMs - a.gapMs)
        .slice(0, 5)
        .map((s) => ({ ...s, phases: { ...s.phases } })),
      windowMs: WINDOW_MS,
    };
    this.cachedSnapshot = {
      gen: this.mutationGen,
      nowMs: now,
      secondBucket,
      value: computed,
    };
    return NextHandGapRecorder.cloneSnapshot(computed);
  }
}
