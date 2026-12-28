/**
 * LAW (2026-12-28): EVERY SETUP FILE OF THE SERVER SUITE LOADS IN THE CONTAINER THE CERTIFICATE RUNS ENGINE TESTS IN.
 *
 * The last step of a Backup Engine certificate (server/standby/qualify-tournament-freeze-fixes.py) runs a list of engine
 * tests in a container that holds only part of the repository. #14870 added a setup file that reads scripts/ when it
 * loads. Every check before the merge ran in a whole checkout and was green; in that container no test loaded, and
 * every build was refused until the repair. No check before a merge had ever run the setup in that layout.
 *
 * Here the step's own test list runs in the step's own layout. Both are read from the step's file, never typed again:
 * what it takes out of the commit (ARCHIVE_PATHS) less what its Node image leaves out (DOCKERIGNORE_EXCLUDES and
 * NODE_DOCKERIGNORE_EXTRA_EXCLUDES). A setup file, or one of those tests, that needs anything else is red here.
 * Root cause: docs/horse-root-causes.d/a-setup-file-refused-every-certificate.md.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const STEP = join(REPOSITORY, 'server/standby/qualify-tournament-freeze-fixes.py');

/** The step's own constants, as Python holds them. */
const step = JSON.parse(
  execFileSync(
    'python3',
    [
      '-B',
      '-c',
      [
        'import importlib.util, json, sys',
        's = importlib.util.spec_from_file_location("step", sys.argv[1])',
        'm = importlib.util.module_from_spec(s); s.loader.exec_module(m)',
        'print(json.dumps(dict(archive=m.ARCHIVE_PATHS, left_out=m.DOCKERIGNORE_EXCLUDES + m.NODE_DOCKERIGNORE_EXTRA_EXCLUDES, tests=m.TESTS)))',
      ].join('\n'),
      STEP,
    ],
    { encoding: 'utf8' }
  )
) as { archive: string[]; left_out: string[]; tests: string[] };
/** Every test the step can run: its list, and those it adds for a satellite. */
const TESTS = [
  ...new Set(
    [...readFileSync(STEP, 'utf8').matchAll(/'(src\/[^']+\.test\.ts)'/g)].map((match) => match[1])
  ),
];

describe('the setup files of the server suite, in the layout of the certificate container', () => {
  let tree = '';
  beforeAll(() => {
    tree = mkdtempSync(join(tmpdir(), 'certificate-layout-'));
    const paths = [
      ...step.archive.filter((path) => !step.left_out.includes(`/${path}`)),
      ...step.left_out.map((path) => `:(exclude)${path.slice(1)}`),
    ];
    execFileSync('sh', ['-c', 'git archive HEAD -- "$@" | tar -x -C "$0"', tree, ...paths], {
      cwd: REPOSITORY,
    });
    symlinkSync(join(REPOSITORY, 'server/node_modules'), join(tree, 'server/node_modules'));
  });
  afterAll(() => {
    if (tree) rmSync(tree, { recursive: true, force: true });
  });

  it('the layout is the step’s: the server, and neither scripts/ nor docs/', () => {
    expect(step.left_out).toEqual(expect.arrayContaining(['/scripts', '/docs']));
    expect(existsSync(join(tree, 'server/vitest.config.ts'))).toBe(true);
    for (const path of step.left_out) expect(existsSync(join(tree, path)), path).toBe(false);
    expect(TESTS).toEqual(expect.arrayContaining(step.tests));
  });

  it('every test of the step loads there and passes', () => {
    const run = spawnSync(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', ...TESTS, '--reporter=json'],
      {
        cwd: join(tree, 'server'),
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        env: {
          ...process.env,
          VITEST: undefined,
          VITEST_MODE: undefined,
          SERVER_TIMING_LAWS: undefined,
          SERVER_TEST_SCOPE: undefined,
          SERVER_TEST_FILES: undefined,
          VITEST_MAX_FORKS: '2',
          VITEST_MIN_FORKS: '1',
        },
      }
    );
    const said = `${run.stdout.slice(-3_000)}\n${run.stderr.slice(-3_000)}`;
    expect(run.stdout, said).toContain('{"numTotalTestSuites"');
    const report = JSON.parse(run.stdout.slice(run.stdout.indexOf('{"numTotalTestSuites"'))) as {
      success: boolean;
      numPassedTests: number;
      numFailedTests: number;
      numPendingTests: number;
      testResults: { name: string; status: string; message: string }[];
    };
    expect(
      report.testResults
        .filter((file) => file.status !== 'passed')
        .map((f) => `${f.name}: ${f.message}`)
    ).toEqual([]);
    expect(report.testResults).toHaveLength(TESTS.length);
    expect(report).toMatchObject({ success: true, numFailedTests: 0, numPendingTests: 0 });
    expect(report.numPassedTests).toBeGreaterThan(TESTS.length);
  }, 300_000);
});
