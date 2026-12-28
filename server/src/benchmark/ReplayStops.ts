/**
 * WHEN A REPLAY MUST NOT END AS A RESULT (2026-12-28, lead-28; the two stops ops29 put into every grade job, after
 * deadbtn's reading of them). The repository's two replay drivers wrote their output, said "done" and left with exit 0
 * in three cases where the numbers mean nothing:
 *   a. THE PRIZE STEP NEVER ANSWERED. Decisions were replayed on the complete context live recorded, and not one got an
 *      answer of the prize arbiter. A state without its pots looks like this, and so do pots made before the seats have
 *      their ids: every refusal then reads "invalid_input" and nothing else says so.
 *   b. A RECORDED CONTEXT THAT IS NOT WHOLE. A `tc` still pointing at another decision's block (`r`, not resolved), of
 *      another version, or with neither a block nor the writer's own mark that it was left out, was replayed on the
 *      captured stage alone. It is refused when the job is loaded, before anything runs. What the writer leaves out at
 *      its standard value (nobody sitting out, status complete) cannot be told from a lost field: that is its format.
 *   c. AN ERROR. A decision that could not be replayed is not "no change".
 * A stopped run leaves with exit 70 and never prints its "done" line: the guard scripts read that line and not the code.
 * Its lines stay on disk so the cause can be read.
 */
import type { ReplayTournamentContextUsed } from './ReplayLiveDecisionInputs.js';

export const REPLAY_STOP_EXIT = 70;

/** What is wrong with a node's recorded tournament context, or null. A node without one is not a fault: it is counted. */
export function recordedContextFault(record: { tc?: unknown } | null | undefined): string | null {
  const tc = record?.tc;
  if (tc === undefined || tc === null) return null;
  if (typeof tc !== 'object' || Array.isArray(tc)) return 'tc is not a record';
  const { v, k, r, x } = tc as { v?: unknown; k?: unknown; r?: unknown; x?: unknown };
  if (v !== 1) return 'tc has no known version (v)';
  if (k !== undefined)
    return k !== null && typeof k === 'object' && !Array.isArray(k) ? null : 'tc.k is not a block';
  if (r !== undefined)
    return 'tc.r is not resolved (resolveHorseTournamentContextRecords puts the block in)';
  return x === 1 ? null : 'tc has no block (k) and no mark that it was left out (x)';
}

/** The first fault of a job's recorded contexts, or null: read it before the first decision is replayed. */
export function jobContextFault(job: {
  hands: ReadonlyArray<{
    hand: { handId: string };
    nodes: ReadonlyArray<{ ord: number; record?: { tc?: unknown } | null }>;
  }>;
}): string | null {
  for (const { hand, nodes } of job.hands)
    for (const n of nodes) {
      const fault = recordedContextFault(n.record);
      if (fault) return `hand ${hand.handId} action ${n.ord}: ${fault}`;
    }
  return null;
}

/** Counts what a run did and says at its end whether it may be read as a result. */
export class ReplayStops {
  private asked = 0;
  private answered = 0;
  private errors = 0;
  private readonly refusals = new Map<string, number>();

  /** One arm of one decision: the context it read (none on a cash decision), its status, every receipt it fired. */
  decided(
    used: ReplayTournamentContextUsed | undefined,
    contextStatus: unknown,
    receipts: readonly string[]
  ): void {
    if (used === undefined) return;
    for (const key of receipts)
      if (key.startsWith('phase7_unavailable_'))
        this.refusals.set(key.slice(19), (this.refusals.get(key.slice(19)) ?? 0) + 1);
    if (used !== 'recorded' || contextStatus !== 'complete') return;
    this.asked += 1;
    if (receipts.includes('phase7_tournament_utility')) this.answered += 1;
  }

  /** One output line of the memory-on replay, looked at as it is written. */
  line(line: {
    error?: string;
    tournamentContextUsed?: ReplayTournamentContextUsed;
    tournamentContextStatus?: string;
    arms?: Record<string, { receipts: readonly string[] }>;
  }): void {
    if (line.error) this.error();
    for (const arm of Object.values(line.arms ?? {}))
      this.decided(line.tournamentContextUsed, line.tournamentContextStatus, arm.receipts);
  }

  error(): void {
    this.errors += 1;
  }

  /** The run's prize step in one line, for its log. */
  statement(): string {
    const why = [...this.refusals].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`);
    return `prize step: ${this.answered} answers on ${this.asked} complete recorded contexts${why.length ? `; refused: ${why.join(', ')}` : ''}`;
  }

  /** Why this run is not a result, or null. */
  fault(): string | null {
    if (this.errors > 0)
      return `${this.errors} errors: a decision that could not be replayed is never read as "no change"`;
    const noPots = this.refusals.get('state_contract') ?? 0;
    if (noPots > 0) return `${noPots} tournament decisions reached the prize step without its pots`;
    if (this.asked > 0 && this.answered === 0)
      return `${this.asked} complete recorded contexts and not one answer of the prize step`;
    return null;
  }
}
