/**
 * LAW (2026-12-25): the cashier proof judges the live page with the cases that
 * shipped with it, not with the ones main has gained since.
 *
 * WHY IT BROKE. The proof checks out main as it is when the dispatch arrives.
 * Main is usually ahead of the client that was just published, so any Cashier
 * change in between turned the proof red with nothing wrong.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error untyped verification module
import { useServedTests } from '../scripts/verification-harness/cashier-ui-proof.mjs';

let dir = '';
let served = '';
const run = (...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8', stdio: 'pipe' }
  ).trim();
const put = (path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (path: string) => readFileSync(join(dir, path), 'utf8');

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'served-tests-'));
  run('init', '-q');
  put('src/page.tsx', 'served page');
  put('tests/e2e/case.spec.ts', 'served case');
  put('scripts/proof.mjs', 'served tool');
  run('add', '-A');
  run('commit', '-qm', 'served');
  served = run('rev-parse', 'HEAD');
  put('src/page.tsx', 'newer page');
  put('src/added.tsx', 'newer');
  put('tests/e2e/case.spec.ts', 'newer case');
  put('scripts/proof.mjs', 'newer tool');
  run('add', '-A');
  run('commit', '-qm', 'main moved on');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('LAW - the live cashier is tested by its own tests', () => {
  it('uses the served page and cases, and keeps the verifier it was started from', () => {
    const head = run('rev-parse', 'HEAD');
    useServedTests(served, run);
    expect(read('src/page.tsx')).toBe('served page');
    expect(read('tests/e2e/case.spec.ts')).toBe('served case');
    expect(existsSync(join(dir, 'src/added.tsx'))).toBe(false);
    expect(read('scripts/proof.mjs')).toBe('newer tool');
    expect(run('rev-parse', 'HEAD')).toBe(head);
  });

  it('refuses a client that is not one exact commit, or one it cannot read', () => {
    expect(() => useServedTests('main', run)).toThrow('no exact commit');
    expect(() => useServedTests('f'.repeat(40), run)).toThrow();
  });

  it('every pin selects them, after the served commit is proved to be on main', () => {
    const source = readFileSync(
      join(__dirname, '../scripts/verification-harness/cashier-ui-proof.mjs'),
      'utf8'
    );
    const pin = source.slice(source.indexOf('export async function pin('));
    expect(pin).not.toContain('differs from the verifier source');
    const onMain = pin.indexOf("git('merge-base', '--is-ancestor', clientSha, 'origin/main')");
    expect(onMain).toBeGreaterThan(0);
    expect(pin.indexOf('useServedTests(clientSha)')).toBeGreaterThan(onMain);
  });
});
