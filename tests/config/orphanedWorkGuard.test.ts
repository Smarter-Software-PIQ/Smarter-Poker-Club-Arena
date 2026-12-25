/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE ORPHANED-WORK GUARD MUST NOT CRY WOLF (2026-08-23)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `scripts/ci/check-no-orphaned-work.mjs` refuses a push when a commit pinned
 * in `.agent/protected-commits.json` stops being an ancestor of HEAD. It
 * already forgives a cherry-pick, by comparing patch-ids.
 *
 * It could not forgive a SQUASH merge, which is how every pull request lands
 * in this repo. Squashing rewrites several commits into one, so the squashed
 * commit's patch-id matches none of its parts, and the pinned SHA — the
 * pre-merge local commit — can never be an ancestor either. Every pinned
 * commit therefore failed the guard permanently once its PR merged.
 *
 * Measured 2026-08-23: 38ee27b3d ("16 open Spins were advertising 0/3 while
 * holding 32 paid seats") blocked EVERY push from EVERY worktree, while all
 * 75 of its added lines sat on main and its own guard test passed there. A
 * guard that cries wolf gets switched off, and then the work is lost for real.
 *
 * The fix adds a last-resort content check. These tests pin its two halves:
 * it must forgive a squash merge, and it must STILL fail on genuinely lost
 * work — including the specific disaster the pin note describes, where a
 * stale-side merge kept the explanatory COMMENT and flattened the code under
 * it away. A check that counted comments would be satisfied by exactly the
 * catastrophe it exists to detect.
 *
 * Each case is a real throwaway git repository, because the thing under test
 * is git ancestry and there is no honest way to fake that.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitFixtureEnvironment } from '../helpers/gitFixtureEnvironment';

const GUARD = path.resolve(__dirname, '../..', 'scripts/ci/check-no-orphaned-work.mjs');

let repo: string;

// Git exports repository-local variables to push hooks. If those variables
// leak into this fixture, every command below targets the caller's worktree
// instead of the throwaway repository, and `commit('base')` can stage the
// real checkout as deleted. Strip every GIT_* override before invoking Git so
// cwd is the only repository selector. Global and system config must not inject
// hooks or other workstation behavior into the disposable fixture either.

/** Run a git command in the scratch repo; throws with output on failure. */
function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: gitFixtureEnvironment(),
  }).trim();
}

function write(file: string, body: string): void {
  const full = path.join(repo, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, body);
}

function commit(message: string): string {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

/** Pin one commit and run the guard. Returns its exit code and combined output. */
function runGuard(sha: string, note: string): { code: number; out: string } {
  write('.agent/protected-commits.json', JSON.stringify({ commits: [{ sha, note }] }, null, 2));
  try {
    const out = execFileSync('node', [GUARD], {
      cwd: repo,
      encoding: 'utf8',
      env: gitFixtureEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

let squashed = ''; // re-landed through a squash merge; its code survives
let orphaned = ''; // never merged; its code is nowhere
let flattened = ''; // stale-side merge kept the comment, dropped the code

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'orphan-guard-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'guard@test');
  git('config', 'user.name', 'Guard Test');
  // The guard resolves its pin file from cwd, so the scratch repo gets a copy
  // of the script under test rather than the guard being run from the repo.
  mkdirSync(path.join(repo, 'scripts/ci'), { recursive: true });
  copyFileSync(GUARD, path.join(repo, 'scripts/ci/check-no-orphaned-work.mjs'));
  write('a.js', 'base\n');
  commit('base');

  // ── squashed: two commits on a branch, squash-merged onto main ──────────
  git('checkout', '-q', '-b', 'feat');
  write('a.js', 'base\nconst KEEP_ME = computeKeepValue(1);\n');
  squashed = commit('adds KEEP');
  write('a.js', 'base\nconst KEEP_ME = computeKeepValue(1);\nconst OTHER = 2;\n');
  commit('adds OTHER');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--squash', 'feat');
  commit('squash merge of feat');

  // ── orphaned: committed, never merged, code exists nowhere on main ──────
  git('checkout', '-q', '-b', 'doomed');
  write('b.js', 'base\nconst GONE_FOREVER = deletedHelper(9);\n');
  orphaned = commit('adds GONE');
  git('checkout', '-q', 'main');

  // ── flattened: main took the COMMENT and dropped the code beneath it ────
  git('checkout', '-q', '-b', 'commentonly');
  write(
    'c.js',
    'base\n// Derive the count from SEAT rows, never the counter column.\nconst seatFirstCount = seats.filter((s) => !s.left_at).length;\n'
  );
  flattened = commit('adds comment and the code under it');
  git('checkout', '-q', 'main');
  write('c.js', 'base\n// Derive the count from SEAT rows, never the counter column.\n');
  commit('stale-side merge: comment survived, code flattened away');
  // The full suite creates substantial concurrent filesystem pressure. Keep
  // the guard strict while allowing its real multi-branch Git fixture to land.
}, 30_000);

afterAll(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

describe('a squash-merged commit is not treated as lost', () => {
  it('is genuinely not an ancestor, so the older checks cannot save it', () => {
    // Guarding the premise: if this ever became an ancestor, the test below
    // would pass for the wrong reason and stop protecting anything.
    expect(() => git('merge-base', '--is-ancestor', squashed, 'main')).toThrow();
  });

  it('passes, because every code line it added is still on main', () => {
    const { code, out } = runGuard(squashed, 'squash-merged');
    expect(code).toBe(0);
    expect(out).toMatch(/re-landed|still on main/i);
  });
});

describe('genuinely lost work still fails, loudly', () => {
  it('fails when the commit is orphaned and its code is nowhere', () => {
    const { code, out } = runGuard(orphaned, 'genuinely lost');
    expect(code).toBe(1);
    expect(out).toContain('ORPHANED');
  });

  it('names the exact lines that went missing, not just the SHA', () => {
    const { out } = runGuard(orphaned, 'genuinely lost');
    expect(out).toContain('const GONE_FOREVER = deletedHelper(9);');
  });

  it('is NOT fooled when only the explanatory comment survived', () => {
    // The disaster recorded in the note pinned to 38ee27b3d, verbatim: the
    // change "merged as an explanatory comment while the code under it was
    // flattened away". Comments must never count as survival.
    const { code, out } = runGuard(flattened, 'comment merged, code flattened away');
    expect(code).toBe(1);
    expect(out).toContain('seatFirstCount');
  });
});

/**
 * A SHALLOW CLONE IS COMPLETED ONCE, NOT DEEPENED ON EVERY PUSH (2026-12-25).
 *
 * The guard ran `git fetch --deepen 250 origin` (every branch) whenever the
 * clone was shallow, and left it shallow. The shared Mac clone was shallow, so
 * every push of every agent paid about five minutes for it, and five of the six
 * protected commits were skipped as "not present" while sitting on main.
 */
describe('a shallow clone is completed once and then checked for real', () => {
  it('fetches main only, leaves the clone complete, verifies the pin, and fetches nothing next time', () => {
    const work = mkdtempSync(path.join(tmpdir(), 'orphan-guard-shallow-'));
    const env = gitFixtureEnvironment();
    const run = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    try {
      const origin = path.join(work, 'origin');
      mkdirSync(origin);
      run(origin, 'init', '-q', '-b', 'main');
      run(origin, 'config', 'user.email', 'guard@test');
      run(origin, 'config', 'user.name', 'Guard Test');
      const shas: string[] = [];
      for (let i = 1; i <= 6; i++) {
        writeFileSync(path.join(origin, 'f.js'), `const v = ${i};\n`);
        run(origin, 'add', '-A');
        run(origin, 'commit', '-q', '-m', `c${i}`);
        shas.push(run(origin, 'rev-parse', 'HEAD'));
      }
      run(origin, 'branch', 'someone-elses-branch');

      // The state of the shared clone: every object is here, and one old commit is recorded as a boundary.
      const clone = path.join(work, 'clone');
      run(work, 'clone', '-q', '--single-branch', pathToFileURL(origin).href, clone);
      writeFileSync(path.join(clone, '.git', 'shallow'), `${shas[2]}\n`);
      expect(run(clone, 'rev-parse', '--is-shallow-repository')).toBe('true');
      expect(() => run(clone, 'merge-base', '--is-ancestor', shas[0], 'HEAD')).toThrow();
      mkdirSync(path.join(clone, '.agent'));
      writeFileSync(
        path.join(clone, '.agent', 'protected-commits.json'),
        JSON.stringify({ commits: [{ sha: shas[0] }, { sha: shas[1] }] })
      );

      const bin = path.join(work, 'bin');
      const log = path.join(work, 'fetches.txt');
      mkdirSync(bin);
      writeFileSync(log, '');
      const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(
        path.join(bin, 'git'),
        `#!/bin/sh\n[ "$1" = fetch ] && echo "$*" >> "${log}"\nexec "${real}" "$@"\n`,
        { mode: 0o755 }
      );
      const guard = () =>
        execFileSync(process.execPath, [GUARD], {
          cwd: clone,
          encoding: 'utf8',
          env: { ...env, PATH: `${bin}:${process.env.PATH ?? ''}` },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      const fetches = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);

      expect(guard()).toMatch(/All 2 protected commit\(s\) still on main/);
      expect(run(clone, 'rev-parse', '--is-shallow-repository')).toBe('false');
      expect(fetches()).toHaveLength(1);
      expect(fetches()[0]).toMatch(/ origin main$/);
      // A clone with every object is not turned into a partial one.
      expect(fetches()[0]).not.toContain('--filter');
      expect(run(clone, 'branch', '-r')).not.toContain('someone-elses-branch');

      expect(guard()).toMatch(/All 2 protected commit\(s\) still on main/);
      expect(fetches()).toHaveLength(1);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 30_000);

  it('a check that fetches one missing commit never makes a complete clone shallow', async () => {
    const { haveCommit } = await import('../../scripts/ci/check-alert-rules-match.mjs');
    const work = mkdtempSync(path.join(tmpdir(), 'one-commit-fetch-'));
    const env = gitFixtureEnvironment();
    const run = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    try {
      const origin = path.join(work, 'origin');
      mkdirSync(origin);
      run(origin, 'init', '-q', '-b', 'main');
      run(origin, 'config', 'user.email', 'guard@test');
      run(origin, 'config', 'user.name', 'Guard Test');
      run(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
      run(origin, 'commit', '-q', '--allow-empty', '-m', 'one');
      const url = pathToFileURL(origin).href;
      run(work, 'clone', '-q', url, 'complete');
      run(work, 'clone', '-q', '--depth=1', url, 'runner');
      run(origin, 'commit', '-q', '--allow-empty', '-m', 'two');
      run(origin, 'commit', '-q', '--allow-empty', '-m', 'three');
      const wanted = run(origin, 'rev-parse', 'HEAD');

      const complete = path.join(work, 'complete');
      expect(haveCommit(wanted, complete)).toBe(true);
      expect(run(complete, 'rev-parse', '--is-shallow-repository')).toBe('false');
      // A runner's shallow checkout still fetches the one commit and no more.
      const runner = path.join(work, 'runner');
      expect(haveCommit(wanted, runner)).toBe(true);
      expect(run(runner, 'rev-list', '--count', wanted)).toBe('1');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 30_000);
});
