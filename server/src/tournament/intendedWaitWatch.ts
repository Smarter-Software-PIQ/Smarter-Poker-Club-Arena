/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  AN INTENDED WAIT THAT OVERRUNS IS AN ALERT (2026-12-17)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The hand-gap watch ("Unintended Delay Between Hands", incident 7c5dcaa6)
 * skips every wait the engine owes the players on purpose: hand-for-hand on
 * the money bubble, and since #13500 the Mystery Bounty activation hold (when
 * a mystery bounty reaches the money every table waits for the last hand in
 * the air before the chests open). Skipping them is right. But it means a
 * real freeze inside one of those waits was never reported: a mystery hold
 * stuck for five minutes looked exactly as intended as one that took twenty
 * seconds, and the grader only looks at gaps under 60 seconds anyway.
 *
 * This watch judges the wait itself, from the manager that owns it, and
 * raises ClubArenaIntendedWaitOverran through the engine alert receiver (the
 * same path ClubArenaFleetSilent takes to engine_alerts and the Production
 * Alerts fleet). Two things make a wait overrun:
 *
 *  1. NO HAND LEFT TO WAIT FOR. Hand-for-hand and the mystery hold both wait
 *     for the tables still playing a hand. Once every table in the hold is
 *     parked, the barrier releases in the same tick (advanceHandForHandBarrier)
 *     or the activation sweep answers (a few database calls). A hold that is
 *     still closed UNCAUSED_WAIT_MAX_MS after the last table parked has
 *     nobody to wait for: that is a lost release, not a rule of the format.
 *
 *  2. LONGER THAN ANY HONEST WAIT. A table can wait honestly only as long as
 *     the slowest hand on another table takes. INTENDED_WAIT_MAX_MS is set
 *     from production (read-only, 2026-12-17):
 *       - 105 hand-for-hand / mystery hold intervals in the last 7 days,
 *         2,582 waits between hands inside them: p50 6 s, p90 34 s, p95 47 s,
 *         p99 145 s only because of the :55 tournament break (every wait over
 *         300 s fell on 14:54-14:56, 16:55, 19:54, 22:56 ... Chicago, i.e. a
 *         break overlapping the bubble, which this watch stands down for).
 *         Outside breaks the longest was 145 s (03020fd1, 2026-12-11 21:49
 *         Chicago); the next were 86, 85, 85 and 83 s.
 *       - Tournament hands with a human in them, last 3 days (2,997): p50
 *         36 s, p99 107 s, p99.9 142 s, longest 157 s; 14 longer than 120 s,
 *         none longer than 180 s.
 *     The owner's example was "over 2 minutes". Two minutes would have paged
 *     on real, honest waits (14 hands in three days ran past it, and the
 *     145 s wait above was one of them), so the bound is 180 s: above every
 *     honest wait and every hand measured, and a five-minute freeze still
 *     pages two minutes before it ends.
 *
 * It STANDS DOWN while another authority owns the tables (a tournament break,
 * an add-on break or drain, the stage end, a maintenance freeze, a seat move,
 * a successor drain): that wait is not this one, and each has its own budget.
 * When that authority lets go, the clock restarts from that moment.
 *
 * It only reports. It never releases a hold: releasing a mystery hold early
 * is exactly how the 2026-09 events paid flat bounties instead of chests.
 *
 * Pure and clock-free: the manager feeds it observations
 * (TournamentManagerBase.observeIntendedWait) and acts on the transitions it
 * returns. Pinned by server/src/tournament/aStuckIntendedWaitAlerts.law.test.ts.
 */

export const INTENDED_WAIT_ALERT_NAME = 'ClubArenaIntendedWaitOverran';

/** Longest honest wait, from the measurements above. */
export const INTENDED_WAIT_MAX_MS = 180_000;
/**
 * Every table parked and the hold still closed. The hand-for-hand barrier
 * releases in the tick the last table parks; the mystery activation sweep is
 * a handful of event database calls (p99 under a second on 2026-12-16 even
 * while the bulkhead was parking them, statement timeouts 5-15 s). 30 s is
 * longer than any of those can take and far shorter than a player's patience.
 */
export const UNCAUSED_WAIT_MAX_MS = 30_000;
/** How often the manager looks while a hold is armed (only then). */
export const INTENDED_WAIT_CHECK_MS = 5_000;

export type IntendedWaitKind = 'hand_for_hand' | 'mystery_bounty_hold';

export const INTENDED_WAIT_LABEL: Readonly<Record<IntendedWaitKind, string>> = {
  hand_for_hand: 'hand-for-hand bubble wait',
  mystery_bounty_hold: 'Mystery Bounty chests-opening hold',
};

export interface IntendedWaitTable {
  tableId: string;
  /** Ms this table has been parked between hands, or null while it plays (or is missing). */
  parkedMs: number | null;
}

export interface IntendedWaitObservation {
  nowMs: number;
  /** Which owed hold owns the tables now, or null when none is armed. */
  kind: IntendedWaitKind | null;
  /** Another pause authority holds the tables: this wait is not ours to judge. */
  otherOwnerHolds: boolean;
  tables: readonly IntendedWaitTable[];
}

export type IntendedWaitOverrunReason = 'no_table_in_hand' | 'over_bound';

export interface IntendedWaitOverrun {
  kind: IntendedWaitKind;
  reason: IntendedWaitOverrunReason;
  /** Longest a table of this hold has been parked, ms (clock restarted after a stand-down). */
  waitedMs: number;
  parkedTableIds: string[];
  /** Tables still in a hand (or missing): what the hold is waiting for. */
  holdingTableIds: string[];
}

export type IntendedWaitTransition =
  | { type: 'none' }
  | { type: 'fire'; overrun: IntendedWaitOverrun }
  | { type: 'resolve'; kind: IntendedWaitKind };

/** Judge one observation, given the moment this hold's clock may start from. */
export function judgeIntendedWait(
  kind: IntendedWaitKind,
  tables: readonly IntendedWaitTable[],
  clockStartMs: number,
  nowMs: number
): IntendedWaitOverrun | null {
  if (tables.length === 0) return null;
  const cap = Math.max(0, nowMs - clockStartMs);
  const parked = tables.filter((t) => t.parkedMs !== null);
  const holding = tables.filter((t) => t.parkedMs === null);
  if (parked.length === 0) return null;
  const waitedMs = Math.max(...parked.map((t) => Math.min(Math.max(0, t.parkedMs ?? 0), cap)));
  // Every table parked: the youngest park is when the last hand ended.
  const sinceLastParkMs = Math.min(
    ...parked.map((t) => Math.min(Math.max(0, t.parkedMs ?? 0), cap))
  );
  const base = {
    kind,
    waitedMs,
    parkedTableIds: parked.map((t) => t.tableId),
    holdingTableIds: holding.map((t) => t.tableId),
  };
  if (holding.length === 0 && sinceLastParkMs >= UNCAUSED_WAIT_MAX_MS)
    return { ...base, reason: 'no_table_in_hand' };
  if (waitedMs >= INTENDED_WAIT_MAX_MS) return { ...base, reason: 'over_bound' };
  return null;
}

/**
 * One per tournament manager. Fires once per overrun episode and resolves
 * when the hold ends (or another authority takes the tables over).
 */
export class IntendedWaitWatch {
  private firingKind: IntendedWaitKind | null = null;
  private lastKind: IntendedWaitKind | null = null;
  /** The clock may not count time before this (hold armed, or a stand-down ended). */
  private clockStartMs = 0;

  isFiring(): boolean {
    return this.firingKind !== null;
  }

  observe(obs: IntendedWaitObservation): IntendedWaitTransition {
    if (obs.kind === null || obs.otherOwnerHolds) {
      // Restart the clock from the moment this hold is ours again.
      this.clockStartMs = obs.nowMs;
      this.lastKind = obs.kind;
      return this.resolveIfFiring();
    }
    if (obs.kind !== this.lastKind) {
      // A new hold (or the mystery hold taking over from hand-for-hand) starts its own clock.
      const previous = this.resolveIfFiring();
      this.lastKind = obs.kind;
      this.clockStartMs = obs.nowMs;
      if (previous.type === 'resolve') return previous;
    }
    const overrun = judgeIntendedWait(obs.kind, obs.tables, this.clockStartMs, obs.nowMs);
    if (!overrun) {
      // Every table playing again is the end of the episode.
      if (obs.tables.every((t) => t.parkedMs === null)) return this.resolveIfFiring();
      return { type: 'none' };
    }
    if (this.firingKind !== null) return { type: 'none' };
    this.firingKind = obs.kind;
    return { type: 'fire', overrun };
  }

  private resolveIfFiring(): IntendedWaitTransition {
    if (this.firingKind === null) return { type: 'none' };
    const kind = this.firingKind;
    this.firingKind = null;
    return { type: 'resolve', kind };
  }
}

/** The fleet-facing alert for one overrun. Labels carry the full ids. */
export function intendedWaitAlert(input: {
  tournamentId: string;
  tournamentName: string | null;
  overrun: IntendedWaitOverrun;
}): {
  alertname: string;
  severity: 'critical';
  component: string;
  summary: string;
  description: string;
  labels: Record<string, string>;
  page: false;
} {
  const { tournamentId, overrun } = input;
  const name = input.tournamentName?.trim() || 'Tournament';
  const short = tournamentId.slice(0, 8);
  const waitedS = Math.round(overrun.waitedMs / 1000);
  const label = INTENDED_WAIT_LABEL[overrun.kind];
  const why =
    overrun.reason === 'no_table_in_hand'
      ? `every table is parked and nothing is left to wait for, yet the hold has not released after ${Math.round(UNCAUSED_WAIT_MAX_MS / 1000)} s`
      : `a table has waited ${waitedS} s, past the ${Math.round(INTENDED_WAIT_MAX_MS / 1000)} s bound (longest honest wait measured 145 s, longest hand 157 s)`;
  const tableList = (ids: string[]) =>
    ids.length === 0 ? 'none' : ids.map((id) => id.slice(0, 8)).join(', ');
  return {
    // Written out (not the constant) so every-emitted-alert-has-a-reliability-class
    // finds it when it scans server/src; the law pins it equal to the constant.
    alertname: 'ClubArenaIntendedWaitOverran',
    severity: 'critical',
    component: `intended-wait:${tournamentId}`,
    summary: `${name} (${short}): the ${label} overran (${waitedS} s)`,
    description:
      `${name} (${tournamentId}): the ${label} has held its tables too long: ${why}. ` +
      `Parked tables: ${tableList(overrun.parkedTableIds)}. ` +
      `Tables still in a hand (what the hold waits for): ${tableList(overrun.holdingTableIds)}. ` +
      'The hand-gap watch does not grade this wait, so this is the only alert for it. ' +
      'Do not release the hold by hand: a mystery hold released early pays flat bounties instead of chests. ' +
      'Check the [Tournament:' +
      short +
      '] engine log lines (Hand-for-hand / MYSTERY BOUNTY OPEN) and the holding tables.',
    labels: {
      tournament_id: tournamentId,
      tournament_name: name,
      wait_kind: overrun.kind,
      reason: overrun.reason,
      waited_s: String(waitedS),
      parked_tables: overrun.parkedTableIds.join(','),
      holding_tables: overrun.holdingTableIds.join(','),
    },
    page: false,
  };
}
