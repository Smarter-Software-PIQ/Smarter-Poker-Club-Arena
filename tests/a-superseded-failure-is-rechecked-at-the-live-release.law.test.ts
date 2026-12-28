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
 *
 * The re-run is told the release it is judged against (2026-12-17). It used to
 * inherit the superseded SHA, so a spec that reads build-info.json could never
 * pass it and run 50136677814 called a publish overlap a reproduced defect.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_RELEASE_ENV,
  NON_VERDICT_EXIT,
  REPRODUCED_EXIT,
  nothingRan,
  decide,
  failedTests,
  grepFor,
  recheckEnv,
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

  it('the re-run is told the live release, and only the client release', () => {
    const old = 'a'.repeat(40);
    const live = 'b'.repeat(40);
    const env = { LIVE_SHA: old, DOWNLINE_JOURNEY_SHA: old, EXPECTED_ENGINE_SHA: old, KEEP: 'x' };
    expect(recheckEnv(env, live)).toEqual({
      LIVE_SHA: live,
      DOWNLINE_JOURNEY_SHA: live,
      EXPECTED_ENGINE_SHA: old,
      KEEP: 'x',
    });
    expect(env.LIVE_SHA).toBe(old);
  });

  it('every client release variable a spec reads is one the re-run moves', () => {
    const read = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.ts$/.test(entry.name))
          for (const [, name] of readFileSync(path, 'utf8').matchAll(
            /process\.env(?:\.|\[['"])([A-Z_]*_SHA)\b/g
          ))
            read.add(name);
      }
    };
    walk(join(ROOT, 'tests/e2e'));
    read.delete('EXPECTED_ENGINE_SHA');
    expect(read.size).toBeGreaterThan(0);
    expect([...read].filter((name) => !CLIENT_RELEASE_ENV.includes(name))).toEqual([]);
  });

  it('a re-run that stopped before any test ran is not a reproduced defect', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recheck-nothing-ran-'));
    const at = (name: string, body: string) => {
      writeFileSync(join(dir, name), body);
      return join(dir, name);
    };
    try {
      const crashed = { errors: [{ message: 'Cannot find module' }], stats: { expected: 0 } };
      expect(nothingRan(at('crashed.json', JSON.stringify(crashed)))).toBe(true);
      const failed = { errors: [{ message: 'x' }], stats: { expected: 0, unexpected: 1 } };
      expect(nothingRan(at('failed.json', JSON.stringify(failed)))).toBe(false);
      expect(nothingRan(at('torn.json', '{'))).toBe(false);
      expect(nothingRan(join(dir, 'absent.json'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('end to end: a spec that demands the live release passes its re-run, a real failure stays red', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recheck-live-release-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      git('init', '-q');
      mkdirSync(join(dir, 'tests/e2e'), { recursive: true });
      mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
      mkdirSync(join(dir, 'src'));
      mkdirSync(join(dir, 'bin'));
      copyFileSync(
        join(ROOT, 'scripts/ci/recheck-superseded-failures.mjs'),
        join(dir, 'scripts/ci/recheck-superseded-failures.mjs')
      );
      writeFileSync(join(dir, '.gitignore'), 'tests/e2e/.auth/\n');
      mkdirSync(join(dir, 'tests/e2e/.auth'));
      const session = join(dir, 'tests/e2e/.auth/state.json');
      writeFileSync(session, 'fixture');
      writeFileSync(join(dir, 'playwright.config.ts'), '');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'one');
      writeFileSync(join(dir, 'src/shared.ts'), 'one');
      writeFileSync(join(dir, 'scripts/ci/await-engine-gameplay.mjs'), 'one');
      writeFileSync(join(dir, 'scripts/ci/platform-freeze-window.mjs'), 'one');
      git('add', '.');
      git('commit', '-qm', 'superseded');
      const expected = git('rev-parse', 'HEAD');
      const paths = [
        'tests/e2e',
        'src',
        'playwright.config.ts',
        'scripts/ci/await-engine-gameplay.mjs',
        'scripts/ci/platform-freeze-window.mjs',
      ];
      const align = (sha: string, ...files: string[]) =>
        git('restore', '--staged', '--worktree', '--source', sha, '--', ...files);
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'retained');
      writeFileSync(join(dir, 'tests/e2e/retained-only.ts'), 'retained');
      writeFileSync(join(dir, 'playwright.config.ts'), 'retained');
      git('add', '.');
      git('commit', '-qm', 'qualified verification source on retained runtime');
      const retained = git('rev-parse', 'HEAD');
      git('rm', '-q', 'tests/e2e/retained-only.ts');
      writeFileSync(join(dir, 'tests/e2e/live-only.ts'), 'two');
      writeFileSync(join(dir, 'src/live-only.ts'), 'two');
      git('add', 'tests/e2e/live-only.ts', 'src/live-only.ts');
      writeFileSync(join(dir, 'playwright.config.ts'), 'two');
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'two');
      writeFileSync(join(dir, 'scripts/ci/await-engine-gameplay.mjs'), 'two');
      writeFileSync(join(dir, 'scripts/ci/platform-freeze-window.mjs'), 'two');
      git('commit', '-qam', 'live');
      const live = git('rev-parse', 'HEAD');
      // The classifier asks production; here it answers "superseded by live".
      writeFileSync(
        join(dir, 'scripts/ci/classify-superseded-failure.mjs'),
        `console.log(JSON.stringify({ actual: '${live}' })); process.exit(3);`
      );
      // Stands in for Playwright: passes only when told the live release.
      const npx = join(dir, 'bin/npx');
      writeFileSync(
        npx,
        `#!/bin/sh
git diff --quiet "${live}" -- ${paths.join(' ')} || exit 1
touch tests/e2e/recheck-scratch.ts
[ -z "$REAL_DEFECT" ] && [ "$LIVE_SHA" = "${live}" ]
`
      );
      chmodSync(npx, 0o755);
      writeFileSync(
        join(dir, 'report.json'),
        JSON.stringify({
          suites: [
            {
              file: 'a.spec.ts',
              specs: [{ title: 'reads build-info', tests: [{ status: 'unexpected' }] }],
            },
          ],
        })
      );
      const run = (extra: Record<string, string>, first = false, flags: string[] = []) =>
        spawnSync(
          process.execPath,
          [
            'scripts/ci/recheck-superseded-failures.mjs',
            first ? '--start' : '--report',
            'report.json',
            '--expected',
            expected,
            '--',
            ...flags,
          ],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              GITHUB_STEP_SUMMARY: '',
              PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
              LIVE_SHA: expected,
              ...extra,
            },
          }
        ).status;
      const runAligned = (extra: Record<string, string>) => {
        const before = git('write-tree');
        const exit = run(extra);
        expect(git('write-tree')).toBe(before);
        expect(git('diff', '--name-only', '--', ...paths)).toBe('');
        expect(git('ls-files', '--others', '--exclude-standard', '--', ...paths)).toBe('');
        expect(readFileSync(session, 'utf8')).toBe('fixture');
        return exit;
      };
      // Retention keeps newer verification source even though --expected names
      // the older runtime. A mixed ancestor can retain just its newer harness.
      align(retained, ...paths);
      // Run 52193462141 began the late suites after production had moved.
      // Select the live inputs before opening a fixture, and retain a real
      // failure at that revision without retrying against the same revision.
      const staged = git('write-tree');
      expect(run({}, true)).toBe(0);
      expect(readFileSync(join(dir, 'report.json.runtime'), 'utf8').trim()).toBe(live);
      expect(git('write-tree')).toBe(staged);
      expect(run({ REAL_DEFECT: '1' }, true)).toBe(1);
      expect(git('write-tree')).toBe(staged);
      expect(readFileSync(session, 'utf8')).toBe('fixture');
      expect(runAligned({})).toBe(NON_VERDICT_EXIT);
      const outstanding = join(dir, 'tests/e2e/already-present.ts');
      writeFileSync(outstanding, 'untracked');
      expect(run({})).toBe(1);
      expect(run({}, true)).toBe(1);
      expect(readFileSync(outstanding, 'utf8')).toBe('untracked');
      rmSync(outstanding);
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'unstaged');
      expect(run({})).toBe(1);
      expect(readFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'utf8')).toBe('unstaged');
      align(expected, ...paths);
      align(live, ...paths.slice(1));
      expect(runAligned({ REAL_DEFECT: '1' })).toBe(REPRODUCED_EXIT);
      // A forward publish selects newer inputs even while HEAD stays behind.
      align(live, ...paths);
      git('switch', '--detach', expected);
      align(live, ...paths);
      expect(runAligned({})).toBe(NON_VERDICT_EXIT);
      align(expected, ...paths);
      git('switch', '--detach', live);
      // A second publish can land between the preflight and the closing read.
      writeFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'three');
      writeFileSync(join(dir, 'scripts/ci/await-engine-gameplay.mjs'), 'three');
      writeFileSync(join(dir, 'scripts/ci/platform-freeze-window.mjs'), 'three');
      git('commit', '-qam', 'second publish');
      const newer = git('rev-parse', 'HEAD');
      align(expected, ...paths);
      writeFileSync(
        join(dir, 'scripts/ci/classify-superseded-failure.mjs'),
        `const actual = process.argv[2] === '${live}' && !process.env.DISAGREE ? '${newer}' : '${live}';
         console.log(JSON.stringify({actual})); process.exit(actual === process.argv[2] ? 1 : 3);`
      );
      const mismatch = (before: string, after: string) =>
        JSON.stringify({
          errors: [],
          suites: [
            {
              file: 'a.spec.ts',
              specs: [
                {
                  title: 'reads build-info',
                  tests: [
                    {
                      status: 'unexpected',
                      results: [
                        {
                          status: 'failed',
                          errors: [{ message: 'publication changed' }],
                          attachments: [
                            {
                              name: 'verified-client-release-change',
                              body: Buffer.from(JSON.stringify({ before, after })).toString(
                                'base64'
                              ),
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        });
      writeFileSync(join(dir, 'report.json'), mismatch(expected, live));
      writeFileSync(join(dir, 'skew.json'), mismatch(live, newer));
      writeFileSync(
        npx,
        `#!/bin/sh
if [ "$LIVE_SHA" = "${live}" ]; then
  cp skew.json "$PLAYWRIGHT_JSON_OUTPUT_NAME"
  exit 1
fi
if [ -n "$SKIPPED" ]; then
  echo '{"stats":{"expected":0,"skipped":1,"unexpected":0,"flaky":0},"errors":[]}' > "$PLAYWRIGHT_JSON_OUTPUT_NAME"
  exit 0
fi
echo '{"stats":{"expected":1,"skipped":0,"unexpected":0,"flaky":0},"errors":[]}' > "$PLAYWRIGHT_JSON_OUTPUT_NAME"
[ "$LIVE_SHA" = "${newer}" ] && [ "$(cat tests/e2e/a.spec.ts)" = three ] && [ "$(cat scripts/ci/await-engine-gameplay.mjs)" = three ] && [ "$(cat scripts/ci/platform-freeze-window.mjs)" = three ] && [ -z "$REAL_DEFECT" ]
`
      );
      expect(runAligned({})).toBe(NON_VERDICT_EXIT);
      expect(readFileSync(join(dir, 'tests/e2e/a.spec.ts'), 'utf8')).toBe('one');
      for (const name of ['await-engine-gameplay', 'platform-freeze-window']) {
        expect(readFileSync(join(dir, 'scripts/ci', name + '.mjs'), 'utf8')).toBe('one');
      }
      align(retained, ...paths);
      expect(runAligned({ REAL_DEFECT: '1' })).toBe(REPRODUCED_EXIT);
      expect(runAligned({ DISAGREE: '1' })).toBe(1);
      expect(runAligned({ SKIPPED: '1' })).toBe(1);
      const mixed = JSON.parse(mismatch(live, newer));
      mixed.suites[0].specs[0].tests[0].results[0].errors.push({ message: 'cleanup failed' });
      writeFileSync(join(dir, 'skew.json'), JSON.stringify(mixed));
      expect(runAligned({})).toBe(REPRODUCED_EXIT);
      // A Terms change after global setup blocked 95 routes in run 52221626345.
      // The successor must run every route, including ones never reached.
      const attempts = join(dir, 'attempts');
      writeFileSync(
        join(dir, 'scripts/ci/classify-superseded-failure.mjs'),
        `import { existsSync } from 'node:fs';
         const advanced = existsSync('attempts') && !process.env.STABLE;
         console.log(JSON.stringify({actual: advanced ? '${newer}' : '${expected}'}));
         process.exit(advanced ? 3 : 1);`
      );
      writeFileSync(
        npx,
        `#!/bin/sh
echo "$LIVE_SHA $*" >> attempts
echo '{"stats":{"expected":22,"skipped":0,"unexpected":0,"flaky":0},"errors":[]}' > "$PLAYWRIGHT_JSON_OUTPUT_NAME"
if [ -n "$SKIPPED" ]; then echo '{"stats":{"expected":0,"skipped":22}}' > "$PLAYWRIGHT_JSON_OUTPUT_NAME"; fi
[ "$LIVE_SHA" = "${newer}" ] && [ -z "$REAL_DEFECT" ]
`
      );
      const routes = ['tests/e2e/routes', '--output=test-results/sweep'];
      for (const [env, exit, count] of [
        [{ STABLE: '1' }, 1, 1],
        [{ REAL_DEFECT: '1' }, 1, 2],
        [{ SKIPPED: '1' }, 1, 2],
        [{}, 0, 2],
      ] as const) {
        rmSync(attempts, { force: true });
        expect(run(env, true, routes)).toBe(exit);
        const lines = readFileSync(attempts, 'utf8').trim().split('\n');
        expect(lines).toHaveLength(count);
        expect(lines[0]).toContain('--max-failures=3');
        if (count === 2) {
          expect(lines[1]).toBe(
            `${newer} playwright test tests/e2e/routes --output=test-results/sweep-successor --max-failures=3`
          );
          expect(readFileSync(join(dir, 'report.json.runtime'), 'utf8').trim()).toBe(newer);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pins the late journeys and sweep and rechecks against the runtime each tested', () => {
    const run = WORKFLOW.slice(
      WORKFLOW.indexOf('run_suite () {'),
      WORKFLOW.indexOf('run_suite customization-realtime.json')
    );
    expect(run).toContain(
      'gameplay-hero-celebration.json|table-management.json|daily-missions.json|sweep.json)'
    );
    expect(run).toContain('recheck-superseded-failures.mjs --start "e2e-report/$json"');
    expect(run).toContain('read -r suite_sha < "$receipt" || return 1');
    expect(run).toContain('--expected "$suite_sha" -- $flags');
    expect(run).toContain('started at $suite_sha');
    expect(run).toMatch(/tests\/e2e\/routes .*then\s+return "\$suite_rc"/);
  });

  it('aligns the single-use iPhone journey before acceptance and propagates its exit', () => {
    const step = WORKFLOW.slice(
      WORKFLOW.indexOf('id: first_run\n'),
      WORKFLOW.indexOf('Hard-delete the isolated first-run')
    );
    expect(step).toContain('LIVE_SHA: ${{ steps.live.outputs.sha }}');
    expect(step).toContain('recheck-superseded-failures.mjs --start "$report"');
    expect(step).toContain(
      '--expected "$LIVE_SHA" -- tests/e2e/production-first-run-iphone.spec.ts'
    );
    expect(step).toContain(
      '--project=webkit-first-run --reporter=line,json --workers=1 --retries=0 || status=$?'
    );
    expect(step).toContain('first-run-iphone.json (started at $runtime)');
    expect(step).toContain('exit "$status"');
  });

  it('every superseded classification in post-deploy-e2e.yml goes through the re-check', () => {
    expect(WORKFLOW).not.toContain('scripts/ci/classify-superseded-failure.mjs');
    const calls =
      WORKFLOW.match(/scripts\/ci\/recheck-superseded-failures\.mjs --report \S+/g) || [];
    // Six since 2026-12-17: the sweep shard job carries the client job's
    // run_suite verbatim (tests/the-sweep-shards-cover-every-suite.law.test.ts).
    // Seven since 2026-12-24: the live-table step had no answer for a publish
    // that landed inside it (run 51657307916).
    expect(calls).toHaveLength(7);
    for (const report of [
      'e2e-report/lightning-operator.json',
      'e2e-report/live-table-realtime.json',
      'e2e-report/cashier.json',
      'e2e-report/cashier-statements.json',
      'e2e-report/club-data.json',
      '"e2e-report/$json"',
    ])
      expect(calls).toContain(`scripts/ci/recheck-superseded-failures.mjs --report ${report}`);
  });
});
