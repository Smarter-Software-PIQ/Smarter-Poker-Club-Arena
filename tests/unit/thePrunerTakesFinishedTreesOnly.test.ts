/**
 * scripts/prune-stale-worktrees.sh, run for real against a throwaway clone.
 * 2026-12-30: 575 worktrees were registered on the Mac and the janitor removed
 * almost none. Two of its own faults are held here: a branch of several commits
 * that landed as one squash was called "unpushed", and it read every file of
 * every tree before asking anything cheap. The other half of each case is that
 * nothing holding work, a lock or a recent hand is ever removed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
const PRUNER = join(ROOT, 'scripts/prune-stale-worktrees.sh');
const OLD = new Date(Date.now() - 10 * 86_400_000);
let dir = '';
let clone = '';
let dry = '';
let real = '';
let statusCalls: string[] = [];

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: dir, ...extra };
  for (const k of Object.keys(e)) if (k.startsWith('GIT_') && !(k in extra)) delete e[k];
  return e;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    env: env({ GIT_COMMITTER_DATE: OLD.toISOString(), GIT_AUTHOR_DATE: OLD.toISOString() }),
    encoding: 'utf8',
  }).trim();
const at = (name: string) => join(dir, 'trees', name);
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `${file} ${text.trim()}`);
};
/** A tree on its own branch, whose HEAD last moved ten days ago. */
const tree = (name: string, commits: number) => {
  git(clone, 'worktree', 'add', '-q', '-b', name, at(name), 'main');
  for (let i = 1; i <= commits; i++) commit(at(name), `${name}.txt`, `line ${i}\n`);
};
const age = (name: string) =>
  utimesSync(join(clone, '.git/worktrees', name, 'logs/HEAD'), OLD, OLD);
const squash = (name: string) => {
  git(clone, 'merge', '-q', '--squash', name);
  git(clone, 'commit', '-q', '-m', `${name} (#1)`);
};
const run = (...args: string[]) => {
  const trace = join(dir, `trace${args.length}`);
  const r = spawnSync('bash', [PRUNER, ...args], {
    cwd: clone,
    env: env({
      GIT_TRACE2_EVENT: trace,
      GUARDED_DELETE_LINK_ROOTS: join(dir, 'none'),
      GUARDED_DELETE_PLIST_DIRS: join(dir, 'none'),
      GUARDED_DELETE_CONFIG_FILES: join(dir, 'none/x.json'),
      GUARDED_DELETE_REPOS: clone,
      GUARDED_DELETE_LOG: join(dir, 'guard.log'),
    }),
    encoding: 'utf8',
  });
  statusCalls = readFileSync(trace, 'utf8')
    .split('\n')
    .filter((l) => l.includes('"argv"') && l.includes('"status"'));
  return r.stdout + r.stderr;
};

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'pruner-')));
  clone = join(dir, 'clone');
  for (const d of ['trees', 'none']) mkdirSync(join(dir, d));
  git(dir, 'init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git'));
  git(dir, 'init', '-q', '-b', 'main', clone);
  commit(clone, 'base.txt', 'base\n');
  git(clone, 'remote', 'add', 'origin', join(dir, 'origin.git'));

  tree('squashed', 3);
  tree('partly', 3);
  tree('unpushed', 2);
  tree('dirty', 2);
  tree('locked', 2);
  tree('killed', 2);
  tree('creating', 2);
  tree('today', 2);
  for (const t of ['squashed', 'dirty', 'locked', 'killed', 'creating', 'today']) squash(t);
  // 'partly' landed two of its three commits; the last exists only here.
  git(clone, 'merge', '-q', '--squash', 'partly~1');
  git(clone, 'commit', '-q', '-m', 'partly (#2)');
  git(clone, 'push', '-q', 'origin', 'main');

  writeFileSync(join(at('dirty'), 'note.txt'), 'mine\n');
  git(clone, 'worktree', 'lock', '--reason', 'lane tree: keep', at('locked'));
  for (const t of ['killed', 'creating'])
    git(clone, 'worktree', 'lock', '--reason', 'initializing', at(t));
  utimesSync(join(clone, '.git/worktrees/killed/locked'), OLD, OLD);
  for (const t of ['squashed', 'partly', 'unpushed', 'dirty', 'locked', 'killed', 'creating'])
    age(t);

  dry = run('--dry-run');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the pruner takes finished trees only', () => {
  it('a dry run names what it would take and changes nothing', () => {
    expect(dry).toContain(`PRUNE (dry-run)   ${at('squashed')}`);
    expect(dry).toContain(`PRUNE (dry-run)   ${at('killed')}`);
    expect(dry.match(/^PRUNE \(dry-run\)/gm)).toHaveLength(2);
    for (const t of ['squashed', 'killed']) expect(existsSync(at(t))).toBe(true);
    expect(existsSync(join(clone, '.git/worktrees/killed/locked'))).toBe(true);
  });

  it('reads the files only of a tree that passed every cheap question', () => {
    // squashed, killed, dirty: not the locked, recent or unpushed ones.
    expect(statusCalls).toHaveLength(3);
  });

  it('takes a branch of several commits that landed as one squash, and nothing else', () => {
    real = run();
    expect(real).toContain(`PRUNED            ${at('squashed')}`);
    expect(existsSync(at('squashed'))).toBe(false);
    for (const t of ['partly', 'unpushed', 'dirty', 'locked', 'creating', 'today'])
      expect(existsSync(at(t)), t).toBe(true);
    expect(real).toContain(`KEEP  (unpushed!) ${at('partly')}`);
    expect(real).toContain(`KEEP  (unpushed!) ${at('unpushed')}`);
    expect(real).toContain(`KEEP  (dirty)     ${at('dirty')}`);
    expect(real).toContain(`KEEP  (active)    ${at('today')}`);
    // The commits stay on their branch whatever happens to the folder.
    expect(git(clone, 'rev-parse', '--verify', 'squashed')).toMatch(/^[0-9a-f]{40}$/);
  });

  it("never takes a person's lock off, and counts it; git's own abandoned one is no lock", () => {
    expect(real).toContain(`KEEP  (locked)    ${at('locked')}   <- lane tree: keep`);
    expect(real).toContain('2 locked');
    expect(existsSync(join(clone, '.git/worktrees/locked/locked'))).toBe(true);
    // Being created now, against killed ten days ago.
    expect(existsSync(at('creating'))).toBe(true);
    expect(existsSync(at('killed'))).toBe(false);
  });
});
