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
