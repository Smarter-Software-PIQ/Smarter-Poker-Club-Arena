/**
 * WHAT CI REFUSES IN SECONDS IS REFUSED BEFORE THE PUSH (2026-12-26).
 *
 * 83 of 272 test runs in one day failed a test. Most of the rules behind them
 * could have answered on the author's machine: the pre-push hook ran five of
 * CI's 24 quick guards, found only the tests that NAME a changed file, and the
 * security note was first asked for by GitHub.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  ciGuards,
  folderRules,
  FOLDER_RULE_SECONDS,
  foldersNamed,
} from '../scripts/ci/first-try-checks.mjs';
import { evaluate } from '../scripts/ci/check-sensitive-paths-reviewed.mjs';
import { parseRefusals, parseVitestLog, secondsOf } from '../scripts/ci/client-test-seconds.mjs';

const ROOT = join(__dirname, '..');
const HOOK = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
const CI = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');

function repository(files: Record<string, string>, use: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'first-try-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('the guards', () => {
  it("are the commands of ci.yml's own step, every one, so there is no second list", () => {
    const guards = ciGuards(CI);
    expect(guards.length).toBeGreaterThanOrEqual(24);
    expect(guards).toContain('node scripts/ci/check-server-test-determinism.mjs');
    expect(guards).toContain('node scripts/ci/report-source-grep-tests.mjs --ratchet');
  });

  it('a step it cannot read is an error, never an empty list that passes', () => {
    expect(() => ciGuards('jobs: {}')).toThrow(/could not be read/);
    expect(() => ciGuards("<<'GUARDS'\n  curl x | sh\n  GUARDS\n")).toThrow(/could not be read/);
  });
});

describe('the rules that read a folder', () => {
  const lister = (folder: string) => `readdirSync(join(ROOT, ${folder}))`;
  const files = {
    'src/pages/A.tsx': '',
    'docs/laws.d/a.md': '',
    '.github/workflows/ci.yml': '',
    'tests/reads-pages.law.test.ts': lister("'src', 'pages'"),
    'tests/reads-docs.law.test.ts': lister("'docs/laws.d'"),
    'tests/reads-workflows.law.test.ts': lister("'.github/workflows'"),
    'tests/reads-all.law.test.ts': "execFileSync('git', ['ls-files'])",
    'tests/names-only.test.ts': "readFileSync('src/pages/A.tsx')",
  };

  it('are found by the folder they list, a dotted one too', () =>
    repository(files, (root) => {
      const found = (path: string) => folderRules(root, [path], { refusals: {} }).run.sort();
      expect(found('src/pages/A.tsx')).toEqual([
        'tests/reads-all.law.test.ts',
        'tests/reads-pages.law.test.ts',
      ]);
      expect(found('.github/workflows/ci.yml')).toContain('tests/reads-workflows.law.test.ts');
      expect(found('docs/laws.d/new.md')).toContain('tests/reads-docs.law.test.ts');
      expect([...foldersNamed(root, "join(ROOT, 'src', 'pages')")].sort()).toEqual([
        'src',
        'src/pages',
      ]);
    }));

  it('keep to the time limit, those that refused somebody first, and count what is left', () =>
    repository(files, (root) => {
      const one = secondsOf('tests/reads-pages.law.test.ts');
      const refusals = { 'tests/reads-pages.law.test.ts': 3 };
      const { run, left } = folderRules(root, ['src/pages/A.tsx'], { limit: one, refusals });
      expect(run).toEqual(['tests/reads-pages.law.test.ts']);
      expect(left).toBe(1);
    }));

  it('take seconds on a push, not minutes (owner, November 19: simple changes were checked too long)', () => {
    expect(FOLDER_RULE_SECONDS).toBeLessThanOrEqual(60);
  });
});

describe('the security review', () => {
  const codeowners = '/supabase/migrations/ @x\n';
  const files = ['supabase/migrations/1_a.sql'];
  const review =
    'fix: a\n\nSecurity review: only the engine role may call it; the refusal test proves it.';

  it('counts wherever it is written: the pull request, or any of its commits', () => {
    expect(evaluate({ files, body: '', commits: ['first', review], codeowners }).verdict).toBe(
      'pass'
    );
    expect(evaluate({ files, body: review, commits: [], codeowners }).verdict).toBe('pass');
  });

  it('is still refused when nobody wrote one, or wrote a placeholder', () => {
    expect(evaluate({ files, body: '', commits: ['first'], codeowners }).verdict).toBe('fail');
    expect(
      evaluate({ files, body: '', commits: ['Security review: none'], codeowners }).verdict
    ).toBe('fail');
  });
});

it('the hook asks before it runs any suite, and stops the push', () => {
  const asks = HOOK.indexOf('node "$CA_TREE_TOP/scripts/ci/first-try-checks.mjs" $FILES');
  expect(asks).toBeGreaterThan(-1);
  expect(asks).toBeLessThan(HOOK.indexOf('# BEGIN TARGETED CLIENT PREFLIGHT'));
  expect(HOOK.slice(asks, HOOK.indexOf('# FAST NEW-MIGRATION', asks))).toMatch(
    /1\) echo .*; exit 1 ;;/
  );
  const rules = HOOK.indexOf('first-try-checks.mjs" --folder-rules $FILES');
  expect(rules).toBeGreaterThan(asks);
  expect(rules).toBeLessThan(HOOK.indexOf('# END TARGETED CLIENT PREFLIGHT'));
});

it('the times and refusals are read from what vitest prints', () => {
  const log =
    '2026Z \u001b[32m✓\u001b[39m |page| tests/a.test.tsx (3 tests) 1234ms\n' +
    ' ✓ tests/b.law.test.ts (12 tests | 1 skipped) 56ms\n FAIL  |page| tests/c.test.ts > x\n';
  expect(parseVitestLog(log)).toEqual({ 'tests/a.test.tsx': 1234, 'tests/b.law.test.ts': 56 });
  expect([...parseRefusals(log)]).toEqual(['tests/c.test.ts']);
});
