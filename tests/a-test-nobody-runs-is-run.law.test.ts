/**
 * A TEST NOBODY RUNS IS NOT A TEST (2027-01-02): scripts/ci/tests-nobody-runs.mjs.
 * About twenty `node --test` files were run by nothing, and one of them had failed
 * since the guard it tests was deleted.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { dueFor, main, nobodyRuns, pythonDueFor } from '../scripts/ci/tests-nobody-runs.mjs';

describe('which tests nobody runs', () => {
  const repo: Record<string, string> = {
    '.github/workflows/ci.yml': [
      'run: node --test tests/named.test.mjs',
      'run: node --test operations/kit/*.test.mjs',
      'run: bash scripts/ci/proof.sh',
      '# tests/commented.test.mjs was here once',
    ].join('\n'),
    'scripts/ci/proof.sh': 'node --test "$repo/tests/by-script.test.mjs"',
    'scripts/ci/idle.sh': 'node --test tests/by-nobodys-script.test.mjs',
    'tests/named.test.mjs': "import './by-import.test.mjs';",
    'tests/by-import.test.mjs': '',
    'tests/by-script.test.mjs': '',
    'tests/by-nobodys-script.test.mjs': '',
    'tests/by-vitest.law.test.ts': "spawnSync('node', ['--test', 'tests/spawned.test.mjs']);",
    'tests/spawned.test.mjs': '',
    'tests/also.law.test.ts':
      "spawnSync(node, [\n  '--test',\n  'tests/spawned-below.test.mjs',\n]);",
    'tests/spawned-below.test.mjs': '',
    'operations/kit/one.test.mjs': '',
    'tests/commented.test.mjs': '',
    'tests/new.test.mjs': "import '../src/thing.mjs'",
    'server/src/testing/horseRegression/vitest-runs-it.test.mjs': '',
  };
  const read = (path: string) => repo[path];
  const lost = nobodyRuns(Object.keys(repo), read);

  it('finds the ones no workflow reaches, by name, folder, script, import or vitest', () => {
    expect(lost).toEqual([
      'tests/by-nobodys-script.test.mjs',
      'tests/commented.test.mjs',
      'tests/new.test.mjs',
    ]);
  });

  it('runs those a change can break, and all of them on main', () => {
    expect(dueFor(lost, ['src/thing.mjs'], read)).toEqual(['tests/new.test.mjs']);
    expect(dueFor(lost, ['tests/commented.test.mjs'], read)).toEqual(['tests/commented.test.mjs']);
    expect(dueFor(lost, ['README.md'], read)).toEqual([]);
    expect(dueFor(lost, null, read)).toEqual(lost);
    expect(dueFor(lost, ['scripts/ci/tests-nobody-runs.mjs'], read)).toEqual(lost);
    expect(pythonDueFor(['scripts/ops/horse_study_store.py'])).toEqual(['scripts/ops']);
    expect(pythonDueFor(['src/App.tsx'])).toEqual([]);
    expect(pythonDueFor(null)).toHaveLength(2);
  });

  it('a change it cannot read is never a pass', () => {
    expect(main('.', [], {} as NodeJS.ProcessEnv)).toBe(3);
  });
});

it('CI runs them, on the daily run of main too', () => {
  const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const step = jobs.typecheck_compile.steps.find((one: { run?: string }) =>
    one.run?.includes('scripts/ci/tests-nobody-runs.mjs')
  );
  expect(step.if).toBe("steps.tier.outputs.tier != 'simple'");
  expect(Object.keys(step.env).sort()).toEqual(['CI_BASE_SHA', 'CI_HEAD_SHA']);
});
