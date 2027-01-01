/**
 * LAW: A QUEUED CERTIFICATION CANCELLED BEFORE STARTING NEVER PAGES AS A FAILURE STREAK
 * (alert 467441, Club Pages After Publish run 53164241661; 2027-01-01).
 *
 * Root cause:
 * 1. Workflows with `concurrency: { group: ..., cancel-in-progress: false }`
 *    replace a waiting queued run when a newer publish arrives. GitHub gives
 *    that superseded waiting job `conclusion: 'cancelled'` with `steps: []`
 *    (it never ran on any runner).
 * 2. `certification-failure-streak.mjs` checked `result === 'skipped'` in
 *    `decide()` while treating every `result === 'cancelled'` as an executed
 *    failure, AND spent its 30 `MAX_JOB_READS` budget fetching `/jobs` for
 *    runs whose top-level `run.conclusion === 'skipped'`. Together those two
 *    flaws turned a burst of publishes into `previous: 'unknown'` + `result:
 *    'cancelled'` -> `record: true` -> a false `ProductionCertificationFailing`
 *    alert naming `Could not tell whether these started: pages`.
 *
 * Registry: docs/laws.d/tests-aQueuedCancelledCertificationNeverAlarms.md
 */
import { describe, expect, it } from 'vitest';
import {
  decide,
  jobNeverStarted,
  readPrevious,
  // @ts-expect-error untyped CI module
} from '../scripts/ci/certification-failure-streak.mjs';

describe('a queued certification cancelled before starting never pages as a failure streak', () => {
  it('recognises a concurrency-cancelled job with zero executed steps as never started, while keeping mid-run cancellations started', () => {
    expect(
      jobNeverStarted(
        {
          jobs: [
            {
              id: 164631526376,
              name: 'pages',
              conclusion: 'cancelled',
              steps: [],
            },
          ],
        },
        'pages'
      )
    ).toBe(true);
    expect(
      jobNeverStarted(
        {
          jobs: [
            {
              id: 2,
              name: 'pages',
              conclusion: 'cancelled',
              steps: [{ name: 'Set up job', conclusion: 'skipped' }],
            },
          ],
        },
        'pages'
      )
    ).toBe(true);
    // Mid-run cancellation (at least one step ran or was cancelled in progress): started is true.
    expect(
      jobNeverStarted(
        {
          jobs: [
            {
              id: 3,
              name: 'pages',
              conclusion: 'cancelled',
              steps: [
                { name: 'Checkout', conclusion: 'success' },
                { name: 'Open Every Club Page', conclusion: 'cancelled' },
              ],
            },
          ],
        },
        'pages'
      )
    ).toBe(false);
  });

  it('decide() records nothing when a cancelled job never started, and still records a started cancellation on a streak', () => {
    expect(decide({ result: 'cancelled', started: false, previous: 'unknown' }).record).toBe(false);
    expect(decide({ result: 'cancelled', started: false, previous: 'failure' }).record).toBe(false);
    expect(
      decide({ result: 'cancelled', started: false, previous: 'failure', firstFailure: true })
        .record
    ).toBe(false);
    expect(decide({ result: 'cancelled', started: true, previous: 'failure' }).record).toBe(true);
  });

  it('readPrevious passes over whole-workflow skipped runs without spending MAX_JOB_READS', async () => {
    const workflowRuns = [
      ...Array.from({ length: 45 }, (_, i) => ({
        id: 2000 - i,
        conclusion: 'skipped',
        created_at: new Date(Date.UTC(2027, 0, 1, 16) - i * 60_000).toISOString(),
        html_url: `u${2000 - i}`,
      })),
      {
        id: 1900,
        conclusion: 'success',
        created_at: '2027-01-01T14:00:00Z',
        html_url: 'u1900',
      },
    ];
    const jobReads: string[] = [];
    const read = async (path: string) => {
      if (path.includes('/workflows/')) return { workflow_runs: workflowRuns };
      jobReads.push(path);
      return { jobs: [{ name: 'pages', conclusion: 'success' }] };
    };
    const out = await readPrevious({
      token: 't',
      repo: 'o/r',
      workflowFile: 'club-pages-after-publish.yml',
      runId: '2001',
      jobName: 'pages',
      read,
    });
    expect(out).toEqual({ previous: 'success', runId: 1900, runUrl: 'u1900' });
    expect(jobReads).toHaveLength(1);
  });
});
