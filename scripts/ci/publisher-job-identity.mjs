// GitHub displays reusable jobs with the exact caller job name. Do not strip
// arbitrary prefixes: only this protected publisher's one transaction is valid.
const KEYS = new Set(['publish-to-origin', 'retain-runtime']);
export function publisherJobKey(name) {
  if (KEYS.has(name)) return name;
  for (const key of KEYS)
    if (name === `production / ${key}` || name === `client-publication / production / ${key}`)
      return key;
  return null;
}

/** publish-club-arena-transaction.yml: refuses unrelated work while production's entry checks fail. */
export const HOLD_STEP = 'Hold unrelated work while a live entry check is failing';
const ORIGIN_STEPS = [
  'Install the origin key and pin the host key',
  'Publish through the host-owned immutable transaction',
];

/**
 * A PUBLISHER HELD BEFORE IT HAD A KEY (2026-12-28). Run 52230453991 was held at
 * HOLD_STEP, so it never touched the origin, and its certificate failed as if it
 * had. The proof is the held step with both origin steps skipped; a job that got
 * any further, or anything else that failed, is still a fault.
 */
export function heldBeforeOrigin(jobs, conclusion) {
  const origin = jobs.filter((job) => publisherJobKey(job.name) === 'publish-to-origin');
  const ended = (name) =>
    (origin[0]?.steps ?? [])
      .filter((step) => step.name === name)
      .map((step) => `${step.status} ${step.conclusion}`)
      .join();
  return (
    conclusion === 'failure' &&
    new Set(jobs.map((job) => job.name)).size === jobs.length &&
    origin.length === 1 &&
    origin[0].conclusion === 'failure' &&
    ended(HOLD_STEP) === 'completed failure' &&
    ORIGIN_STEPS.every((name) => ended(name) === 'completed skipped') &&
    jobs.every(
      (job) =>
        job.status === 'completed' &&
        (job === origin[0] || ['success', 'skipped'].includes(job.conclusion))
    )
  );
}

/** publish-superseded-by-newer.mjs: the step that proves a stand-down for a newer publication. */
export const STAND_DOWN_STEP = 'End early because a newer proven publication carries this commit';

/**
 * A PUBLISHER THAT ENDED EARLY FOR A NEWER PROVEN ONE (2026-12-24). Its bundle was
 * built, then its last look found a newer publication that was ready and carries
 * the same commit, so it never asked for the production lock and published
 * nothing. The named step is the proof: a built bundle with a skipped production
 * and no such step is still a fault, and so is any failed or unknown job.
 */
export function endedForNewerPublication(jobs, conclusion) {
  const one = (list) => list.length === 1;
  const prefix = 'client-publication / ';
  const prepared = new Set([
    'publish-needed',
    'build-record-gateway',
    `${prefix}admit`,
    `${prefix}Validate The Selected Client Publication Source`,
    `${prefix}build-and-store`,
    `${prefix}client-tests`,
    ...Array.from({ length: 16 }, (_, i) => `${prefix}client-tests (${i + 1})`),
  ]);
  return (
    conclusion === 'success' &&
    new Set(jobs.map((job) => job.name)).size === jobs.length &&
    one(
      jobs.filter(
        (job) =>
          job.name === `${prefix}build-and-store` &&
          job.conclusion === 'success' &&
          one(
            (job.steps ?? []).filter(
              (step) =>
                step.name === STAND_DOWN_STEP &&
                step.status === 'completed' &&
                step.conclusion === 'success'
            )
          )
      )
    ) &&
    jobs.every(
      (job) =>
        job.status === 'completed' &&
        (prepared.has(job.name)
          ? ['success', 'skipped'].includes(job.conclusion)
          : ['production', `${prefix}production`].includes(job.name) &&
            job.conclusion === 'skipped' &&
            (job.steps ?? []).length === 0)
    )
  );
}

/** publish-club-arena-transaction.yml, retain-runtime: the step that proves it had nothing left to retain. */
export const RETENTION_STAND_DOWN_STEP =
  'Stand down because a newer publication already serves this commit';

/**
 * A RETENTION OVERTAKEN BY A NEWER PUBLICATION (2026-12-25). While this run waited
 * for the production lock, a later main commit that contains its own was published
 * on both origins (51899837026, overtaken by 51899874719). It retained and
 * published nothing. The named step is the proof; a retained receipt, any other
 * job that ran, or any failure is not this shape.
 */
export function retentionOvertaken(jobs, conclusion) {
  const inside = 'client-publication / production / ';
  const step = (job, name, result) =>
    (job.steps ?? []).filter(
      (s) => s.name === name && s.status === 'completed' && s.conclusion === result
    ).length === 1;
  const retained = jobs.filter((job) => publisherJobKey(job.name) === 'retain-runtime');
  return (
    conclusion === 'success' &&
    new Set(jobs.map((job) => job.name)).size === jobs.length &&
    retained.length === 1 &&
    retained[0].conclusion === 'success' &&
    step(retained[0], RETENTION_STAND_DOWN_STEP, 'success') &&
    step(retained[0], 'Record qualified retained runtime', 'skipped') &&
    jobs.every((job) => {
      if (job.status !== 'completed') return false;
      if (job === retained[0]) return true;
      const untouched = job.conclusion === 'skipped' && (job.steps ?? []).length === 0;
      if (job.name.startsWith(inside)) return untouched;
      return (
        untouched ||
        (job.conclusion === 'success' &&
          /^(?:publish-needed|client-publication \/ (?:admit|Validate The Selected Client Publication Source|client-tests(?: \(\d+\))?))$/.test(
            job.name
          ))
      );
    })
  );
}

const UNDO_JOB = 'Put players back on the last good client';
const undoJobs = (jobs) =>
  jobs.filter((job) => job?.name === UNDO_JOB || job?.name === `production / ${UNDO_JOB}`);

/**
 * A REHEARSED CLIENT UNDO CHANGES NOTHING (2026-12-25). Its one working job
 * proves an older client could be served, reads both addresses still serving
 * the current one, and records the rehearsal (publisher 51885235081,
 * certificate 51885468795). Every step must say so, and nothing else may run.
 */
export function rehearsedClientUndo(jobs, conclusion) {
  const [undo, ...others] = undoJobs(jobs);
  if (conclusion !== 'success' || !undo || others.length > 0) return false;
  const step = (name, result) =>
    (undo.steps ?? []).filter((s) => s.name === name && s.conclusion === result).length === 1;
  return (
    undo.conclusion === 'success' &&
    step('Verify what players are served', 'success') &&
    step('Record the rehearsal', 'success') &&
    step('Record who is undoing the client and why', 'skipped') &&
    jobs.every(
      (job) =>
        job.status === 'completed' &&
        (job === undo ||
          (job.name === 'publish-needed' && job.conclusion === 'success') ||
          (job.conclusion === 'skipped' && (job.steps ?? []).length === 0))
    )
  );
}

/** Any other undo that ran is not a publication this certificate can speak for. */
export function refuseUnprovedClientUndo(jobs) {
  if (undoJobs(jobs).some((job) => job.conclusion !== 'skipped'))
    throw new Error(
      'Players were moved to an older client, or the undo did not finish. No browser check here covers it.'
    );
}
