/**
 * Pure helper for detecting when a scheduled cutover safely refused and the
 * predecessor engine thawed cleanly on its existing SHA instead of swapping
 * to the candidate SHA.
 *
 * Without this detection, the cutover spectator poll loop waits ~39 minutes
 * for `health.releaseSha === target` until Playwright times out and trips the
 * F12 post-setup continuity failure guard.
 */

export const SPECTATOR_OUTCOME_KEPT_SERVING = 'kept-serving-no-swap' as const;

export interface CutoverHealthSnapshot {
  releaseSha?: unknown;
  maintenance?: {
    active?: unknown;
    phase?: unknown;
    resumeWaves?: {
      finishedAt?: unknown;
    } | null;
    presentation?: {
      break_id?: unknown;
    } | null;
  } | null;
}

export type CutoverPollState =
  | { kind: 'swapped' }
  | {
      kind: 'kept-serving-no-swap';
      health: CutoverHealthSnapshot;
      reason: string;
      resumeWavesFinishedAt: number;
    }
  | { kind: 'waiting'; observedMaintenanceBreak: boolean };

/**
 * Scheduled maintenance breaks end by :06 of the break hour (04:00-04:05
 * Chicago, or :00-:05 of the hour). Returns true once `nowMs` is at least
 * 60 seconds past the first :06 boundary after `startMs`.
 */
export function isPastScheduledBreakEndGrace(startMs: number, nowMs: number): boolean {
  if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return false;
  const nextSix = new Date(startMs);
  nextSix.setUTCMinutes(6, 0, 0);
  if (nextSix.getTime() <= startMs) {
    nextSix.setUTCHours(nextSix.getUTCHours() + 1);
  }
  return nowMs >= nextSix.getTime() + 60_000;
}

/**
 * Classify one /health poll response while the spectator is armed and waiting
 * for the engine replacement to complete.
 */
export function classifyCutoverPollState(
  rawHealth: unknown,
  ctx: {
    target: string;
    predecessor: string;
    armedAt: number;
    observedMaintenanceBreak: boolean;
    nowMs: number;
  }
): CutoverPollState {
  if (!rawHealth || typeof rawHealth !== 'object') {
    return { kind: 'waiting', observedMaintenanceBreak: ctx.observedMaintenanceBreak };
  }
  const health = rawHealth as CutoverHealthSnapshot;
  const maintenance = health.maintenance;
  const maintenanceActive = maintenance?.active === true;
  const observedMaintenanceBreak = ctx.observedMaintenanceBreak || maintenanceActive;

  if (health.releaseSha === ctx.target && maintenance?.active === false) {
    return { kind: 'swapped' };
  }

  const finishedAt = maintenance?.resumeWaves?.finishedAt;
  const hasCompletedThawAfterArming =
    typeof finishedAt === 'number' && Number.isFinite(finishedAt) && finishedAt > ctx.armedAt;

  if (
    health.releaseSha === ctx.predecessor &&
    ctx.predecessor !== ctx.target &&
    maintenance?.active === false &&
    maintenance?.phase === 'idle' &&
    hasCompletedThawAfterArming &&
    (observedMaintenanceBreak || isPastScheduledBreakEndGrace(ctx.armedAt, ctx.nowMs))
  ) {
    return {
      kind: 'kept-serving-no-swap',
      health,
      resumeWavesFinishedAt: finishedAt,
      reason: `predecessor engine ${ctx.predecessor} thawed cleanly after maintenance break without swapping to ${ctx.target}`,
    };
  }

  return { kind: 'waiting', observedMaintenanceBreak };
}

/**
 * Build the structured cutover-spectator-not-observed.json payload when a
 * cutover safely kept serving on the predecessor SHA. Never a witness.
 */
export function keptServingNotObservedRecord(args: {
  runId: string;
  target: string;
  reason: string;
  health: CutoverHealthSnapshot;
  resumeWavesFinishedAt: number;
  at: number;
}) {
  return {
    runId: args.runId,
    outcome: SPECTATOR_OUTCOME_KEPT_SERVING,
    target: args.target,
    reason: args.reason,
    servingSha: typeof args.health.releaseSha === 'string' ? args.health.releaseSha : null,
    maintenancePhase: 'idle',
    resumeWavesFinishedAt: args.resumeWavesFinishedAt,
    at: args.at,
  };
}

/**
 * May the waiting spectator still move to another table? Only while the
 * predecessor serves with no break announced: from the last-hand notice on, the
 * witness must be the one socket that was already open.
 */
export function spectatorMayChooseAgain(rawHealth: unknown, predecessor: string): boolean {
  const health = rawHealth as CutoverHealthSnapshot | null;
  return health?.releaseSha === predecessor && health.maintenance?.active === false;
}

/** Watch until the break is announced, opening another table each time the watched one closes. */
export async function keepAnOpenTable(watch: {
  tableId: () => string | null;
  stillWaiting: () => Promise<boolean>;
  tableClosed: (id: string) => Promise<boolean>;
  reopen: () => Promise<void>;
  pause: () => Promise<void>;
  deadline: number;
}): Promise<number> {
  let moved = 0;
  while (Date.now() < watch.deadline && (await watch.stillWaiting())) {
    const id = watch.tableId();
    if (!id) break; // reopening arrived late; the caller names that outcome
    if (await watch.tableClosed(id)) {
      moved += 1;
      await watch.reopen();
      continue;
    }
    await watch.pause();
  }
  return moved;
}
