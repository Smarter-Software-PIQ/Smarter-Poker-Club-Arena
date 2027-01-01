// tests/unit/horseOptionSwitchSnapshotReaders.test.ts
// CHECK 13 OF THE SWITCH TOOL (scripts/ops/horse-option-switch-readers.mjs, 2026-12-24): the tests that read the
// committed switch snapshot run against the TARGET state before any write, and a failing test, or tests that could
// not be run, refuse the switch. A fixture repository holds one option whose switch-on breaks one law; the step runs
// on it with real git and a real test run, never on this checkout's files and never on a database.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  HEAVY_DOCS,
  HOSTED_SECONDS_PER_BUDGET_SECOND,
  LAID_OUT,
  READERS_REQUIRED_STATES,
  RUNS,
  SNAPSHOT_READERS_BUDGET_MS,
  dealtRuns,
  defaultRunSnapshotReaders,
  docsPathsFor,
  evaluateSnapshotReaders,
  failuresOfReport,
  readersRequired,
  mergeSummaries,
  notEachOnce,
  targetSnapshotText,
  workersPerRun,
} from '../../scripts/ops/horse-option-switch-readers.mjs';
import { SERVER_TEST, readersOf } from '../../scripts/ci/run-docs-readers.mjs';
import { runCli } from '../../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..', '..');
const STATE = 'docs/horse-option-switch-state.json';
const AT = { option: 'fixtureOptionBreaksALaw', targetState: 'on' };

describe('what the outcome of the readers means for a switch', () => {
  it('asks for the readers on every state that makes an option count or act, never on off or a rollback', () => {
    expect([...READERS_REQUIRED_STATES].sort()).toEqual(['on', 'on_shadow', 'shadow']);
    expect(readersRequired('on', false)).toBe(true);
    expect(readersRequired('on_shadow', false)).toBe(true);
    expect(readersRequired('shadow', false)).toBe(true);
    expect(readersRequired('off', false)).toBe(false);
    expect(readersRequired('on', true)).toBe(false);
  });

  it('writes the target row into the snapshot and leaves every other row as committed', () => {
    const before = JSON.stringify({
      schema: 'horse-option-switch-state/v1',
      asOfUtc: '2026-12-24T06:25:30.785Z',
      auditMax: 297,
      rows: { another: { state: 'on', auditId: 14, changedAt: '2026-11-15T23:32:41.284Z' } },
    });
    const after = JSON.parse(
      targetSnapshotText(before, { ...AT, nowIso: '2026-12-24T15:00:00.000Z' })
    );
    expect(after.rows.fixtureOptionBreaksALaw.state).toBe('on');
    expect(after.rows.another).toEqual(JSON.parse(before).rows.another);
    expect(after.auditMax).toBe(297);
    expect(() => targetSnapshotText('{"schema":"x"}', { ...AT, nowIso: 'x' })).toThrow();
    expect(() => targetSnapshotText('not json', { ...AT, nowIso: 'x' })).toThrow();
  });

  it('only tests that ran and all passed let the switch through', () => {
    expect(evaluateSnapshotReaders({ ran: true, total: 452, failed: [] }, AT)).toBeNull();
    for (const notRun of [
      null,
      undefined,
      {},
      { ran: false, reason: 'the readers did not finish inside 240 s' },
      { ran: 'yes', total: 3, failed: [] },
      { ran: true, total: 0, failed: [] },
      { ran: true, failed: [] },
      { ran: true, total: 3 },
    ]) {
      expect(evaluateSnapshotReaders(notRun as never, AT)?.code).toBe('SNAPSHOT_READERS_NOT_RUN');
    }
    const refusal = evaluateSnapshotReaders(
      {
        ran: true,
        total: 452,
        commit: 'a'.repeat(40),
        failed: [
          {
            file: 'server/src/engine/a.law.test.ts',
            tests: ['a law one', 'a law two'],
            message: '',
          },
          { file: 'server/src/engine/b.law.test.ts', tests: [], message: 'SyntaxError: x' },
        ],
      },
      AT
    );
    expect(refusal?.code).toBe('SNAPSHOT_READER_FAILS_ON_TARGET_STATE');
    expect(refusal?.reason).toContain('3 test(s) in 2 file(s)');
    expect(refusal?.reason).toContain('server/src/engine/a.law.test.ts: a law one | a law two');
    expect(refusal?.reason).toContain('b.law.test.ts: did not load (SyntaxError: x)');
    expect(refusal?.reason).toContain('fixtureOptionBreaksALaw = on');
  });

  it('a report that is not a test report is refused, never read as "no failures"', () => {
    expect(() => failuresOfReport(null)).toThrow();
    expect(() => failuresOfReport({ testResults: [] })).toThrow();
    expect(() => failuresOfReport({ numTotalTests: 3 })).toThrow();
    const read = failuresOfReport(
      {
        numTotalTests: 2,
        numPassedTests: 1,
        testResults: [
          { name: '/scratch/server/src/a.test.ts', status: 'passed', assertionResults: [] },
          {
            name: '/scratch/server/src/b.test.ts',
            status: 'failed',
            assertionResults: [
              { status: 'passed', fullName: 'b ok' },
              { status: 'failed', fullName: 'b breaks' },
            ],
          },
        ],
      },
      '/scratch/'
    );
    expect(read).toEqual({
      total: 2,
      passed: 1,
      failed: [{ file: 'server/src/b.test.ts', tests: ['b breaks'], message: '' }],
      skipped: [],
      ranFiles: 2,
      seconds: { 'server/src/a.test.ts': 0, 'server/src/b.test.ts': 0 },
      files: ['server/src/a.test.ts', 'server/src/b.test.ts'],
    });
  });

  it('the budget is bounded and a caller cannot make the step unbounded by leaving it out', () => {
    expect(SNAPSHOT_READERS_BUDGET_MS).toBeGreaterThanOrEqual(120_000);
    expect(SNAPSHOT_READERS_BUDGET_MS).toBeLessThanOrEqual(600_000);
  });
});

describe('the readers run in three runs at the same time, and all must be green', () => {
  it('deals every reader into exactly one run, by recorded time, an untimed one as a slow one', () => {
    const files = ['a', 'b', 'c', 'd', 'e'].map((x) => `server/src/${x}.test.ts`);
    const ms = { 'src/a.test.ts': 246_000, 'src/b.test.ts': 129_000, 'src/c.test.ts': 93_000 };
    const runs = dealtRuns(files, ms);
    expect(runs).toHaveLength(3);
    expect(runs.flatMap((run) => run.files).sort()).toEqual(files);
    expect(runs[0].files).toEqual([files[0]]);
    expect(runs[1].files).toEqual([files[1], files[4]]);
    expect(runs[2].files).toEqual([files[2], files[3]]);
    expect(dealtRuns([files[0]], ms)).toHaveLength(1);
    expect(dealtRuns([], ms)).toEqual([]);
  });
  it('the files that ran are compared by name: one left out and another in both is not a pass', () => {
    expect(notEachOnce(['a', 'b', 'c'], ['c', 'a', 'b'])).toBeNull();
    expect(notEachOnce(['a', 'b', 'c'], ['a', 'b'])).toContain('2 of the 3');
    const same = notEachOnce(['a', 'b', 'c'], ['a', 'b', 'b']);
    expect(same).toContain('not run: c');
    expect(same).toContain('run twice: b');
    expect(notEachOnce(['a'], ['a', 'x'])).toContain('not selected: x');
  });
  it('one failure in either run is a failure of the step, and nothing is counted twice', () => {
    const run = (file: string, failed: number) => ({
      total: 2,
      passed: 2 - failed,
      ranFiles: 1,
      failed: failed ? [{ file, tests: ['x'], message: '' }] : [],
      files: [file],
      seconds: { [file]: failed + 1 },
    });
    for (const [a, b] of [
      [1, 0],
      [0, 1],
    ]) {
      const both = mergeSummaries([run('one', a), run('two', b)]);
      expect(both).toMatchObject({ total: 4, passed: 3, ranFiles: 2, files: ['one', 'two'] });
      expect(both.failed).toHaveLength(1);
      expect(evaluateSnapshotReaders({ ran: true, ...both }, AT)?.code).toBe(
        'SNAPSHOT_READER_FAILS_ON_TARGET_STATE'
      );
    }
  });
  it('the runs do not crowd the machine: the caller states the workers of each, else a third of the cores', () => {
    expect(workersPerRun({ VITEST_MAX_FORKS: '4' }, 28)).toBe(4);
    expect(workersPerRun({}, 28)).toBe(9);
    expect(workersPerRun({ VITEST_MAX_FORKS: 'x' }, 1)).toBe(1);
  });
});

describe('the step on a fixture repository (real git, real test run, no database)', () => {
  let work: string;
  let repo: string;
  let scratchParent: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const run = (over: Record<string, unknown> = {}) =>
    defaultRunSnapshotReaders({
      ...AT,
      repoRoot: repo,
      ref: 'HEAD',
      serverModules: resolve(ROOT, 'node_modules'),
      scratchParent,
      budgetMs: 120_000,
      ...over,
    });

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'snapshot-readers-fixture-'));
    repo = join(work, 'repo');
    scratchParent = join(work, 'scratch');
    mkdirSync(join(repo, 'docs', 'evidence', 'named'), { recursive: true });
    mkdirSync(join(repo, 'docs', 'changelog'), { recursive: true });
    mkdirSync(join(repo, 'server', 'src'), { recursive: true });
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    writeFileSync(
      join(repo, STATE),
      `${JSON.stringify({ schema: 'horse-option-switch-state/v1', asOfUtc: null, auditMax: 1, rows: {} }, null, 2)}\n`
    );
    writeFileSync(join(repo, 'docs', 'evidence', 'named', 'a.md'), 'named\n');
    writeFileSync(join(repo, 'docs', 'evidence', 'unnamed.md'), 'heavy\n');
    writeFileSync(join(repo, 'docs', 'changelog', 'x.md'), 'heavy\n');
    writeFileSync(join(repo, 'scripts', 'x.mjs'), 'export {};\n');
    writeFileSync(join(repo, 'package.json'), '{"type":"module"}\n');
    writeFileSync(join(repo, 'tsconfig.json'), '{}\n');
    mkdirSync(join(repo, 'supabase', 'migrations'), { recursive: true });
    writeFileSync(join(repo, 'supabase', 'migrations', '1_a.sql'), 'select 1;\n');
    writeFileSync(join(repo, 'server', 'package.json'), '{"type":"module"}\n');
    // a law that decides on the snapshot through a helper declares it, as the 26 real ones do
    writeFileSync(
      join(repo, 'server', 'src', 'aFixtureLaw.law.test.ts'),
      [
        "import { execFileSync } from 'node:child_process';",
        "import { existsSync, readFileSync } from 'node:fs';",
        "import { expect, it } from 'vitest';",
        '// @reads-docs: docs/horse-option-switch-state.json docs/evidence/named',
        'const at = (p: string) => new URL(`../../${p}`, import.meta.url);',
        "const rows = JSON.parse(readFileSync(at(['docs', 'horse-option-switch-state.json'].join('/')), 'utf8')).rows;",
        "it('the fixture law holds while fixtureOptionBreaksALaw is not on', () => {",
        "  expect(rows.fixtureOptionBreaksALaw?.state ?? 'off').not.toBe('on');",
        '});',
        "it('the tree it runs on is the tested commit, with the docs it names and not the heavy ones', () => {",
        "  expect(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toMatch(/^[0-9a-f]{40}$/);",
        "  const unnamed = (p: string) => at(['do', 'cs/'].join('') + p);",
        "  expect(existsSync(unnamed('evidence/named/a.md'))).toBe(true);",
        "  expect(existsSync(unnamed('evidence/unnamed.md'))).toBe(false);",
        "  expect(existsSync(unnamed('changelog/x.md'))).toBe(false);",
        "  expect(readFileSync(at('supabase/migrations/1_a.sql'), 'utf8')).toBe('select 1;\\n');",
        '});',
        '',
      ].join('\n')
    );
    writeFileSync(
      join(repo, 'server', 'src', 'notAReader.test.ts'),
      "import { it } from 'vitest';\nit('is never selected', () => { throw new Error('ran'); });\n"
    );
    git('init', '-q');
    git('add', '.');
    git(
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-q',
      '--no-verify',
      '-m',
      'fixture'
    );
  }, 60_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('refuses the option whose switch-on breaks a law, by file and test name, and touches nothing', async () => {
    const outcome = await run();
    expect(outcome.ran).toBe(true);
    expect(outcome.files).toEqual(['server/src/aFixtureLaw.law.test.ts']);
    expect(outcome.total).toBe(2);
    expect(outcome.failed).toEqual([
      {
        file: 'server/src/aFixtureLaw.law.test.ts',
        tests: ['the fixture law holds while fixtureOptionBreaksALaw is not on'],
        message: '',
      },
    ]);
    const refusal = evaluateSnapshotReaders(outcome, AT);
    expect(refusal?.code).toBe('SNAPSHOT_READER_FAILS_ON_TARGET_STATE');
    expect(refusal?.reason).toContain(
      'the fixture law holds while fixtureOptionBreaksALaw is not on'
    );
    // the checkout's own snapshot is as committed, and the scratch folder is gone
    expect(JSON.parse(readFileSync(join(repo, STATE), 'utf8')).rows).toEqual({});
    expect(git('status', '--porcelain')).toBe('');
    expect(readdirSync(scratchParent)).toEqual([]);
  }, 180_000);

  it('passes another option on the same tree, and the same option in shadow', async () => {
    const other = await run({ option: 'anotherFixtureOption' });
    expect(other.ran).toBe(true);
    expect(other.failed).toEqual([]);
    expect(evaluateSnapshotReaders(other, { ...AT, option: 'anotherFixtureOption' })).toBeNull();
    const shadow = await run({ targetState: 'shadow' });
    expect(evaluateSnapshotReaders(shadow, { ...AT, targetState: 'shadow' })).toBeNull();
  }, 180_000);

  it('a layout stopped at any moment leaves nothing behind and nothing still writing', async () => {
    // The limit falls before, inside and after the layout. One folder left here failed three later cases (#15215).
    for (const budgetMs of [1, 5, 15, 30, 45, 60, 80]) {
      const outcome = await run({ budgetMs });
      expect(outcome.ran, `${budgetMs} ms`).toBe(false);
      expect(readdirSync(scratchParent), `${budgetMs} ms`).toEqual([]);
    }
    await new Promise((settled) => setTimeout(settled, 250));
    expect(readdirSync(scratchParent)).toEqual([]);
  }, 60_000);

  it('the layout runs git and tar directly: a shell between them outlives the limit', () => {
    const source = readFileSync(
      resolve(ROOT, 'scripts/ops/horse-option-switch-readers.mjs'),
      'utf8'
    );
    expect(source).not.toMatch(/spawnSync\(\s*['"](?:ba|z)?sh['"]/);
  });

  it('every way of not running is "not run": no commit, no packages, out of time, no reader', async () => {
    const cases = [
      await run({ ref: 'no-such-ref' }),
      await run({ serverModules: join(work, 'no-modules') }),
      await run({ budgetMs: 1 }),
    ];
    for (const outcome of cases) {
      expect(outcome.ran).toBe(false);
      expect(String(outcome.reason).length).toBeGreaterThan(10);
      expect(evaluateSnapshotReaders(outcome, AT)?.code).toBe('SNAPSHOT_READERS_NOT_RUN');
    }
    expect(cases[1].reason).toContain('holds no vitest');
    // a commit without one of the laid out paths is refused by name, never run on a smaller layout
    git('rm', '-q', '-r', '--cached', 'supabase/migrations');
    const tree = git('write-tree').trim();
    git('reset', '-q');
    const partial = git(
      ...['-c', 'user.name=f', '-c', 'user.email=f@example.invalid'],
      ...['commit-tree', tree, '-m', 'no migrations']
    ).trim();
    const missing = await run({ ref: partial });
    expect(missing.ran).toBe(false);
    expect(missing.reason).toContain('supabase/migrations is not in');
    expect(evaluateSnapshotReaders(missing, AT)?.code).toBe('SNAPSHOT_READERS_NOT_RUN');
    // a tree in which no test reads the snapshot is a broken selection, not an empty pass
    writeFileSync(
      join(repo, 'server', 'src', 'aFixtureLaw.law.test.ts'),
      "import { it } from 'vitest';\nit('x', () => {});\n"
    );
    git('add', '.');
    git(
      '-c',
      'user.name=f',
      '-c',
      'user.email=f@example.invalid',
      'commit',
      '-q',
      '--no-verify',
      '-m',
      'no reader'
    );
    const none = await run();
    expect(none.ran).toBe(false);
    expect(none.reason).toContain('no server test reads');
    expect(existsSync(scratchParent) ? readdirSync(scratchParent) : []).toEqual([]);
  }, 180_000);

  it('a timing law that fails beside the others is measured again alone; no other failure gets a second run', async () => {
    // the fixture grows the repository's rule: a config that honours SERVER_TIMING_LAWS=alone, and one timing law
    // whose cost test fails whenever it is not measured alone (a loaded machine, every time)
    writeFileSync(
      join(repo, 'server', 'vitest.config.ts'),
      [
        "import { defineConfig } from 'vitest/config';",
        "const alone = process.env.SERVER_TIMING_LAWS === 'alone';",
        "export default defineConfig({ test: alone ? { include: ['src/aTiming.law.test.ts'], fileParallelism: false } : {} });",
        '',
      ].join('\n')
    );
    mkdirSync(join(repo, 'server', 'src', 'testing'), { recursive: true });
    writeFileSync(join(repo, 'server', 'src', 'testing', 'timingLaws.ts'), 'export {};\n');
    const reader = (timing: boolean) =>
      [
        "import { readFileSync } from 'node:fs';",
        "import { expect, it } from 'vitest';",
        '// @reads-docs: docs/horse-option-switch-state.json',
        "const rows = JSON.parse(readFileSync(new URL('../../' + ['docs', 'horse-option-switch-state.json'].join('/'), import.meta.url), 'utf8')).rows;",
        ...(timing
          ? [
              "it('costs at most 1.5x, measured alone', () => { expect(process.env.SERVER_TIMING_LAWS).toBe('alone'); });",
            ]
          : []),
        "it('holds while fixtureOptionBreaksALaw is not on', () => { expect(rows.fixtureOptionBreaksALaw?.state ?? 'off').not.toBe('on'); });",
        '',
      ].join('\n');
    writeFileSync(join(repo, 'server', 'src', 'aTiming.law.test.ts'), reader(true));
    writeFileSync(join(repo, 'server', 'src', 'aFixtureLaw.law.test.ts'), reader(false));
    git('add', '.');
    git(
      '-c',
      'user.name=f',
      '-c',
      'user.email=f@example.invalid',
      'commit',
      '-q',
      '--no-verify',
      '-m',
      'gate'
    );
    // an option that breaks nothing: the cost test fails beside the other file, passes alone, and the step says so
    const ok = await run({ option: 'anotherFixtureOption' });
    expect(ok.ran).toBe(true);
    expect(ok.files).toEqual([
      'server/src/aFixtureLaw.law.test.ts',
      'server/src/aTiming.law.test.ts',
    ]);
    expect(ok).toMatchObject({
      total: 3,
      passed: 3,
      failed: [],
      remeasuredAlone: ['server/src/aTiming.law.test.ts'],
    });
    expect(evaluateSnapshotReaders(ok, { ...AT, option: 'anotherFixtureOption' })).toBeNull();
    // the option that breaks the law: the plain law's failure stands with no second run, and the timing law is
    // judged by its reading alone, where the broken property still fails and the cost test no longer does
    const bad = await run();
    expect(bad.ran).toBe(true);
    expect(bad.remeasuredAlone).toEqual([]);
    expect(bad.failed).toEqual([
      {
        file: 'server/src/aFixtureLaw.law.test.ts',
        tests: ['holds while fixtureOptionBreaksALaw is not on'],
        message: '',
      },
      {
        file: 'server/src/aTiming.law.test.ts',
        tests: ['holds while fixtureOptionBreaksALaw is not on'],
        message: '',
      },
    ]);
    expect(evaluateSnapshotReaders(bad, AT)?.reason).toContain('2 test(s) in 2 file(s)');
    // a tree without the rule (an older main) cannot measure alone: the failure stands
    git('rm', '-q', 'server/src/testing/timingLaws.ts');
    git(
      '-c',
      'user.name=f',
      '-c',
      'user.email=f@example.invalid',
      'commit',
      '-q',
      '--no-verify',
      '-m',
      'no rule'
    );
    const old = await run({ option: 'anotherFixtureOption' });
    expect(old.ran).toBe(true);
    expect(old.remeasuredAlone).toEqual([]);
    expect(old.failed.map((x: { file: string }) => x.file)).toEqual([
      'server/src/aTiming.law.test.ts',
    ]);
  }, 240_000);

  it('a skipped test is not a passed one: skipped, todo, or a timing law that skips itself when measured alone', async () => {
    const commit = (law: string, timing?: string) => {
      writeFileSync(join(repo, 'server', 'src', 'aFixtureLaw.law.test.ts'), law);
      writeFileSync(
        join(repo, 'server', 'src', 'aTiming.law.test.ts'),
        timing ?? "import { it } from 'vitest';\nit('x', () => {});\n"
      );
      mkdirSync(join(repo, 'server', 'src', 'testing'), { recursive: true });
      writeFileSync(join(repo, 'server', 'src', 'testing', 'timingLaws.ts'), 'export {};\n');
      git('add', '.');
      git(
        ...['-c', 'user.name=f', '-c', 'user.email=f@example.invalid'],
        'commit',
        '-qnm',
        'skips'
      );
    };
    const law = (...tests: string[]) =>
      [
        "import { expect, it } from 'vitest';",
        '// @reads-docs: docs/horse-option-switch-state.json',
        ...tests,
        '',
      ].join('\n');
    const at = { ...AT, option: 'anotherFixtureOption' };
    const cases: [string, string, string | undefined][] = [
      ['(skipped)', law("it.skip('breaks', () => { expect(1).toBe(2); });"), undefined],
      ['(todo)', law("it('fine', () => {});", "it.todo('later');"), undefined],
      [
        'costs little (skipped)',
        law("it('fine', () => {});"),
        law(
          "it('costs little', (t) => { if (process.env.SERVER_TIMING_LAWS === 'alone') t.skip(); expect(1).toBe(2); });"
        ),
      ],
    ];
    for (const [says, a, timing] of cases) {
      commit(a, timing);
      const outcome = await run({ option: at.option });
      expect(outcome.ran, says).toBe(false);
      expect(outcome.reason).toContain('a skipped test is not a passed one');
      expect(outcome.reason).toContain(says);
      expect(evaluateSnapshotReaders(outcome, at)?.code).toBe('SNAPSHOT_READERS_NOT_RUN');
    }
    // a red test beside a skipped one is still named as the failure it is
    commit(law("it.skip('later', () => {});", "it('breaks', () => { expect(1).toBe(2); });"));
    const red = await run({ option: at.option });
    expect(evaluateSnapshotReaders(red, at)?.code).toBe('SNAPSHOT_READER_FAILS_ON_TARGET_STATE');
    expect(red.failed[0].tests).toEqual(['breaks']);
  }, 240_000);

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s to the tool stops its test runs and removes the scratch folder',
    async (signal) => {
      const mark = join(work, `alive-${signal}`);
      writeFileSync(
        join(repo, 'server', 'src', 'aFixtureLaw.law.test.ts'),
        [
          "import { appendFileSync } from 'node:fs';",
          "import { it } from 'vitest';",
          '// @reads-docs: docs/horse-option-switch-state.json',
          `it('runs on', async () => { for (;;) { appendFileSync(${JSON.stringify(mark)}, 'x'); await new Promise((r) => setTimeout(r, 50)); } }, 60_000);`,
          '',
        ].join('\n')
      );
      git('add', '.');
      git(...['-c', 'user.name=f', '-c', 'user.email=f@example.invalid'], 'commit', '-qnm', signal);
      const tool = join(ROOT, 'scripts/ops/horse-option-switch-readers.mjs');
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `const m = await import(${JSON.stringify(pathToFileURL(tool).href)}); await m.defaultRunSnapshotReaders(${JSON.stringify(
            {
              ...AT,
              repoRoot: repo,
              ref: 'HEAD',
              serverModules: resolve(ROOT, 'node_modules'),
              scratchParent,
              budgetMs: 60_000,
            }
          )});`,
        ],
        { stdio: 'ignore', env: { ...process.env, VITEST: undefined } }
      );
      const ended = new Promise((done) => child.once('close', (_code, by) => done(by)));
      await vi.waitUntil(() => existsSync(mark), { timeout: 30_000, interval: 50 });
      child.kill(signal);
      expect(await ended).toBe(signal);
      const size = readFileSync(mark).length;
      await new Promise((r) => setTimeout(r, 600));
      expect(readFileSync(mark).length).toBe(size);
      expect(readdirSync(scratchParent)).toEqual([]);
    },
    60_000
  );

  it('lays out a heavy docs folder only as far as a reader names it', () => {
    mkdirSync(join(work, 'lay', 'server'), { recursive: true });
    writeFileSync(
      join(work, 'lay', 'server', 'a.test.ts'),
      "// @reads-docs: docs/evidence/named\nconst p = 'docs/changelog/2026-12-24-x.md';\n"
    );
    writeFileSync(join(work, 'lay', 'server', 'b.test.ts'), '// @reads-docs: docs\n');
    expect(docsPathsFor(join(work, 'lay'), ['server/a.test.ts'])).toEqual([
      'docs/evidence/named',
      'docs/changelog/2026-12-24-x.md',
    ]);
    expect(docsPathsFor(join(work, 'lay'), ['server/a.test.ts', 'server/b.test.ts'])).toEqual([
      'docs/evidence',
      'docs/changelog',
    ]);
  });
});

describe('the readers together stay inside half of the budget of the step', () => {
  const SMALL: string[] = JSON.parse(
    readFileSync(join(ROOT, 'scripts/ops/horse-option-switch-readers-layout.json'), 'utf8')
  ).underOneSecond;
  const measured: Record<string, number> = JSON.parse(
    readFileSync(join(ROOT, 'server/src/testing/measuredTestDurations.json'), 'utf8')
  ).files;
  /** What the readers' recorded hosted times say of the step, or the readers whose time nobody recorded. */
  const shareOfBudget = (readers: string[], hostedMs: Record<string, number>) => {
    const of = (file: string) => hostedMs[file.slice('server/'.length)];
    const unknown = readers.filter((f) => of(f) === undefined && !SMALL.includes(f));
    // the step ends with the heaviest of its runs
    const runs = dealtRuns(readers, {
      ...Object.fromEntries(SMALL.map((f) => [f.slice('server/'.length), 1_000])),
      ...hostedMs,
    });
    const hostedSeconds = Math.max(...runs.map((run) => run.ms)) / 1_000;
    const seconds = hostedSeconds / HOSTED_SECONDS_PER_BUDGET_SECOND;
    return { unknown, seconds, share: (seconds * 1_000) / SNAPSHOT_READERS_BUDGET_MS };
  };
  const readers = readersOf(
    ROOT,
    [STATE],
    execFileSync('git', ['ls-files', '--', 'server/src'], { cwd: ROOT, maxBuffer: 1 << 28 })
      .toString()
      .split('\n')
      .filter((f) => SERVER_TEST.test(f))
  );

  it('every reader has a recorded time, and together they take less than half', () => {
    expect(readers.length).toBeGreaterThanOrEqual(30);
    // the law that starts the step is never one of its readers: the step would start itself
    expect(readers.filter((f) => f.includes('theSwitchReaderStep'))).toEqual([]);
    const { unknown, seconds, share } = shareOfBudget(readers, measured);
    expect(
      unknown,
      'a switch waits for this test: record its hosted milliseconds (the time Vitest prints beside the file in its ' +
        '"Server Engine shard" log) in server/src/testing/measuredTestDurations.json, or, under one second, its name in ' +
        '"underOneSecond" of scripts/ops/horse-option-switch-readers-layout.json'
    ).toEqual([]);
    const slowest = [...readers]
      .sort(
        (a, b) =>
          (measured[b.slice('server/'.length)] ?? 0) - (measured[a.slice('server/'.length)] ?? 0)
      )
      .slice(0, 5);
    expect(
      share,
      `the tests a switch waits for need about ${Math.round(seconds)} s in the heaviest of the ${RUNS} runs (four workers ` +
        `each), more than half of the ${SNAPSHOT_READERS_BUDGET_MS / 1000} s after which every switch is refused. The ` +
        `answer is to split the step over one more run at the same time, all of which must be green; never a lighter ` +
        `form of a law, never a reader left out (lead's ruling, 2026-12-28). The slowest: ${slowest.join(', ')}`
    ).toBeLessThan(0.5);
  });

  it('the law that runs the whole step carries the time of all its readers, so it starts first and has a shard', () => {
    // Without a time it started last, needed 13 minutes, and the shard's 27 ended first (#14924, 2026-12-28)
    const all = readers.reduce((sum, f) => sum + (measured[f.slice('server/'.length)] ?? 0), 0);
    expect(all).toBeGreaterThan(1_000_000);
    expect(
      measured['src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts'] ?? 0,
      'record it in server/src/testing/measuredTestDurations.json as the sum of the readers, not its wall time'
    ).toBeGreaterThanOrEqual(all);
  });

  it('it rings: on the readers in one run as on 2026-12-28, on heavy readers, and on a reader nobody timed', () => {
    const inOneRun =
      dealtRuns(readers, measured).reduce((sum, run) => sum + run.ms, 0) /
      1_000 /
      HOSTED_SECONDS_PER_BUDGET_SECOND;
    expect(inOneRun).toBeGreaterThan(240); // the budget of 2026-12-24
    const heavy = 'server/src/engine/aNewHeavyReader.law.test.ts';
    const more = shareOfBudget([...readers, heavy], {
      ...measured,
      [heavy.slice('server/'.length)]: 1_400_000,
    });
    expect(more.share).toBeGreaterThan(0.5);
    expect(shareOfBudget([...readers, heavy], measured).unknown).toEqual([heavy]);
  });
});

describe('a reader that opens a path the tool does not lay out fails on its own pull request', () => {
  const LAYOUT = 'scripts/ops/horse-option-switch-readers-layout.json';
  const WATCH = 'server/src/testing/everySnapshotReaderStaysInsideTheLayout.ts';
  // the read of #14035 (2026-12-24), whose folder came from an imported name, as text a scanner cannot follow
  const opens = (folder: string, reader = true) =>
    [
      "import { readdirSync } from 'node:fs';",
      "import { expect, it } from 'vitest';",
      reader ? '// @reads-docs: docs/horse-option-switch-state.json' : '',
      `const DIR = ${JSON.stringify([...folder])}.join('');`,
      "it('opens it', () => expect(readdirSync(new URL(`../../${DIR}/`, import.meta.url)).length).toBe(1));",
      '',
    ].join('\n');

  it('names the reader and the folder; the old layout is red on the migrations read, this one is green', () => {
    const repo = mkdtempSync(join(tmpdir(), 'reader-layout-'));
    try {
      const put = (path: string, text: string) => {
        mkdirSync(join(repo, path, '..'), { recursive: true });
        writeFileSync(join(repo, path), text);
      };
      const real = JSON.parse(readFileSync(join(ROOT, LAYOUT), 'utf8'));
      for (const file of [WATCH, 'scripts/ci/run-docs-readers.mjs']) {
        mkdirSync(join(repo, file, '..'), { recursive: true });
        copyFileSync(join(ROOT, file), join(repo, file));
      }
      put('package.json', '{"type":"module"}');
      put('server/package.json', '{"type":"module"}');
      put(
        'server/vitest.config.ts',
        `export default { test: { setupFiles: ['./${WATCH.slice('server/'.length)}'] } };`
      );
      put('supabase/migrations/1_a.sql', '');
      put('operations/plan.md', '');
      put('docs/evidence/a.md', '');
      put(STATE, '{}');
      symlinkSync(join(ROOT, 'node_modules'), join(repo, 'server', 'node_modules'));
      const run = (laidOut: string[], text: string) => {
        put(LAYOUT, JSON.stringify({ ...real, laidOut }));
        put('server/src/planted.test.ts', text);
        const out = spawnSync('npx', ['vitest', 'run', 'src/planted.test.ts'], {
          cwd: join(repo, 'server'),
          encoding: 'utf8',
          env: { ...process.env, VITEST: undefined, NODE_ENV: 'test' },
        });
        return { ok: out.status === 0, text: out.stdout + out.stderr };
      };
      const old = ['server', 'scripts', 'docs', 'package.json', 'tsconfig.json'];
      const red = run(old, opens('supabase/migrations'));
      expect(red.ok, red.text).toBe(false);
      expect(red.text).toContain('server/src/planted.test.ts reads the switch snapshot');
      expect(red.text).toContain('supabase/migrations   (folder: supabase)');
      const green = run(real.laidOut, opens('supabase/migrations'));
      expect(green.ok, green.text).toBe(true);
      // any other folder is refused on the layout as it is, and so is a heavy docs folder no reader names
      const other = run(real.laidOut, opens('operations'));
      expect(other.ok).toBe(false);
      expect(other.text).toContain('operations   (folder: operations)');
      const heavy = run(real.laidOut, opens('docs/evidence'));
      expect(heavy.ok).toBe(false);
      expect(heavy.text).toContain('docs/evidence   (folder: docs)');
      // a test that does not read the snapshot is never laid out, so it may open anything
      const free = run(real.laidOut, opens('operations', false));
      expect(free.ok, free.text).toBe(true);
      // WHERE IT STANDS DOWN (2026-12-28): a missing file stops the run, whatever the test reads...
      const plain = "import { it } from 'vitest';\nit('loads', () => {});\n";
      const without = (...gone: string[]) => {
        put(LAYOUT, JSON.stringify(real));
        put('server/src/planted.test.ts', plain);
        for (const path of gone) renameSync(join(repo, path), join(repo, 'gone'));
        const out = spawnSync('npx', ['vitest', 'run', 'src/planted.test.ts'], {
          cwd: join(repo, 'server'),
          encoding: 'utf8',
          env: { ...process.env, VITEST: undefined, NODE_ENV: 'test' },
        });
        for (const path of gone) renameSync(join(repo, 'gone'), join(repo, path));
        return { ok: out.status === 0, text: out.stdout + out.stderr };
      };
      expect(without().ok).toBe(true);
      const list = without(LAYOUT);
      expect(list.ok, 'snapshot there, list missing').toBe(false);
      expect(list.text).toContain('horse-option-switch-readers-layout.json');
      const scripts = without('scripts');
      expect(scripts.ok, 'snapshot there, scripts/ missing').toBe(false);
      const snapshot = without(STATE);
      expect(snapshot.ok, 'scripts/ there, snapshot missing').toBe(false);
      expect(snapshot.text).toContain('is missing from a tree that holds scripts/');
      const selection = without('scripts/ci/run-docs-readers.mjs');
      expect(selection.ok, 'both there, the selection missing').toBe(false);
      // ... except where both are absent, as in the certificate's container
      rmSync(join(repo, 'docs'), { recursive: true });
      rmSync(join(repo, 'scripts'), { recursive: true });
      const container = spawnSync('npx', ['vitest', 'run', 'src/planted.test.ts'], {
        cwd: join(repo, 'server'),
        encoding: 'utf8',
        env: { ...process.env, VITEST: undefined, NODE_ENV: 'test' },
      });
      expect(container.status, container.stdout + container.stderr).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 180_000);

  it('the watch is part of every server run, and the tool lays out from the same list', () => {
    expect(readFileSync(join(ROOT, 'server/vitest.config.ts'), 'utf8')).toContain(
      `'./${WATCH.slice('server/'.length)}'`
    );
    const list = JSON.parse(readFileSync(join(ROOT, LAYOUT), 'utf8'));
    expect(LAID_OUT).toEqual(list.laidOut);
    expect(HEAVY_DOCS).toEqual(list.heavyDocs);
    expect(LAID_OUT).toContain('supabase/migrations');
    for (const path of [...LAID_OUT, ...HEAVY_DOCS])
      expect(existsSync(join(ROOT, path)), path).toBe(true);
  });
});

describe('the switch tool asks for the readers before a write (mocked database)', () => {
  const NOW = '2026-12-24T15:00:00.000Z';
  const deps = (runSnapshotReaders: unknown) => {
    const out: string[] = [];
    return {
      out,
      deps: {
        queryDb: vi.fn(() => []),
        fetchHealth: vi.fn(async () => null),
        readFile: vi.fn(() => {
          throw new Error('no file');
        }),
        readFileBuffer: vi.fn(() => Buffer.from('# x\n\nEvidence NOT MET.\n')),
        readDeclaredReleaseDefaultOn: () => new Set<string>(),
        now: () => new Date(NOW),
        stdout: (s: string) => out.push(s),
        stderr: (s: string) => out.push(s),
        ...(runSnapshotReaders === undefined ? {} : { runSnapshotReaders }),
      },
    };
  };
  const codes = (res: { data: { failures: { code: string }[] } }) =>
    res.data.failures.map((f) => f.code);

  it('a caller with no runner is refused on on, on_shadow and shadow, and a failing reader is named', async () => {
    for (const state of ['on', 'on_shadow', 'shadow']) {
      const none = deps(undefined);
      const res = await runCli(
        ['preflight', 'omahaSmallBetIsPriced', state, '--json', '--now', NOW],
        none.deps
      );
      expect(res.exitCode).toBe(2);
      expect(codes(res)).toContain('SNAPSHOT_READERS_NOT_RUN');
    }
    const runner = vi.fn(async () => ({
      ran: true,
      commit: 'b'.repeat(40),
      files: ['server/src/engine/a.law.test.ts'],
      total: 9,
      passed: 8,
      failed: [{ file: 'server/src/engine/a.law.test.ts', tests: ['a law breaks'], message: '' }],
      durationMs: 5,
    }));
    const failing = deps(runner);
    const res = await runCli(
      ['preflight', 'omahaSmallBetIsPriced', 'on', '--now', NOW],
      failing.deps
    );
    expect(res.exitCode).toBe(2);
    expect(runner).toHaveBeenCalledWith({
      option: 'omahaSmallBetIsPriced',
      targetState: 'on',
      nowIso: NOW,
    });
    expect(codes(res)).toContain('SNAPSHOT_READER_FAILS_ON_TARGET_STATE');
    expect(failing.out.join('\n')).toContain('a.law.test.ts: a law breaks');
    const set = await runCli(
      [
        'set',
        'omahaSmallBetIsPriced',
        'on',
        '--reason',
        'r',
        '--authority',
        'docs/x.md',
        '--changed-by',
        'test',
        '--json',
        '--now',
        NOW,
      ],
      deps(runner).deps
    );
    expect(set.exitCode).toBe(2);
    expect(set.data.executed).toBe(false);
    expect(codes(set)).toContain('SNAPSHOT_READER_FAILS_ON_TARGET_STATE');
  });

  it('off and a rollback never wait for a test', async () => {
    const runner = vi.fn(async () => ({ ran: false, reason: 'must not be asked' }));
    const off = await runCli(
      ['preflight', 'omahaSmallBetIsPriced', 'off', '--json', '--now', NOW],
      deps(runner).deps
    );
    const back = await runCli(
      ['preflight', 'omahaSmallBetIsPriced', 'on', '--rollback', '--json', '--now', NOW],
      deps(runner).deps
    );
    expect(runner).not.toHaveBeenCalled();
    for (const res of [off, back]) {
      expect(codes(res)).not.toContain('SNAPSHOT_READERS_NOT_RUN');
      expect(res.data.snapshotReaders).toBeUndefined();
    }
  });

  it('a direct run of the tool is the one that runs them', () => {
    const source = readFileSync(resolve(ROOT, 'scripts/ops/horse-option-switch.mjs'), 'utf8');
    const direct = source.slice(source.indexOf('if (isDirectRun) {'));
    expect(direct).toContain('runSnapshotReaders: defaultRunSnapshotReaders');
    expect(source).toContain('runSnapshotReaders: null,');
  });
});
