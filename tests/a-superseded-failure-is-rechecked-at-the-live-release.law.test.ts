/**
 * LAW: A FAILURE IN A SUPERSEDED POST-DEPLOY RUN IS RE-CHECKED AT THE RELEASE
 * PRODUCTION NOW SERVES BEFORE IT MAY BE A NON-VERDICT (2026-12-11).
 *
 * Post-Deploy E2E run 48661334986: "all visible settings and category filters
 * survive UI logout and a fresh device" failed in Chromium and WebKit on
 * f92efe31; production advanced to 433e9981 mid-run, every failure became a
 * superseded NON-VERDICT, and the client job reported success. The defect was
 * real (Color-Blind Safe Deck unchecked on a fresh device, #13126/#13127).
 *
 * scripts/ci/recheck-superseded-failures.mjs re-runs exactly the failed tests,
 * by title, from the specs as written at the live release: exit 3 (non-verdict)
 * only if they pass there or no longer exist; exit 4 (defect, red) if they fail
 * again. Every superseded classification in post-deploy-e2e.yml goes through it.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NON_VERDICT_EXIT,
  REPRODUCED_EXIT,
  decide,
  failedTests,
  grepFor,
  repoSpecPath,
} from '../scripts/ci/recheck-superseded-failures.mjs';

const ROOT = resolve(__dirname, '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/post-deploy-e2e.yml'), 'utf8');
const SETTINGS = 'all visible settings and category filters survive UI logout and a fresh device';

const report = {
  suites: [
    {
      file: 'production-mobile-lobby-chrome.spec.ts',
      specs: [],
      suites: [
        {
          title: 'owned preference lifecycle',
          file: 'production-mobile-lobby-chrome.spec.ts',
          specs: [
            {
              title: SETTINGS,
              file: 'production-mobile-lobby-chrome.spec.ts',
              tests: [
                { projectName: 'chromium', status: 'unexpected', results: [{ status: 'failed' }] },
                {
                  projectName: 'webkit-footer',
                  status: 'unexpected',
                  results: [{ status: 'failed' }],
                },
              ],
            },
            {
              title:
                'club advanced seats and Players heading survive logout and an empty-device context',
              file: 'production-mobile-lobby-chrome.spec.ts',
              tests: [
                { projectName: 'chromium', status: 'expected', results: [{ status: 'passed' }] },
              ],
            },
            {
              title: 'a flaky case (1+1)',
              file: 'production-mobile-lobby-chrome.spec.ts',
              tests: [
                {
                  projectName: 'chromium',
                  status: 'flaky',
                  results: [{ status: 'failed' }, { status: 'passed' }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe('a superseded failure is re-checked at the live release', () => {
  it('finds exactly the tests that ended unexpectedly, once per title, never a pass or a flaky retry', () => {
    expect(failedTests(report)).toEqual([
      { file: 'production-mobile-lobby-chrome.spec.ts', title: SETTINGS, project: 'chromium' },
    ]);
    expect(repoSpecPath('production-mobile-lobby-chrome.spec.ts')).toBe(
      'tests/e2e/production-mobile-lobby-chrome.spec.ts'
    );
  });

  it('greps titles literally, regex metacharacters escaped', () => {
    const pattern = grepFor([SETTINGS, 'a flaky case (1+1)', SETTINGS])!;
    expect(new RegExp(pattern).test(SETTINGS)).toBe(true);
    expect(new RegExp(pattern).test('a flaky case (1+1)')).toBe(true);
    expect(new RegExp(pattern).test('a flaky case 11')).toBe(false);
    expect(grepFor([])).toBeNull();
  });

  it('reproduced at the live release is a defect (run 48661334986 would now be red)', () => {
    const failed = failedTests(report);
    const present = ['tests/e2e/production-mobile-lobby-chrome.spec.ts'];
    expect(decide({ classifierExit: 3, failed, presentAtLive: present }).verdict).toBe('pending');
    expect(
      decide({ classifierExit: 3, failed, presentAtLive: present, rerunExit: 1 })
    ).toMatchObject({
      exit: REPRODUCED_EXIT,
      verdict: 'reproduced',
    });
  });

  it('a non-verdict only when the re-run passes or nothing can be re-run there', () => {
    const failed = failedTests(report);
    const present = ['tests/e2e/production-mobile-lobby-chrome.spec.ts'];
    expect(decide({ classifierExit: 3, failed, presentAtLive: present, rerunExit: 0 }).exit).toBe(
      NON_VERDICT_EXIT
    );
    expect(decide({ classifierExit: 3, failed, presentAtLive: [] }).exit).toBe(NON_VERDICT_EXIT);
    expect(decide({ classifierExit: 3, failed: [], presentAtLive: present }).exit).toBe(
      NON_VERDICT_EXIT
    );
  });

  it('a failure on a release that was not superseded stays the caller red', () => {
    for (const classifierExit of [1, 0, null])
      expect(decide({ classifierExit, failed: failedTests(report), presentAtLive: [] }).exit).toBe(
        1
      );
  });

  it('every superseded classification in post-deploy-e2e.yml goes through the re-check', () => {
    expect(WORKFLOW).not.toContain('scripts/ci/classify-superseded-failure.mjs');
    const calls =
      WORKFLOW.match(/scripts\/ci\/recheck-superseded-failures\.mjs --report \S+/g) || [];
    // Six since 2026-12-17: the sweep shard job carries the client job's
    // run_suite verbatim (tests/the-sweep-shards-cover-every-suite.law.test.ts).
    expect(calls).toHaveLength(6);
    for (const report of [
      'e2e-report/lightning-operator.json',
      'e2e-report/cashier.json',
      'e2e-report/cashier-statements.json',
      'e2e-report/club-data.json',
      '"e2e-report/$json"',
    ])
      expect(calls).toContain(`scripts/ci/recheck-superseded-failures.mjs --report ${report}`);
  });
});
