/**
 * A CHANGE IS JUDGED BY ITS OWN FILES (2026-12-25).
 *
 * Three required CI jobs compared GitHub's test merge with the main commit the
 * pull request event names, which can be hours old. Whatever other agents had
 * merged since was read as this pull request's work: run 51864996402 classified
 * 511 files for a pull request of 7 and ran 13 minutes of simulations it could
 * not affect; 4 of 15 runs that day were read this way.
 *
 * The comparison is now with the first parent of the test merge, and only when
 * its second parent is the pull request's head. The dangerous mistake is the
 * other direction: a branch that merged main into itself must never have its
 * own files hidden. Both are proved here on real repositories.
 *
 * Registry: docs/laws.d/a-change-is-judged-by-its-own-files.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { classifyGitChanges, testedBase } from '../scripts/ci/classify-ci-changes.mjs';
import { selectionInputs, simulationInputsUntouched } from '../scripts/ci/ui-test-selection.mjs';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';

vi.setConfig({ testTimeout: 60_000 });

let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    env: gitFixtureEnvironment(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const commit = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
  git('add', '-A');
  git('commit', '-q', '-m', path);
  return git('rev-parse', 'HEAD');
};

/** main at `old`, a pull request cut from it, then another agent's engine change on main. */
let old: string;
let pr: string;
let main: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'tested-base-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'fixture');
  commit('src/a.css', 'a { color: red; }\n');
  old = commit('server/src/engine.ts', 'export const a = 1;\n');
  git('checkout', '-q', '-b', 'pr');
  pr = commit('src/a.css', 'a { color: blue; }\n');
  git('checkout', '-q', 'main');
  main = commit('server/src/engine.ts', 'export const a = 2;\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** What GitHub checks out: main first, the pull request head second. */
const testMerge = (head: string) => {
  git('checkout', '-q', '--detach', 'main');
  git('merge', '-q', '--no-ff', '--no-edit', head);
  return git('rev-parse', 'HEAD');
};

describe('a change is judged by its own files', () => {
  it("does not count what others merged as the pull request's work", () => {
    const merge = testMerge(pr);
    // The control: without the pull request head this is the old reading.
    expect(classifyGitChanges({ cwd: repo, base: old, head: merge }).paths).toEqual([
      'server/src/engine.ts',
      'src/a.css',
    ]);
    const now = classifyGitChanges({ cwd: repo, base: testedBase(git, old, pr), head: merge });
    expect(now.complete).toBe(true);
    expect(now.paths).toEqual(['src/a.css']);
    expect(simulationInputsUntouched(repo, old, merge, '')).toBe(false);
    expect(simulationInputsUntouched(repo, old, merge, pr)).toBe(true);
  });

  it('the command CI runs reads the same files', () => {
    const merge = testMerge(pr);
    const say = (head: string) =>
      execFileSync(process.execPath, [resolve('scripts/ci/classify-ci-changes.mjs')], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...gitFixtureEnvironment(),
          CI_BASE_SHA: old,
          CI_HEAD_SHA: merge,
          CI_PR_HEAD_SHA: head,
          GITHUB_OUTPUT: join(repo, '..', `${basename(repo)}.out`),
        },
      });
    try {
      expect(say('')).toContain('Classified 2 paths');
      expect(say(pr)).toContain('Classified 1 paths');
    } finally {
      rmSync(join(repo, '..', `${basename(repo)}.out`), { force: true });
    }
  });

  it('page tests are chosen for the change even after main has moved', () => {
    testMerge(pr);
    expect(simulationInputsUntouched(repo, old, pr)).toBe(true);
    expect(selectionInputs(repo, old, pr, true).focused).toBe(true);
  });

  it('a branch that merged main into itself keeps every one of its files', () => {
    git('checkout', '-q', 'pr');
    commit('server/src/seat.ts', 'export const mine = 1;\n');
    git('merge', '-q', '--no-edit', 'main');
    const updated = git('rev-parse', 'HEAD');
    // Checked out on its own: its first parent is its own history, never the base.
    expect(testedBase(git, old, updated)).toBe(old);
    expect(testedBase(git, old, pr)).toBe(old);
    expect(
      classifyGitChanges({ cwd: repo, base: testedBase(git, old, updated), head: updated }).paths
    ).toContain('server/src/seat.ts');
    // And inside GitHub's test merge.
    const merge = testMerge(updated);
    const seen = classifyGitChanges({
      cwd: repo,
      base: testedBase(git, old, updated),
      head: merge,
    });
    expect(seen.paths).toEqual(['server/src/seat.ts', 'src/a.css']);
    expect(simulationInputsUntouched(repo, old, merge, updated)).toBe(false);
  });

  it('an engine change in the pull request is still seen, and so still tested', () => {
    git('checkout', '-q', 'pr');
    const engine = commit('server/src/seat.ts', 'export const mine = 1;\n');
    const merge = testMerge(engine);
    expect(simulationInputsUntouched(repo, old, merge, engine)).toBe(false);
    expect(
      classifyGitChanges({ cwd: repo, base: testedBase(git, old, engine), head: merge }).flags
        .server
    ).toBe(true);
  });

  it('anything unproved keeps the base of the event, which only ever runs more', () => {
    testMerge(pr);
    expect(testedBase(git, old, pr)).toBe(main);
    for (const head of ['', undefined, 'main', old, main])
      expect(testedBase(git, old, head)).toBe(old);
    const stranger = git('commit-tree', '-m', 'unrelated', git('rev-parse', `${old}^{tree}`));
    expect(testedBase(git, stranger, pr)).toBe(stranger);
    expect(testedBase(git, '', pr)).toBe('');
  });

  it('every CI step that reads the test merge also names the pull request head', () => {
    const lines = readFileSync(resolve('.github/workflows/ci.yml'), 'utf8').split('\n');
    const merges = lines.flatMap((l, i) =>
      /^\s+CI_HEAD_SHA: \$\{\{ github\.sha \}\}$/.test(l) ? [i] : []
    );
    expect(merges.length).toBeGreaterThanOrEqual(4);
    for (const i of merges)
      expect(lines[i + 1].trim(), `ci.yml:${i + 1}`).toBe(
        'CI_PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}'
      );
    // The scripts those steps run read it, and none compares with the event's base directly.
    for (const file of ['classify-ci-changes', 'graded-code-touch', 'run-docs-readers']) {
      const source = readFileSync(resolve(`scripts/ci/${file}.mjs`), 'utf8');
      expect(source, file).toMatch(/base: testedBaseOfStep\(/);
      expect(source, file).not.toMatch(/base: process\.env\.CI_BASE_SHA/);
    }
    expect(lines.join('\n')).toContain('base=$(node scripts/ci/tested-base.mjs)');
  });
});
