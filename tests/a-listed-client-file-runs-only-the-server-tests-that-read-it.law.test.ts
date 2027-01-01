/**
 * LAW: a pull request that changes a client file a server test reads, and
 * nothing else server-bound, runs the server tests that read that file and
 * not the rest of the server side of CI. Every doubt runs all of it.
 *
 * `scripts/ci/server-tests-client-inputs.json` maps each such client file to
 * the tests that read it. Until 2026-12-25 the classifier used only its keys:
 * a change to any of them set `server`, which bought PostgreSQL accounting on
 * ten machines, every engine test that reads the repository, the Dockerfile
 * smoke and the shared browser build. 98 of 370 client merges in 14 days paid
 * for it, 80 of them for src/pages/TablePage.tsx (#14402: 35 minutes and 418
 * machine minutes, against 21 and 323 for #14417).
 *
 * This pins the route (which jobs a listed-only diff admits), that it is
 * closed to every doubt (an unreadable list, an incomplete diff, a branch
 * whose classifier does not publish the answer, another server-bound path),
 * that the required Server Engine check accepts only a passing run of exactly
 * those tests, and that a server test cannot read a listed file without being
 * named as its reader.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { admission } from './helpers/ciShards';
import {
  classifyChangedPaths,
  engineSuiteChanged,
  listedClientServerTests,
  serverTestsClientInputs,
  // @ts-expect-error ESM CI script tested through its public exports.
} from '../scripts/ci/classify-ci-changes.mjs';
import {
  listedTestsFor,
  readReport,
  unprovenTests,
  // @ts-expect-error ESM CI script tested through its public exports.
} from '../scripts/ci/run-listed-client-server-tests.mjs';
// @ts-expect-error ESM CI script tested through its public exports.
import { docsReaderPlan } from '../scripts/ci/run-docs-readers.mjs';

const ROOT = resolve(__dirname, '..');
const SERVER = join(ROOT, 'server');
// The client suite's machine installs only the root packages. Either Vitest will
// do for the scratch copies below; neither is fetched from the network.
const VITEST_MODULES = existsSync(join(SERVER, 'node_modules/vitest'))
  ? join(SERVER, 'node_modules')
  : join(ROOT, 'node_modules');
const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const {
  accounting_postgres: accounting,
  server_shards: shards,
  server_repository_readers: readers,
  server_listed_client_tests: listedJob,
  server_dockerfile_smoke: dockerSmoke,
  'css-beats-build': browserBuild,
  'css-beats-e2e': browser,
  server: gate,
} = ci.jobs;
const { files } = serverTestsClientInputs(ROOT) as { files: Record<string, string[]> };
const TABLE_PAGE = 'src/pages/TablePage.tsx';

/** A list in a scratch root, for the answers that depend on what the list says. */
const rootWithList = (content: string | null) => {
  const root = mkdtempSync(join(tmpdir(), 'listed-client-'));
  if (content !== null) {
    mkdirSync(join(root, 'scripts/ci'), { recursive: true });
    writeFileSync(join(root, 'scripts/ci/server-tests-client-inputs.json'), content);
  }
  return root;
};

describe('what the classifier answers', () => {
  it('a listed client file alone names exactly the tests that read it', () => {
    const answer = listedClientServerTests([TABLE_PAGE]);
    expect(answer.only).toBe(true);
    expect(answer.paths).toEqual([TABLE_PAGE]);
    expect(answer.tests).toEqual([...files[TABLE_PAGE]].sort());
    expect(answer.tests.length).toBeGreaterThan(0);
  });

  // The file lists of client pull requests as they are really made: the page,
  // its styles, a client test and a changelog line.
  it('stays listed-only beside ordinary client, test and docs paths', () => {
    const answer = listedClientServerTests([
      TABLE_PAGE,
      'src/pages/TablePage.module.css',
      'src/components/table/ActionBar.tsx',
      'tests/unit/tablePageLayout.test.ts',
      'docs/changelog/2026-12-25-a-table-change.md',
    ]);
    expect(answer.only).toBe(true);
    expect(answer.paths).toEqual([TABLE_PAGE]);
  });

  it('two listed files run the readers of both, once each', () => {
    const answer = listedClientServerTests([TABLE_PAGE, 'src/services/GameServerAPI.ts']);
    const both = new Set([...files[TABLE_PAGE], ...files['src/services/GameServerAPI.ts']]);
    expect(answer.only).toBe(true);
    expect(answer.tests).toEqual([...both].sort());
  });

  it.each([
    ['an engine source file', 'server/src/engine/ServerTableEngine.ts'],
    ['a migration', 'supabase/migrations/20261225000000_a_change.sql'],
    ['an accounting harness', 'scripts/dev/test-accounting-delivery.sh'],
    ['the workflow', '.github/workflows/ci.yml'],
    ['the classifier', 'scripts/ci/classify-ci-changes.mjs'],
    ['a package manifest', 'package-lock.json'],
    ['the list itself', 'scripts/ci/server-tests-client-inputs.json'],
  ])('%s beside a listed file keeps the whole server side', (_name, other) => {
    expect(classifyChangedPaths([TABLE_PAGE, other]).server).toBe(true);
    expect(listedClientServerTests([TABLE_PAGE, other])).toEqual({
      only: false,
      paths: [],
      tests: [],
    });
  });

  it('a change to the list, its builder or the runner runs the eight shards, which prove the list', () => {
    for (const path of [
      'scripts/ci/server-tests-client-inputs.json',
      'scripts/ci/server-tests-client-inputs.mjs',
      'scripts/ci/run-listed-client-server-tests.mjs',
      'server/src/testing/aServerTestThatReadsClientSourceIsRegistered.ts',
    ]) {
      const flags = classifyChangedPaths([path]);
      expect(flags.server, path).toBe(true);
      expect(flags.tests, path).toBe(true);
      expect(engineSuiteChanged([path]), path).toBe(true);
    }
  });

  it('a client file that is not listed has nothing to answer', () => {
    expect(classifyChangedPaths(['src/pages/LobbyPage.tsx']).server).toBe(false);
    expect(listedClientServerTests(['src/pages/LobbyPage.tsx']).only).toBe(false);
  });

  it('`server` still says yes for every listed path, so a reader of `server` alone runs everything', () => {
    for (const entry of Object.keys(files)) {
      const path = entry.endsWith('/') ? `${entry}AnyFile.ts` : entry;
      expect(classifyChangedPaths([path]).server, entry).toBe(true);
      expect(engineSuiteChanged([path]), entry).toBe(false);
    }
  });

  it('a list that cannot be read, or that names no proper reader, answers "the whole server side"', () => {
    const roots: string[] = [];
    const answer = (content: string | null) => {
      const root = rootWithList(content);
      roots.push(root);
      return listedClientServerTests([TABLE_PAGE], root).only;
    };
    const list = (readers: unknown) => JSON.stringify({ files: { [TABLE_PAGE]: readers } });
    try {
      expect(answer(list(['server/src/a.test.ts'])), 'a proper list').toBe(true);
      expect(answer(null), 'no list').toBe(false);
      expect(answer('{ not json'), 'malformed').toBe(false);
      expect(answer(JSON.stringify({ files: [] })), 'files is not a map').toBe(false);
      expect(answer(list([])), 'no reader').toBe(false);
      expect(answer(list('server/src/a.test.ts')), 'readers not a list').toBe(false);
      expect(answer(list([7])), 'a reader that is not a path').toBe(false);
      expect(answer(list(['tests/unit/a.test.ts'])), 'a reader outside server/src').toBe(false);
      expect(answer(list(['server/src/../../x.test.ts'])), 'a reader that climbs out').toBe(false);
      expect(answer(list(['server/src/a.test.ts --shard=1/9'])), 'a reader with an option').toBe(
        false
      );
    } finally {
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
  });

  it('a path list that is not one answers "the whole server side"', () => {
    for (const paths of [null, undefined, 'src/pages/TablePage.tsx', [TABLE_PAGE, ''], [7]])
      expect(listedClientServerTests(paths as never).only, String(paths)).toBe(false);
  });

  // The command-line half: an incomplete diff publishes "no", a complete one the answer.
  it('publishes the answer for a complete diff and "no" for one it could not read', () => {
    const source = readFileSync(join(ROOT, 'scripts/ci/classify-ci-changes.mjs'), 'utf8');
    expect(source).toMatch(
      /const listed = result\.complete\s*\?\s*listedClientServerTests\(result\.paths\)\s*:\s*\{ only: false, paths: \[\], tests: \[\] \};/
    );
    expect(source).toContain('listed_client_only: listed.only,');
    expect(source).toContain('listed_client_paths: JSON.stringify(listed.paths),');
    const out = join(mkdtempSync(join(tmpdir(), 'classifier-output-')), 'output');
    writeFileSync(out, '');
    try {
      const run = spawnSync('node', ['scripts/ci/classify-ci-changes.mjs'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: out, CI_BASE_SHA: 'not-a-sha', CI_HEAD_SHA: '' },
      });
      expect(run.status, run.stderr).toBe(0);
      const published = readFileSync(out, 'utf8');
      expect(published).toContain('server=true\n');
      expect(published).toContain('engine=true\n');
      expect(published).toContain('listed_client_only=false\n');
      expect(published).toContain('listed_client_paths=[]\n');
    } finally {
      rmSync(resolve(out, '..'), { recursive: true, force: true });
    }
  });
});

describe('what the workflow runs', () => {
  const admits = (job: any, outputs: Record<string, string>, result = 'success') =>
    new Function('needs', 'github', 'cancelled', `return Boolean(${job.if.replace(/\s+/g, ' ')});`)(
      {
        changes: {
          result,
          outputs: {
            src: 'true',
            engine: '',
            listed_client_only: '',
            listed_client_paths: '',
            head_current: 'true',
            ...outputs,
          },
        },
      },
      { event_name: 'pull_request', event: { schedule: '' } },
      () => false
    );
  // [accounting, the eight shards, the repository readers, the listed tests, the Dockerfile smoke, the shared browser build]
  const lane = (outputs: Record<string, string>, result?: string) =>
    [accounting, shards, readers, listedJob, dockerSmoke, browserBuild].map((job) =>
      admits(job, outputs, result)
    );

  it('publishes the two answers of the branch classifier', () => {
    expect(ci.jobs.changes.outputs.listed_client_only).toBe(
      '${{ steps.f.outputs.listed_client_only }}'
    );
    expect(ci.jobs.changes.outputs.listed_client_paths).toBe(
      '${{ steps.f.outputs.listed_client_paths }}'
    );
  });

  it('a listed-only diff runs the listed tests and nothing else of the server side', () => {
    expect(lane({ server: 'true', engine: 'false', listed_client_only: 'true' })).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it('every doubt runs what it ran before', () => {
    const whole = [true, false, true, false, true, true];
    const everything = [true, true, false, false, true, true];
    expect(lane({ server: 'true', engine: 'false', listed_client_only: 'false' })).toEqual(whole);
    expect(lane({ server: 'true', engine: 'false' }), 'a branch cut before this answer').toEqual(
      whole
    );
    expect(lane({ server: 'true', engine: 'false', listed_client_only: 'yes' })).toEqual(whole);
    expect(lane({ server: 'true' }), 'a branch cut before `engine`').toEqual(everything);
    // An answer no honest classifier gives is not a reason to skip accounting.
    expect(lane({ server: 'true', engine: 'true', listed_client_only: 'true' })).toEqual([
      true,
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(lane({ server: 'true', listed_client_only: 'true' }), 'no engine answer').toEqual([
      true,
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(
      lane({ server: '', listed_client_only: 'true' }, 'failure'),
      'an unreadable diff'
    ).toEqual([true, true, false, false, true, false]);
    expect(lane({ server: 'false', engine: 'false', listed_client_only: 'true' })).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      lane({ server: 'true', engine: 'false', listed_client_only: 'true', head_current: 'false' }),
      'superseded'
    ).toEqual([false, false, false, false, false, false]);
  });

  it('the listed job runs the script on the changed listed paths, with a bounded checkout', () => {
    const steps = listedJob.steps as any[];
    const run = steps.find((step) => (step.run ?? '').includes('run-listed-client-server-tests'));
    expect(run.run.trim()).toBe('node scripts/ci/run-listed-client-server-tests.mjs');
    expect(run.env.LISTED_CLIENT_PATHS).toBe('${{ needs.changes.outputs.listed_client_paths }}');
    expect(steps[0].uses).toMatch(/^actions\/checkout@/);
    expect(steps[0]['timeout-minutes']).toBeLessThanOrEqual(10);
    expect(listedJob['timeout-minutes']).toBeLessThanOrEqual(30);
    expect(listedJob.strategy).toBeUndefined();
  });

  it('the browser shards build for themselves on a listed-only diff, as on any client diff', () => {
    const gated = (browser.steps as any[]).filter((step) =>
      String(step.if ?? '').includes('needs.changes.outputs.server')
    );
    expect(gated.length).toBeGreaterThanOrEqual(5);
    const outputs = (server: string, listed: string) => ({
      changes: { outputs: { server, listed_client_only: listed } },
    });
    for (const step of gated) {
      // The second try of the build download runs only after a first one that failed.
      const tried = { browser_build_load: { outcome: 'failure' } };
      const on = (server: string, listed: string) =>
        new Function('needs', 'steps', `return Boolean(${step.if});`)(
          outputs(server, listed),
          tried
        );
      // A listed-only diff takes the same side as a diff with no server change.
      expect(on('true', 'true'), step.name).toBe(on('false', ''));
      // And every other server diff takes the other one.
      expect(on('true', ''), step.name).toBe(!on('false', ''));
      expect(on('true', 'false'), step.name).toBe(!on('false', ''));
    }
  });
});

describe('the required Server Engine check', () => {
  const step = (name: RegExp) => (gate.steps as any[]).find((s) => name.test(s.name));
  const verdict = (script: string, env: Record<string, string>) =>
    spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH!, ...env },
    });
  const suites = step(/Every shard and real PostgreSQL accounting passed/);
  const smoke = step(/Server Dockerfile built/);
  const listedOnly = {
    CI_EVENT_NAME: 'pull_request',
    DIFF_RESULT: 'success',
    SERVER_CHANGED: 'true',
    ENGINE_CHANGED: 'false',
    HEAD_CURRENT: 'true',
    LISTED_ONLY: 'true',
    MATRIX_RESULT: 'skipped',
    READERS_RESULT: 'skipped',
    ACCOUNTING_RESULT: 'skipped',
    LISTED_RESULT: 'success',
  };

  it('waits for the listed job and reads its result', () => {
    expect(gate.needs).toContain('server_listed_client_tests');
    expect(admission(gate.if)).toBe('always()');
    expect(suites.env.LISTED_RESULT).toBe('${{ needs.server_listed_client_tests.result }}');
    expect(suites.env.LISTED_ONLY).toBe('${{ needs.changes.outputs.listed_client_only }}');
  });

  it('accepts a listed-only diff only on a passing run of the listed tests', () => {
    const passed = verdict(suites.run, listedOnly);
    expect(passed.status, passed.stdout + passed.stderr).toBe(0);
    for (const LISTED_RESULT of ['skipped', 'failure', 'cancelled', ''])
      expect(verdict(suites.run, { ...listedOnly, LISTED_RESULT }).status, LISTED_RESULT).toBe(1);
  });

  it('refuses every other way of skipping accounting or the engine tests', () => {
    const refused = (env: Record<string, string>, why: string) =>
      expect(verdict(suites.run, { ...listedOnly, ...env }).status, why).toBe(1);
    refused({ LISTED_ONLY: '' }, 'a branch that does not publish the answer');
    refused({ LISTED_ONLY: 'false' }, 'a diff that is not listed-only');
    refused({ LISTED_ONLY: '', LISTED_RESULT: 'skipped' }, 'nothing ran at all');
    refused({ DIFF_RESULT: 'failure' }, 'a diff that could not be read');
    refused({ ENGINE_CHANGED: 'true' }, 'an engine change');
    refused({ ENGINE_CHANGED: '' }, 'no engine answer');
    refused({ ACCOUNTING_RESULT: 'failure' }, 'accounting ran and failed');
    refused({ ACCOUNTING_RESULT: 'cancelled' }, 'accounting was cancelled');
    refused({ READERS_RESULT: 'failure' }, 'the readers ran and failed');
    refused({ MATRIX_RESULT: 'failure' }, 'the shards ran and failed');
    refused({ CI_EVENT_NAME: 'schedule', DIFF_RESULT: 'skipped' }, 'the scheduled run');
  });

  it('still passes what passed before, and the listed job is no stand-in there', () => {
    const whole = {
      ...listedOnly,
      LISTED_ONLY: 'false',
      LISTED_RESULT: 'skipped',
      READERS_RESULT: 'success',
      ACCOUNTING_RESULT: 'success',
    };
    expect(verdict(suites.run, whole).status).toBe(0);
    expect(verdict(suites.run, { ...whole, LISTED_ONLY: '' }).status).toBe(0);
    expect(
      verdict(suites.run, { ...whole, ENGINE_CHANGED: 'true', MATRIX_RESULT: 'success' }).status
    ).toBe(0);
    expect(verdict(suites.run, { ...whole, ACCOUNTING_RESULT: 'skipped' }).status).toBe(1);
    expect(verdict(suites.run, { ...whole, READERS_RESULT: 'skipped' }).status).toBe(1);
    expect(verdict(suites.run, { ...whole, LISTED_RESULT: 'success' }).status).toBe(1);
    const noServer = {
      ...whole,
      SERVER_CHANGED: 'false',
      READERS_RESULT: 'skipped',
      ACCOUNTING_RESULT: 'skipped',
    };
    expect(verdict(suites.run, noServer).status).toBe(0);
    const superseded = { ...listedOnly, HEAD_CURRENT: 'false', LISTED_RESULT: 'skipped' };
    expect(verdict(suites.run, superseded).status).toBe(0);
  });

  it('lets the Dockerfile smoke skip for a listed-only diff and for nothing new', () => {
    const env = {
      CI_EVENT_NAME: 'pull_request',
      DIFF_RESULT: 'success',
      SERVER_CHANGED: 'true',
      HEAD_CURRENT: 'true',
      LISTED_ONLY: 'true',
      ENGINE_CHANGED: 'false',
      DOCKER_SMOKE_RESULT: 'skipped',
    };
    expect(smoke.env.LISTED_ONLY).toBe('${{ needs.changes.outputs.listed_client_only }}');
    expect(verdict(smoke.run, env).status).toBe(0);
    expect(verdict(smoke.run, { ...env, LISTED_ONLY: '' }).status).toBe(1);
    expect(verdict(smoke.run, { ...env, LISTED_ONLY: 'false' }).status).toBe(1);
    expect(verdict(smoke.run, { ...env, ENGINE_CHANGED: 'true' }).status).toBe(1);
    expect(verdict(smoke.run, { ...env, ENGINE_CHANGED: '' }).status).toBe(1);
    expect(verdict(smoke.run, { ...env, DIFF_RESULT: 'failure' }).status).toBe(1);
    expect(verdict(smoke.run, { ...env, DOCKER_SMOKE_RESULT: 'failure' }).status).toBe(1);
  });
});

describe('the job that runs the listed tests', () => {
  it('maps the changed paths through the list of the tree it tests', () => {
    const plan = listedTestsFor(JSON.stringify([TABLE_PAGE]), ROOT);
    expect(plan).toEqual({ ok: true, tests: [...files[TABLE_PAGE]].sort(), unlisted: [] });
    const gone = listedTestsFor(JSON.stringify([TABLE_PAGE, 'src/pages/NoLongerListed.tsx']), ROOT);
    expect(gone.ok).toBe(true);
    expect(gone.unlisted).toEqual(['src/pages/NoLongerListed.tsx']);
  });

  it('refuses anything that is not a clean list of client paths', () => {
    for (const raw of ['', '[]', 'null', '{"a":1}', '[7]', '["server/src/a.ts"]', '["../x"]', 'x'])
      expect(listedTestsFor(raw, ROOT).ok, raw).toBe(false);
    const roots = [
      rootWithList(null),
      rootWithList(JSON.stringify({ files: { [TABLE_PAGE]: ['server/src/missing.test.ts'] } })),
      rootWithList(JSON.stringify({ files: { [TABLE_PAGE]: ['server/src/a.test.ts -t x'] } })),
      rootWithList(JSON.stringify({ files: { [TABLE_PAGE]: [] } })),
    ];
    try {
      for (const root of roots)
        expect(listedTestsFor(JSON.stringify([TABLE_PAGE]), root).ok, root).toBe(false);
    } finally {
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
  });

  it('a listed test that ran nowhere, or did not pass, is a failure', () => {
    const file = (name: string, status = 'passed', assertion = 'passed') => ({
      name: join(ROOT, name),
      status,
      assertionResults: [{ status: assertion }],
    });
    const a = 'server/src/a.test.ts';
    const b = 'server/src/b.law.test.ts';
    const report = (...testResults: unknown[]) => ({ testResults });
    expect(unprovenTests([a, b], [report(file(b)), report(file(a))], ROOT)).toEqual([]);
    expect(unprovenTests([a, b], [report(), report(file(a))], ROOT)).toEqual([`${b}: did not run`]);
    expect(unprovenTests([a], [report(file(a, 'failed', 'failed'))], ROOT)).toEqual([
      `${a}: did not pass`,
    ]);
    expect(unprovenTests([a], [report(file(a, 'passed', 'skipped'))], ROOT)).toEqual([
      `${a}: did not pass`,
    ]);
    expect(unprovenTests([a], [report(file(a)), report(file(a, 'failed'))], ROOT)).toEqual([
      `${a}: did not pass`,
    ]);
    expect(unprovenTests([a], [null], ROOT)).toEqual(['a Vitest report could not be read']);
    expect(unprovenTests([a], [report(file(a)), report(file(b, 'failed'))], ROOT)).toEqual([
      `${b}: did not pass`,
    ]);
  });

  // The whole script, with real Vitest: neither reader is a timing law, so the
  // `alone` pass selects nothing and Vitest writes no report for it. That is
  // every change to src/pages/TablePage.tsx, and it must pass.
  it('passes when a pass has no test in it, and fails when a reader ran in neither', () => {
    const repo = mkdtempSync(join(tmpdir(), 'listed-run-'));
    const server = join(repo, 'server');
    const list = (...readers: string[]) =>
      writeFileSync(
        join(repo, 'scripts/ci/server-tests-client-inputs.json'),
        JSON.stringify({ files: { 'src/pages/Page.tsx': readers } })
      );
    const run = () =>
      spawnSync('node', ['scripts/ci/run-listed-client-server-tests.mjs'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          VITEST: undefined,
          NODE_ENV: 'test',
          RUNNER_TEMP: repo,
          LISTED_CLIENT_PATHS: '["src/pages/Page.tsx"]',
        },
      });
    const body = (value: string) =>
      `import { expect, it } from 'vitest';\nit('reads', () => expect(${value}).toBe(1));\n`;
    try {
      mkdirSync(join(repo, 'scripts/ci'), { recursive: true });
      mkdirSync(join(server, 'src'), { recursive: true });
      for (const script of ['run-listed-client-server-tests.mjs', 'classify-ci-changes.mjs'])
        copyFileSync(join(ROOT, 'scripts/ci', script), join(repo, 'scripts/ci', script));
      symlinkSync(VITEST_MODULES, join(server, 'node_modules'));
      for (const dir of [repo, server])
        writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
      writeFileSync(
        join(server, 'vitest.config.ts'),
        `const alone = process.env.SERVER_TIMING_LAWS === 'alone';
export default { test: alone
  ? { include: ['src/timing.test.ts'] }
  : { include: ['src/*.test.ts'], exclude: ['src/timing.test.ts', 'src/left-out.test.ts'] } };`
      );
      for (const name of ['a', 'timing', 'left-out'])
        writeFileSync(join(server, `src/${name}.test.ts`), body('1'));
      writeFileSync(join(server, 'src/red.test.ts'), body('2'));

      list('server/src/a.test.ts');
      const one = run();
      expect(one.stdout + one.stderr).toContain('No test files found');
      expect(one.status, one.stdout + one.stderr).toBe(0);
      list('server/src/a.test.ts', 'server/src/timing.test.ts');
      const both = run();
      expect(both.status, both.stdout + both.stderr).toBe(0);
      list('server/src/a.test.ts', 'server/src/left-out.test.ts');
      const nowhere = run();
      expect(nowhere.status).not.toBe(0);
      expect(nowhere.stderr).toContain('server/src/left-out.test.ts: did not run');
      list('server/src/red.test.ts');
      expect(run().status).not.toBe(0);
      writeFileSync(join(repo, 'cut-short.json'), '{ "testResults": [');
      expect(readReport(join(repo, 'cut-short.json'))).toBeNull();
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 180_000);

  it('runs the timing laws alone and the rest apart, and reads both reports', () => {
    const source = readFileSync(
      join(ROOT, 'scripts/ci/run-listed-client-server-tests.mjs'),
      'utf8'
    );
    expect(source).toContain("for (const mode of ['alone', 'apart'])");
    expect(source).toContain('SERVER_TIMING_LAWS: mode');
    expect(source).toContain('unprovenTests(plan.tests, reports)');
  });
});

describe('the list names every reader', () => {
  it('a server test that reads a listed file without being named under it fails, and is told what to add', () => {
    // In a copy, never in server/src (see a-database-change-runs-the-engine-tests-that-read-it).
    const repo = mkdtempSync(join(tmpdir(), 'unnamed-reader-'));
    const server = join(repo, 'server');
    const testing = join(server, 'src/testing');
    const setup = 'aServerTestThatReadsClientSourceIsRegistered.ts';
    const name = 'src/testing/zzUnnamedReader.test.ts';
    const run = (readers: string[]) => {
      writeFileSync(
        join(repo, 'scripts/ci/server-tests-client-inputs.json'),
        JSON.stringify({ files: { 'src/pages/Page.tsx': readers } })
      );
      return spawnSync('npx', ['vitest', 'run', name], {
        cwd: server,
        encoding: 'utf8',
        env: {
          ...process.env,
          VITEST: undefined,
          NODE_ENV: 'test',
          SERVER_TEST_CLIENT_READS_RECORD: '',
        },
      });
    };
    try {
      mkdirSync(testing, { recursive: true });
      mkdirSync(join(repo, 'scripts/ci'), { recursive: true });
      mkdirSync(join(repo, 'src/pages'), { recursive: true });
      writeFileSync(join(repo, 'src/pages/Page.tsx'), 'export const page = 1;\n');
      copyFileSync(join(SERVER, 'src/testing', setup), join(testing, setup));
      symlinkSync(VITEST_MODULES, join(server, 'node_modules'));
      for (const dir of [repo, server])
        writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
      writeFileSync(
        join(server, 'vitest.config.ts'),
        `export default { test: { setupFiles: ['./src/testing/${setup}'] } };`
      );
      writeFileSync(
        join(server, name),
        `import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('reads', () => expect(readFileSync('../src/pages/Page.tsx', 'utf8')).toContain('page'));
`
      );
      const unnamed = run(['server/src/another.test.ts']);
      expect(unnamed.status).not.toBe(0);
      expect(unnamed.stdout + unnamed.stderr).toContain('without being named as its reader');
      expect(unnamed.stdout + unnamed.stderr).toContain(`server/${name}`);
      const named = run(['server/src/another.test.ts', `server/${name}`]);
      expect(named.status, named.stdout + named.stderr).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  it('the server tests that read a changed doc still run on a listed-only diff', () => {
    const doc = ['doc', 's/horse-option-switch-state.json'].join('');
    const flags = classifyChangedPaths([TABLE_PAGE, doc]);
    expect(flags.server).toBe(true);
    expect(listedClientServerTests([TABLE_PAGE, doc]).only).toBe(true);
    expect(docsReaderPlan(ROOT, [doc], flags).server).toEqual([]);
    expect(docsReaderPlan(ROOT, [doc], flags, true).server.length).toBeGreaterThan(0);
    const source = readFileSync(join(ROOT, 'scripts/ci/run-docs-readers.mjs'), 'utf8');
    expect(source).toContain('listedClientServerTests(result.paths).only');
  });
});
