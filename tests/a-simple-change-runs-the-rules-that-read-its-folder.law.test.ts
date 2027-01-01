/**
 * A SIMPLE CHANGE RUNS THE RULES THAT READ ITS FOLDER (2026-12-26, moved 2026-12-27).
 *
 * A rule that lists a folder never names the file a change adds to it, so a search for the file's
 * name misses it. These find it. They ran before a push for one day; GitHub runs them now, for a
 * simple change (scripts/ci/change-tier.mjs). A security note may stand in any commit.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { folderRules, foldersNamed } from '../scripts/ci/first-try-checks.mjs';
import { evaluate } from '../scripts/ci/check-sensitive-paths-reviewed.mjs';
import { parseRefusals, parseVitestLog, secondsOf } from '../scripts/ci/client-test-seconds.mjs';

function repository(files: Record<string, string>, check: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'first-try-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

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

it('the times and refusals are read from what vitest prints', () => {
  const log =
    '2026Z \u001b[32m✓\u001b[39m |page| tests/a.test.tsx (3 tests) 1234ms\n' +
    ' ✓ tests/b.law.test.ts (12 tests | 1 skipped) 56ms\n FAIL  |page| tests/c.test.ts > x\n';
  expect(parseVitestLog(log)).toEqual({ 'tests/a.test.tsx': 1234, 'tests/b.law.test.ts': 56 });
  expect([...parseRefusals(log)]).toEqual(['tests/c.test.ts']);
});
