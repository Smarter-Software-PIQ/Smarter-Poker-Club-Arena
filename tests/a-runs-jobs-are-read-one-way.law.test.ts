/**
 * LAW: EVERY JOB OF A LARGE RUN IS READ ONE WAY (2027-01-01).
 *
 * GitHub gives up after about ten seconds. A hundred jobs of a CI run that was started again take nearly
 * that, so 4 of 14 such runs answered 502 to every try: a failed accounting run could not be repaired, the
 * list of chance failures was lost, and the check that compares pull requests stopped at the first one.
 * Two readers had been mended, each with a loop of its own, and six had not.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JOBS_A_PAGE, runJobs } from '../scripts/ci/lib/run-jobs.mjs';

const ROOT = resolve(__dirname, '..');

/** GitHub with a run of `total` jobs; `answer` can change what one page says. */
function github(total: number, answer = (_page: number, body: any) => body) {
  const asked: string[] = [];
  const json = async (path: string) => {
    asked.push(path);
    const size = Number(/per_page=(\d+)/.exec(path)![1]);
    const page = Number(/[?&]page=(\d+)/.exec(path)![1]);
    if (size > 30) throw new Error('gh: Server Error (HTTP 502)');
    const jobs = Array.from({ length: total }, (_, id) => ({ id })).slice(
      (page - 1) * size,
      page * size
    );
    return answer(page, { total_count: total, jobs });
  };
  return { asked, json };
}

describe('every job of a run', () => {
  it.each([
    [0, 1],
    [29, 1],
    [30, 2],
    [64, 3],
  ])('%i jobs are read whole, in %i pages GitHub answers', async (total, pages) => {
    const { asked, json } = github(total);
    const jobs = await runJobs(json, 7, 2);
    expect(jobs.map((job: { id: number }) => job.id)).toEqual(
      Array.from({ length: total }, (_, id) => id)
    );
    expect(asked).toHaveLength(pages);
    expect(asked[0]).toBe('actions/runs/7/attempts/2/jobs?per_page=30&page=1');
  });

  it('a page that comes back short, or without its jobs, is an error and never the end', async () => {
    const short = github(64, (page, body) =>
      page === 2 ? { ...body, jobs: body.jobs.slice(0, 5) } : body
    );
    await expect(runJobs(short.json, 7)).rejects.toThrow('35 of 64 jobs');
    const empty = github(64, () => ({ message: 'Server Error' }));
    await expect(runJobs(empty.json, 7)).rejects.toThrow('without jobs');
  });
});

/**
 * These ask for more than thirty and never meet a large run: each reads one workflow of its own, and the
 * largest of those had 32 jobs on January 1, 2027 (a CI run has up to 84).
 */
const READS_ONLY_SMALL_RUNS = [
  // A migration install, a Backup, a staged release or a cutover.
  '.github/workflows/apply-merged-migration.yml',
  '.github/workflows/backup-engine.yml',
  '.github/workflows/stage-engine-release.yml',
  'operations/release/native/observe-connected-ui.py',
  'operations/release/native/qualify-components.py',
  'scripts/ci/backup-export-holds-installs.mjs',
  'scripts/ci/certification-failure-streak.mjs',
  'scripts/ci/engine-release-in-flight.mjs',
  'scripts/ci/read-engine-prequalification.py',
  'scripts/ops/evening-backup-readiness.py',
  'scripts/release/backup-dedupe-check.py',
  'scripts/release/cycle-without-outcome.py',
  'scripts/release/resolve-prestaged-image.py',
  'scripts/release/three-hourly-readiness.py',
  'server/scripts/engine-release-window-doors.py',
  // A publication of the client, or its own check afterwards.
  '.github/workflows/club-create-certification.yml',
  '.github/workflows/post-deploy-e2e.yml',
  'scripts/ci/client-runtime-retention.mjs',
  'scripts/ci/collect-sweep-shards.sh',
  'scripts/ci/every-publish-gets-a-verdict.mjs',
  'scripts/ci/owner-window-ready.py',
  'scripts/ci/publish-superseded-by-newer.mjs',
  'scripts/ci/publisher-ui-selection-base.mjs',
  'scripts/ci/push-to-live-record.mjs',
  'scripts/ci/record-post-deploy-verdict.mjs',
  'scripts/ci/record-production-check-outcomes.mjs',
  'scripts/ci/retire-replaced-production-checks.mjs',
  'scripts/verification-harness/cashier-ui-proof.mjs',
  'scripts/verification-harness/lobby-ui-proof.mjs',
  // One workflow started by hand.
  'scripts/ci/private-record-client-proof.mjs',
  'scripts/ci/public215-linux-preflight.mjs',
  'server/scripts/feature-ablation-assemble.mjs',
  'server/src/benchmark/HorseTournamentFlagQualification.ts',
  'server/src/benchmark/IncrementalPressureQualification.ts',
  // CI, but its first attempt only: the workflow that starts it says run_attempt == 1.
  'scripts/ci/rerun-a-machine-that-never-got-the-code.mjs',
];

describe('who asks', () => {
  it('a reader of CI runs asks through scripts/ci/lib/run-jobs.mjs', () => {
    const files = execFileSync(
      'git',
      ['ls-files', '--', 'scripts', '.github', 'server/scripts', 'server/src', 'operations'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }
    )
      .split('\n')
      .filter((path) => /\.(mjs|cjs|js|ts|py|sh|yml|yaml)$/.test(path) && !/\.test\./.test(path));
    const large = files.filter((path) => {
      let text: string;
      try {
        text = readFileSync(join(ROOT, path), 'utf8');
      } catch {
        return false; // left out of a sparse checkout; hosted CI has them all
      }
      return [...text.matchAll(/\/jobs\?[^'"`\s]*?per_page=(\d+)/g)].some(
        ([, size]) => Number(size) > JOBS_A_PAGE
      );
    });
    expect(large.sort()).toEqual([...READS_ONLY_SMALL_RUNS].sort());
  });
});
