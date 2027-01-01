/**
 * A CHANGE RUNS THE TESTS IT CAN BREAK (2026-12-28).
 *
 * All 5,700 client tests and 3,300 engine tests ran for nearly every pull request, while hundreds of jobs waited
 * for a machine. scripts/ci/affected-tests.mjs now finds the tests that can notice a change. What it may never do
 * is guess: whatever it cannot place runs everything, and money, the database and sign-in always do.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  accountingCanNotice,
  affectedTests,
  chosenTests,
  plan,
  referenceGraph,
  whyEverything,
} from '../scripts/ci/affected-tests.mjs';

const changed = (...paths: string[]) => paths.map((path) => ({ path, status: 'M', sql: null }));

describe('what still runs every test', () => {
  it.each([
    ['server/src/services/walletCredit.ts', 'money'],
    ['server/src/engine/PotManager.ts', 'money'],
    ['src/lib/sessionRevoked.ts', 'sign-in'],
    ['tests/setup.ts', 'shared by every test'],
    ['server/src/testing/measuredShards.ts', 'shared by every test'],
    ['server/vitest.config.ts', 'shared by every test'],
    ['package-lock.json', 'shared by every test'],
    ['server/tsconfig.json', 'shared by every test'],
    ['.github/workflows/ci.yml', 'shared by every test'],
    ['scripts/ci/affected-tests.mjs', 'shared by every test'],
    ['server/native/thing.wasm', 'nobody has placed'],
    ['Dockerfile', 'nobody has placed'],
  ])('%s', (path, reason) => {
    // Beside an ordinary file too: the widest file of a change decides.
    expect(whyEverything(changed('src/components/club/ClubCard.tsx', path))).toContain(reason);
  });

  it('a migration, a file that is gone, and a change nobody could read', () => {
    const migration = {
      path: 'supabase/migrations/20261228000000_x.sql',
      status: 'A',
      sql: 'CREATE TABLE public.t (id int);',
    };
    expect(whyEverything([migration])).toContain('changes the database');
    expect(whyEverything([{ ...migration, sql: null }])).toContain('changes the database');
    expect(whyEverything([{ path: 'src/a.ts', status: 'D', sql: null }])).toContain('gone');
    expect(whyEverything(null)).toContain('could not be read');
    expect(whyEverything([])).toContain('could not be read');
  });

  it('an ordinary screen or Horse file does not', () => {
    expect(whyEverything(changed('src/components/club/ClubCard.tsx'))).toBeNull();
    expect(whyEverything(changed('server/src/engine/HorseLogic.ts'))).toBeNull();
  });
});

describe('how a test is found', () => {
  const tree: Record<string, string> = {
    'src/deep.ts': 'export const a = 1;',
    'src/middle.ts': "export * from './deep';",
    'src/lonely.ts': 'export {};',
    'tests/imports.test.ts': "import '../src/middle';",
    'tests/reads.test.ts': "readFileSync(join(ROOT, 'src', 'deep.ts'))",
    'tests/helpers/view.ts': "export const text = read('src/deep.ts');",
    'tests/through.test.ts': "import './helpers/view';",
    'tests/lists.test.ts': "readdirSync('src')",
    'tests/other.test.ts': 'expect(1).toBe(1);',
    'server/src/deep.test.ts': "import '../../src/deep';",
  };
  const graph = referenceGraph('/', Object.keys(tree), (path: string) => tree[path] ?? '');

  it('by import however deep, by the path it reads, through a helper, and by listing the folder', () => {
    expect(affectedTests(graph, 'client', ['src/deep.ts']).tests).toEqual([
      'tests/imports.test.ts',
      'tests/lists.test.ts',
      'tests/reads.test.ts',
      'tests/through.test.ts',
    ]);
    expect(affectedTests(graph, 'server', ['src/deep.ts']).tests).toEqual([
      'server/src/deep.test.ts',
    ]);
    expect(affectedTests(graph, 'client', ['tests/other.test.ts']).tests).toEqual([
      'tests/other.test.ts',
    ]);
  });

  /* 2027-01-01, alert 467097: #15645 broke a law that lists every tracked file and names no folder. Its own
     checks did not choose that law, and every client pull request after it was red. */
  it('a test that lists the whole repository is chosen by any change a test can notice', () => {
    const sweeping: Record<string, string> = {
      ...tree,
      'tests/all.law.test.ts': "execFileSync('git', ['ls-files', '-z'])",
      'tests/endings.law.test.ts': "git(['ls-files', '-z', '--', '*.ts', '*.mjs'])",
      'tests/shell.law.test.ts': "execSync('git ls-files')",
      'tests/glob.law.test.ts': "git(['ls-files', '--', 'src/*.ts'])",
      'tests/elsewhere.law.test.ts': "git(['ls-files', '--', 'server/src'])",
      'tests/given.test.ts': "git(['ls-files', '--', ...paths])",
    };
    const all = referenceGraph('/', Object.keys(sweeping), (path: string) => sweeping[path] ?? '');
    const found = affectedTests(all, 'client', ['src/deep.ts']).tests;
    for (const name of ['all.law', 'endings.law', 'shell.law', 'glob.law'])
      expect(found, name).toContain(`tests/${name}.test.ts`);
    for (const name of ['elsewhere.law', 'given'])
      expect(found, name).not.toContain(`tests/${name}.test.ts`);
    // Seen by nothing else, a change still runs everything.
    delete sweeping['tests/glob.law.test.ts'];
    delete sweeping['tests/lists.test.ts'];
    const few = referenceGraph('/', Object.keys(sweeping), (path: string) => sweeping[path] ?? '');
    expect(chosenTests('/', 'client', changed('src/lonely.ts'), few).tests).toBeNull();
  });

  /* 2027-01-01: #15706 changed the engine and broke a law that reads every engine file through
     readdirSync(__dirname). Nothing chose that law, and no engine could be certified until #15721. */
  it('a test that lists the folder it sits in is chosen by a change in that folder', () => {
    const beside: Record<string, string> = {
      ...tree,
      'server/src/engine/a.ts': 'export const a = 1;',
      'server/src/engine/named.law.test.ts': 'readdirSync(__dirname, { recursive: true })',
      'server/src/engine/held.law.test.ts':
        'const HERE = dirname(fileURLToPath(import.meta.url));\nfor (const f of walk(HERE)) readdirSync(f);',
      'server/src/engine/other.law.test.ts':
        "const HERE = __dirname;\nreaddirSync(join(HERE, '../lightning'));",
      'server/src/lightning/b.ts': 'export const b = 1;',
    };
    const own = referenceGraph('/', Object.keys(beside), (path: string) => beside[path] ?? '');
    expect(affectedTests(own, 'server', ['server/src/engine/a.ts']).tests).toEqual([
      'server/src/engine/held.law.test.ts',
      'server/src/engine/named.law.test.ts',
    ]);
    expect(affectedTests(own, 'server', ['server/src/lightning/b.ts']).tests).toEqual([
      'server/src/engine/other.law.test.ts',
    ]);
  });

  it('the change that broke the satellite law now chooses it', () => {
    const { tests } = chosenTests(
      process.cwd(),
      'server',
      changed('server/src/engine/HorseHoldemTournamentThreeBettorAllInFourBet.ts')
    );
    expect(tests).toContain(
      'server/src/engine/aSatelliteExclusionReadsTheEventsOwnStatement.law.test.ts'
    );
  });

  it('the laws that read every file are chosen for the change that broke one of them', () => {
    const { tests } = chosenTests(
      process.cwd(),
      'client',
      changed('tests/every-mac-alert-clears-on-its-own-condition.test.ts')
    );
    for (const law of [
      'a-file-url-is-decoded-before-it-is-a-path',
      'a-live-credential-never-lands-in-a-tracked-file',
      'sentry-never-comes-back',
      'no-lane-scratch-is-tracked',
    ])
      expect(tests, law).toContain(`tests/${law}.law.test.ts`);
  });

  it('a file no test names runs every test, never none', () => {
    const { tests, why } = chosenTests('/', 'server', changed('src/lonely.ts'), graph);
    expect(tests).toBeNull();
    expect(why).toContain('no test names');
  });
});

it('the accounting proofs stand aside for ordinary engine code only', () => {
  expect(accountingCanNotice(['server/src/engine/HorseLogic.ts'])).toBe(false);
  expect(accountingCanNotice(['scripts/ci/test-contract-index-recovery-postgres.py'])).toBe(true);
  expect(
    accountingCanNotice([
      'server/src/engine/HorseLogic.ts',
      'supabase/migrations/20261228000000_x.sql',
    ])
  ).toBe(true);
});

/* It runs every clock test at five hours. On the three machines its own few tests asked for, that
   took over the 20 minutes the step has, twice, with nothing failing (2027-01-01). */
it('a change to the clock check gets every client machine, and its tests are still chosen', () => {
  const answer = plan(process.cwd(), changed('scripts/ci/clock-tests.mjs'));
  expect(answer.unit_shards).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(answer.engine_shards.length).toBeLessThan(14);
});

describe('ci.yml', () => {
  const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  it('a plan nobody made starts every machine, and only a finished plan stands the accounting down', () => {
    const step = jobs.changes.steps.find((s: { id?: string }) => s.id === 'plan');
    expect(step['continue-on-error']).toBe(true);
    for (const [job, output] of [
      ['unit_shards', 'unit_shards'],
      ['server_shards', 'engine_shards'],
      ['server_repository_readers', 'reader_shards'],
    ])
      expect(jobs[job].strategy.matrix.shard).toMatch(
        new RegExp(`^\\$\\{\\{ fromJSON\\(needs\\.changes\\.outputs\\.${output} \\|\\| '\\[1,2,3`)
      );
    expect(jobs.accounting_postgres.if).toContain("needs.changes.outputs.accounting != 'false'");
  });

  it('the publisher shares the selector with the pull request, and only the pull request narrows it', () => {
    const run = jobs.unit_shards.steps.find((s: { name?: string }) => s.name === 'Run Test Suite');
    expect(run.env.CHOSEN_TESTS).toBe("${{ needs.changes.outputs.engine_shards != '' }}");
    expect(readFileSync('scripts/ci/ui-test-selection.mjs', 'utf8')).toContain(
      "if (env.CHOSEN_TESTS !== 'true') return invoke('vitest', ['run', 'tests/', ...args]);"
    );
  });

  it('the publisher skips its own run only after a run of every client test, which a narrowed one is not', () => {
    // Only the one machine of a simple change has another name, the required one (2026-12-31).
    expect(jobs.unit_shards.name).toBe(
      "${{ needs.changes.outputs.tier == 'simple' && 'Client Unit Tests (vitest)' || " +
        "format('Client Unit Tests shard {0}{1}', matrix.shard, " +
        "needs.changes.outputs.engine_shards != '' && ' (chosen)' || '') }}"
    );
    const publish = readFileSync('.github/workflows/publish-club-arena.yml', 'utf8');
    expect(publish).toContain(
      'select(.name=="Client Unit Tests shard 8" and .conclusion=="success")'
    );
    expect(publish.split('echo "tests_proven=true"')).toHaveLength(2);
    expect(publish).toMatch(/"\$\{EVERY:-0\}" -ge 1 \]; then\n\s+echo "tests_proven=true"/);
  });

  it('a shard that cannot name its tests is red: all of them would not fit the machines started', () => {
    for (const job of ['server_shards', 'server_repository_readers']) {
      const step = jobs[job].steps.find((s: { id?: string }) => s.id === 'chosen');
      expect(step['continue-on-error']).toBeUndefined();
      expect(step.run).toMatch(/^node scripts\/ci\/affected-tests\.mjs list server > /);
    }
    expect(readFileSync('scripts/ci/affected-tests.mjs', 'utf8')).toContain(
      'if (!tests) process.exitCode = 1;'
    );
  });

  it('every client test still runs before the site is published, and every engine test before a release', () => {
    const publish = readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8');
    expect(publish).toContain('node scripts/ci/ui-test-selection.mjs unit --shard=');
    const release = readFileSync('.github/workflows/engine-release-prequalification.yml', 'utf8');
    for (const text of [publish, release]) {
      expect(text).not.toMatch(/SERVER_TEST_FILES|CHOSEN_TESTS/);
      expect(text).not.toContain('affected-tests');
    }
  });
});
