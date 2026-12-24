// tests/unit/horseOptionSwitchSnapshotReaders.test.ts
// CHECK 13 OF THE SWITCH TOOL (scripts/ops/horse-option-switch-readers.mjs, 2026-12-24): the tests that read the
// committed switch snapshot run against the TARGET state before any write, and a failing test, or tests that could
// not be run, refuse the switch. A fixture repository holds one option whose switch-on breaks one law; the step runs
// on it with real git and a real test run, never on this checkout's files and never on a database.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  READERS_REQUIRED_STATES,
  SNAPSHOT_READERS_BUDGET_MS,
  defaultRunSnapshotReaders,
  docsPathsFor,
  evaluateSnapshotReaders,
  failuresOfReport,
  readersRequired,
  targetSnapshotText,
} from '../../scripts/ops/horse-option-switch-readers.mjs';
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
      ranFiles: 2,
      files: ['server/src/a.test.ts', 'server/src/b.test.ts'],
    });
  });

  it('the budget is bounded and a caller cannot make the step unbounded by leaving it out', () => {
    expect(SNAPSHOT_READERS_BUDGET_MS).toBeGreaterThanOrEqual(120_000);
    expect(SNAPSHOT_READERS_BUDGET_MS).toBeLessThanOrEqual(600_000);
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

  it('refuses the option whose switch-on breaks a law, by file and test name, and touches nothing', () => {
    const outcome = run();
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

  it('passes another option on the same tree, and the same option in shadow', () => {
    const other = run({ option: 'anotherFixtureOption' });
    expect(other.ran).toBe(true);
    expect(other.failed).toEqual([]);
    expect(evaluateSnapshotReaders(other, { ...AT, option: 'anotherFixtureOption' })).toBeNull();
    const shadow = run({ targetState: 'shadow' });
    expect(evaluateSnapshotReaders(shadow, { ...AT, targetState: 'shadow' })).toBeNull();
  }, 180_000);

  it('every way of not running is "not run": no commit, no packages, out of time, no reader', () => {
    const cases = [
      run({ ref: 'no-such-ref' }),
      run({ serverModules: join(work, 'no-modules') }),
      run({ budgetMs: 1 }),
    ];
    for (const outcome of cases) {
      expect(outcome.ran).toBe(false);
      expect(String(outcome.reason).length).toBeGreaterThan(10);
      expect(evaluateSnapshotReaders(outcome, AT)?.code).toBe('SNAPSHOT_READERS_NOT_RUN');
    }
    expect(cases[1].reason).toContain('holds no vitest');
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
    const none = run();
    expect(none.ran).toBe(false);
    expect(none.reason).toContain('no server test reads');
    expect(existsSync(scratchParent) ? readdirSync(scratchParent) : []).toEqual([]);
  }, 180_000);

  it('a timing law that fails beside the others is measured again alone; no other failure gets a second run', () => {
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
    const ok = run({ option: 'anotherFixtureOption' });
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
    const bad = run();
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
    const old = run({ option: 'anotherFixtureOption' });
    expect(old.ran).toBe(true);
    expect(old.remeasuredAlone).toEqual([]);
    expect(old.failed.map((x: { file: string }) => x.file)).toEqual([
      'server/src/aTiming.law.test.ts',
    ]);
  }, 240_000);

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
