/**
 * THE TOURNAMENT UTILITY ARBITER STOPS ON WORK, NOT ON THE CLOCK (horseTournamentUtilityBudgetIsWork, default off;
 * determ21, PLO lead-21, 2026-12-17).
 *
 * Why: the Phase 13 joint arbiter (and Phase 7's joint-sample pricing on multi-board tournament hands) handed
 * evaluateTournamentUtilityDetailed a `withinBudget` of 4 ms of wall clock. On 4 decision workers at the evening peak
 * that budget ran out on 23-31% of evaluations (7-9% on 8 workers, 5.09% on the quiet 8-worker days Dec 10-12), so
 * the same node got the arbiter's answer on a quiet machine and the reference action on a busy one (9-18 changed
 * actions a day). A decision input that depends on machine load is not a decision.
 *
 * What: one work unit is one `withinBudget` check the evaluator makes (one showdown sample of one candidate, one ICM
 * estimate, one future-hand step), so the count of units a node needs is a function of the node alone. The arbiter
 * stops after the site's unit budget, measured so that the share of evaluations it stops equals the share the 4 ms
 * clock stopped at quiet load (determ21 BARS.md, calibration in the lane log); a stopped evaluation is unavailable
 * and the reference action stands, exactly what a 4 ms stop gave. A wall-clock SAFETY stop remains only as a last
 * resort against a pathological node: it fires a counter and gives the same reference answer,
 * never a partial search. It sits at half the decision job deadline.
 */

/** Unit budgets per site (calibrated; see BARS.md for the rule). */
export const TOURNAMENT_UTILITY_WORK_UNITS = Object.freeze({
  /** Phase 13 joint arbiter (HorseLogic joint_policy). */
  phase13: 135,
  /** Phase 7 joint-sample pricing on multi-board tournament hands (HorseLogic jointWithinBudget). */
  phase7Joint: 1173,
});

/** The last-resort wall-clock stop, ms: half the 8 s decision job deadline (client.ts DEFAULT_JOB_TIMEOUT_MS), so a
 *  pathological node gets the reference answer before the worker would time out into a fallback; 135 units at even
 *  25 ms each (3.4 s) stay inside it. Never reached on a sane node (calibration: Phase 13 p99 2 ms on the Mac). */
export const TOURNAMENT_UTILITY_SAFETY_MS = 4_000;

/** How often the safety clock is read, in units (a power of two minus one is the mask). */
const SAFETY_READ_MASK = 15;

export type TournamentUtilityWorkStop = 'none' | 'work' | 'safety';

export interface TournamentUtilityWorkMeter {
  /** Hand to the evaluator as `withinBudget`: counts one unit per call. */
  readonly withinBudget: () => boolean;
  /** Units used so far. */
  units(): number;
  /** Why it stopped, without counting a unit. */
  stop(): TournamentUtilityWorkStop;
}

/**
 * A fresh meter for one evaluation. `now` is read only by the safety stop (every 16 units); pass `() => 0` where
 * no clock may stop the work at all (evidence and replay modes).
 */
export function tournamentUtilityWorkMeter(
  maxUnits: number,
  safetyMs: number,
  now: () => number
): TournamentUtilityWorkMeter {
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 1) throw new Error('invalid work budget');
  const started = now();
  let used = 0;
  let stopped: TournamentUtilityWorkStop = 'none';
  return {
    withinBudget: () => {
      if (stopped !== 'none') return false;
      used++;
      if (used > maxUnits) {
        stopped = 'work';
        return false;
      }
      if ((used & SAFETY_READ_MASK) === 0 && now() - started > safetyMs) {
        stopped = 'safety';
        return false;
      }
      return true;
    },
    units: () => used,
    stop: () => stopped,
  };
}
