/**
 * ONE WAY TO READ EVERY JOB OF A RUN (2027-01-01).
 *
 * GitHub gives up on a request after about ten seconds and answers 502. The job list takes longer with
 * every job in it, and longest for a run that was started again: on January 1, 2027 a hundred jobs of a
 * 73-job CI run took 8.5 to 9.7 seconds when they were answered at all. Thirty at a time take a few
 * seconds. Asking the same hundred again only waits for the same answer.
 *
 * A short page ends the reading, and the count GitHub gives with it is then checked: a list that is not
 * whole is an error, never a list in which nothing else failed (CLAUDE.md 10.86).
 * Law: tests/a-runs-jobs-are-read-one-way.law.test.ts
 */
export const JOBS_A_PAGE = 30;

/** The path after repos/<owner>/<name>/. Without `attempt`, GitHub answers with the latest jobs. */
export const runJobsPath = (run, page = 1, attempt) =>
  `actions/runs/${encodeURIComponent(String(run))}/${attempt ? `attempts/${attempt}/` : ''}` +
  `jobs?per_page=${JOBS_A_PAGE}&page=${page}`;

/** `json(path)` answers the parsed body, or a promise of it, and throws when GitHub refuses. */
export async function runJobs(json, run, attempt) {
  const all = new Map();
  for (let page = 1; ; page += 1) {
    const body = await json(runJobsPath(run, page, attempt));
    if (!Array.isArray(body?.jobs)) throw new Error(`run ${run}: GitHub answered without jobs`);
    for (const job of body.jobs) all.set(job.id ?? all.size, job);
    if (body.jobs.length === JOBS_A_PAGE) continue;
    if (!(all.size >= body.total_count))
      throw new Error(`run ${run}: ${all.size} of ${body.total_count} jobs were answered`);
    return [...all.values()];
  }
}
