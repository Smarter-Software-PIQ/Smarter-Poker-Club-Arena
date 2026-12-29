/**
 * A DATABASE CHANGE RUNS THE ENGINE TESTS THAT READ IT (2026-12-24).
 *
 * 52 of the last 120 merged pull requests ran all eight Server Engine shards
 * without changing a file under server/. The classifier now separates "the
 * engine suite can change" from "the server lane has something to do", and a
 * change outside server/ runs only the engine tests that open files there.
 *
 * This pins both sides: what may skip the shards (real merged pull requests),
 * what may never skip them, that the reader set holds the tests that would
 * notice, that a test outside the set fails when it reads the repository, and
 * that the required check refuses every way of running neither.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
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
import { allShards } from './helpers/ciShards';
import { classifyChangedPaths, engineSuiteChanged } from '../scripts/ci/classify-ci-changes.mjs';
import {
  READER_MARK,
  readersOnly,
  repositoryReaderFiles,
  repositoryReaders,
  serverTestFiles,
} from '../server/src/testing/repositoryReaders';

const ROOT = resolve(__dirname, '..');
const SERVER = join(ROOT, 'server');
const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const { server_shards: shards, server_repository_readers: readersJob, server: gate } = ci.jobs;

const lane = (paths: string[]) => {
  const { server } = classifyChangedPaths(paths);
  if (!server) return 'nothing';
  return engineSuiteChanged(paths) ? 'all eight shards' : 'the tests that read it';
};

describe('what a pull request runs', () => {
  it.each([
    // File lists of merged pull requests.
    [
      '#14255',
      [
        'supabase/migrations/20261224142705_the_vip_funnel_report.sql',
        'tests/the-vip-funnel-report-counts-and-names-nobody.law.test.ts',
      ],
    ],
    [
      '#14165',
      [
        'supabase/migrations/20261223143331_digest_promo_rule_respects_verified_referral_receipts.sql',
      ],
    ],
    [
      '#14129',
      [
        '.github/workflows/backup-engine.yml',
        'scripts/ci/backup-freeze-baseline.py',
        'tests/the-four-am-build-is-certified-against-the-frozen-copy.law.test.ts',
      ],
    ],
    [
      '#14217',
      [
        '.github/workflows/a-red-main-is-paged.yml',
        'scripts/ci/red-main-is-paged.mjs',
        'tests/a-red-main-is-paged.law.test.ts',
      ],
    ],
    ['#6687', ['docs/evidence/phase13/plo8/qualification.json']],
  ])('%s changes nothing under server/: the tests that read it', (_pr, paths) => {
    expect(lane(paths)).toBe('the tests that read it');
  });

  it.each([
    ['#14260, engine source', ['server/src/services/supabase/handHistory.ts']],
    [
      '#14224, an engine fixture',
      ['server/src/engine/aHoldemTournamentAllInCallPairHasOneOwnerPerSeed.fixture.json'],
    ],
    [
      'a migration with one engine file',
      ['supabase/migrations/20261224142705_x.sql', 'server/src/index.ts'],
    ],
    ['a script the image ships', ['server/scripts/engine-release-lightning-hold.py']],
    ['the engine Dockerfile', ['server/Dockerfile']],
    ['#14284, ci.yml itself', ['.github/workflows/ci.yml']],
    ['the classifier', ['scripts/ci/classify-ci-changes.mjs']],
    ['root packages', ['package-lock.json']],
    ['an unreadable file list', ['']],
  ])('%s: all eight shards', (_name, paths) => {
    const flags = classifyChangedPaths(paths);
    expect(flags.server).toBe(true);
    if (paths[0] !== '') expect(lane(paths)).toBe('all eight shards');
  });

  it('publishes engine only beside server, so a docs change starts neither', () => {
    expect(readFileSync(join(ROOT, 'scripts/ci/classify-ci-changes.mjs'), 'utf8')).toContain(
      'engine: !result.complete || (result.flags.server && engineSuiteChanged(result.paths))'
    );
    expect(lane(['docs/changelog/x.md'])).toBe('nothing');
  });

  it('an unreadable diff is published as an engine change', () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-lane-'));
    try {
      const output = join(dir, 'out');
      const run = spawnSync(process.execPath, ['scripts/ci/classify-ci-changes.mjs'], {
        cwd: ROOT,
        env: { ...process.env, CI_BASE_SHA: 'x', CI_HEAD_SHA: 'y', GITHUB_OUTPUT: output },
      });
      expect(run.status).toBe(0);
      expect(readFileSync(output, 'utf8')).toMatch(/^engine=true$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the tests that read the repository', () => {
  const all = serverTestFiles(SERVER);
  const readers = repositoryReaderFiles(SERVER);

  it('holds every kind of reader and leaves out most of the suite', () => {
    for (const reader of [
      'src/engine/HorsePhase13Authority.test.ts', // docs/evidence
      'src/engine/RetainedHistoricalCheckpointQualification.test.ts', // git history
      'src/maintenance/legacyCensusNativeQualification.test.ts', // a started program
      'src/services/popularGamesGetTheTables.law.test.ts', // supabase/migrations
    ])
      expect(readers, reader).toContain(reader);
    expect(readers.length).toBeGreaterThan(300);
    expect(readers.length).toBeLessThan(all.length / 2);
  });

  it('finds a reader by its own words, its helper, its import or its mark, not by its comments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'readers-'));
    try {
      const file = (name: string, text: string) => writeFileSync(join(dir, name), text);
      const isReader = (text: string) => {
        file('it.test.ts', text);
        return repositoryReaders(dir).isReader('it.test.ts');
      };
      file('sql.fixture.ts', `export const sql = read('supabase/migrations/1_a.sql');`);
      file('raise.spots.ts', `export const spots = read('docs/state.json');`);
      file('engine.ts', `export const note = 'docs/engine.md';`);
      expect(isReader(`read(resolve(HERE, '../../../supabase/migrations'))`)).toBe(true);
      expect(isReader(`resolve(__dirname, '..', '..', '..', 'package.json')`)).toBe(true);
      expect(isReader(`import { sql } from './sql.fixture.js';`)).toBe(true);
      // Both were missed by the first version and found by its own full run (2026-12-25).
      expect(isReader(`read('../src/pages/TablePage.tsx')`)).toBe(true);
      expect(isReader(`join(SERVER_SRC, '..', '..', 'src', 'x.ts')`)).toBe(true);
      expect(isReader(`import { spots } from './raise.spots.js';`)).toBe(true);
      expect(isReader(`// ${READER_MARK}\nexpect(1).toBe(1);`)).toBe(true);
      expect(isReader(`import { note } from './engine.js';`)).toBe(false);
      expect(isReader(`// see docs/laws.d/x.md\n/* scripts/ci/y.py */ expect(1).toBe(1);`)).toBe(
        false
      );
      writeFileSync(join(tmpdir(), 'outside-readers.ts'), 'export const x = 1;');
      expect(isReader(`import { x } from '../outside-readers.js';`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(join(tmpdir(), 'outside-readers.ts'), { force: true });
    }
  });

  it('refuses a misspelt scope instead of running the wrong tests', () => {
    expect(readersOnly({})).toBe(false);
    expect(readersOnly({ SERVER_TEST_SCOPE: 'repository-readers' })).toBe(true);
    expect(() => readersOnly({ SERVER_TEST_SCOPE: 'readers' })).toThrow(/SERVER_TEST_SCOPE/);
  });

  it('a test that reads the repository without being known fails, and is told what to add', () => {
    // In a copy, never in server/src: tests beside this one list that tree and
    // read every file in it, and one met this file as it was removed (2026-12-25).
    const repo = mkdtempSync(join(tmpdir(), 'unknown-reader-'));
    const server = join(repo, 'server');
    const testing = join(server, 'src/testing');
    const name = 'src/testing/zzUnknownReader.test.ts';
    const run = (mark: string) => {
      writeFileSync(
        join(server, name),
        `${mark}
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const up = '..';
it('reads', () => expect(readFileSync([up, 'package.json'].join('/'), 'utf8')).toContain('{'));
`
      );
      return spawnSync('npx', ['vitest', 'run', name], {
        cwd: server,
        encoding: 'utf8',
        env: { ...process.env, VITEST: undefined, NODE_ENV: 'test' },
      });
    };
    try {
      mkdirSync(testing, { recursive: true });
      for (const file of ['everyRepositoryReaderIsKnown.ts', 'repositoryReaders.ts'])
        copyFileSync(join(SERVER, 'src/testing', file), join(testing, file));
      symlinkSync(join(SERVER, 'node_modules'), join(server, 'node_modules'));
      for (const dir of [repo, server])
        writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
      writeFileSync(
        join(server, 'vitest.config.ts'),
        `export default { test: { setupFiles: ['./src/testing/everyRepositoryReaderIsKnown.ts'] } };`
      );
      const unknown = run('');
      expect(unknown.status).not.toBe(0);
      expect(unknown.stdout + unknown.stderr).toContain(`// ${READER_MARK}`);
      const marked = run(`// ${READER_MARK}`);
      expect(marked.status, marked.stdout + marked.stderr).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 120_000);

  it('the watch is part of every server run', () => {
    expect(readFileSync(join(SERVER, 'vitest.config.ts'), 'utf8')).toContain(
      "'./src/testing/everyRepositoryReaderIsKnown.ts'"
    );
  });
});

describe('the workflow', () => {
  const script = (job: any) => job.steps.map((s: any) => s.run ?? '').join('\n');

  it('publishes the answer and admits exactly one of the two jobs', () => {
    expect(ci.jobs.changes.outputs.engine).toBe('${{ steps.f.outputs.engine }}');
    expect(shards.if).toContain("needs.changes.outputs.engine == 'true'");
    expect(shards.if).toContain("needs.changes.result != 'success'");
    expect(readersJob.if).toContain("needs.changes.outputs.engine == 'false'");
    expect(readersJob.if).toContain("needs.changes.outputs.server == 'true'");
    expect(readersJob.if).toContain("needs.changes.result == 'success'");
  });

  // On 2026-12-25 four alert fixes were refused with no engine test run: main's
  // workflow read `engine` from a branch whose classifier did not publish it yet.
  it('a branch whose classifier does not publish engine runs the shards', () => {
    const runs = (job: any, outputs: Record<string, string>, result = 'success') =>
      new Function(
        'needs',
        'github',
        'cancelled',
        `return Boolean(${job.if.replace(/\s+/g, ' ')});`
      )(
        { changes: { result, outputs: { engine: '', head_current: 'true', ...outputs } } },
        { event_name: 'pull_request' },
        () => false
      );
    const both = (outputs: Record<string, string>, result?: string) => [
      runs(shards, outputs, result),
      runs(readersJob, outputs, result),
    ];
    // [the eight shards, the tests that read the repository]
    expect(both({ server: 'true' }), 'an older branch').toEqual([true, false]);
    expect(both({ server: 'false' }), 'an older branch, docs only').toEqual([false, false]);
    expect(both({ server: 'true', engine: 'true' })).toEqual([true, false]);
    expect(both({ server: 'true', engine: 'false' })).toEqual([false, true]);
    expect(both({ server: 'false', engine: 'false' })).toEqual([false, false]);
    expect(both({ server: '' }, 'failure'), 'an unreadable diff').toEqual([true, false]);
    expect(both({ server: 'true', head_current: 'false' }), 'superseded').toEqual([false, false]);
  });

  it('runs every database driver the shards run', () => {
    const drivers = script(shards).match(/scripts\/ci\/test-[\w-]+\.py/g) ?? [];
    expect(drivers.length).toBeGreaterThan(5);
    for (const driver of drivers) expect(script(readersJob), driver).toContain(driver);
  });

  // The first live run of this job failed: it had the commands and not their TMPDIR (2026-12-25).
  it('gives each driver the settings it has in the shards', () => {
    const drivers = /scripts\/ci\/(?:test|check)-[\w-]+\.(?:py|mjs)|test_\*public215\*/;
    const here = readersJob.steps.find((step: any) => drivers.test(step.run ?? ''));
    const there = shards.steps.filter((step: any) => drivers.test(step.run ?? ''));
    expect(there.length).toBeGreaterThan(6);
    for (const step of there) expect(here.env, step.name).toMatchObject(step.env ?? {});
  });

  it('leaves nothing out that it does not run on its own first', () => {
    const last = readersJob.steps.at(-1).run as string;
    const left = [...last.matchAll(/--exclude (\S+)/g)].map((match) => match[1]);
    expect(left).toHaveLength(2);
    for (const file of left) expect(script(readersJob)).toContain(`npm test -- ${file}\n`);
  });

  it('runs every part of the reader set, and each fixed step on exactly one of them', () => {
    const step = readersJob.steps.at(-1);
    const shards: number[] = allShards(readersJob.strategy.matrix.shard);
    expect(step.env.SERVER_TEST_SCOPE).toBe('repository-readers');
    // Consecutive from 1, and the divisor is their number: a wrong pair leaves
    // some files on no machine at all, and every check stays green.
    expect(shards).toEqual(shards.map((_, index) => index + 1));
    // Two took 22 and 15 minutes on 2026-12-26, the longest wait of a database change.
    expect(shards.length).toBeGreaterThanOrEqual(5);
    expect(readersJob.name).toBe(
      'Engine tests that read the repository ${{ matrix.shard }}/${{ strategy.job-total }}'
    );
    expect(step.run).toContain(`[[ "$SERVER_TEST_SHARD" =~ ^[1-${shards.length}]$ ]]`);
    const share = '--shard="$SERVER_TEST_SHARD/$SERVER_TEST_SHARDS"';
    expect(step.env.SERVER_TEST_SHARDS).toBe('${{ strategy.job-total }}');
    const run = step.run.split('\n').filter((line: string) => /^(export|npm)/.test(line));
    expect(run[0]).toBe('export SERVER_TIMING_LAWS=alone');
    expect(run[1]).toBe(`npm test -- ${share} --passWithNoTests`);
    expect(run[2]).toBe('export SERVER_TIMING_LAWS=apart');
    expect(run[3].replace(/ --exclude [\w/.]+/g, '')).toBe(`npm test -- ${share}`);
    expect(run).toHaveLength(4);
    const fixed = readersJob.steps
      .map((one: { if?: string }) => /^matrix\.shard == (\d+)$/.exec(one.if ?? '')?.[1])
      .filter(Boolean)
      .map(Number);
    expect(fixed).toEqual([1, 2]);
  });

  it('the required check passes only when the right one of the two passed', () => {
    expect(gate.needs).toContain('server_repository_readers');
    const step = gate.steps[0];
    expect(step.env.READERS_RESULT).toBe('${{ needs.server_repository_readers.result }}');
    expect(step.env.ENGINE_CHANGED).toBe('${{ needs.changes.outputs.engine }}');
    const passes = (env: Record<string, string>) =>
      spawnSync('bash', ['-e', '-c', step.run], {
        env: {
          PATH: process.env.PATH,
          MATRIX_RESULT: 'skipped',
          READERS_RESULT: 'success',
          ACCOUNTING_RESULT: 'success',
          DIFF_RESULT: 'success',
          SERVER_CHANGED: 'true',
          ENGINE_CHANGED: 'false',
          HEAD_CURRENT: 'true',
          CI_EVENT_NAME: 'pull_request',
          ...env,
        } as NodeJS.ProcessEnv,
      }).status === 0;
    expect(passes({})).toBe(true);
    expect(
      passes({ MATRIX_RESULT: 'success', READERS_RESULT: 'skipped', ENGINE_CHANGED: 'true' })
    ).toBe(true);
    for (const bad of [
      { READERS_RESULT: 'failure' },
      { READERS_RESULT: 'cancelled' },
      { READERS_RESULT: 'skipped' },
      { READERS_RESULT: '' },
      { ENGINE_CHANGED: 'true' },
      { ENGINE_CHANGED: '' },
      { DIFF_RESULT: 'failure' },
      { ACCOUNTING_RESULT: 'skipped' },
      { MATRIX_RESULT: 'failure' },
      { MATRIX_RESULT: 'cancelled' },
    ])
      expect(passes(bad), JSON.stringify(bad)).toBe(false);
  });
});
