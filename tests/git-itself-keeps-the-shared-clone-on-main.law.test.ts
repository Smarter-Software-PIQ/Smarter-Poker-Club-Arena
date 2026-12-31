/**
 * LAW - GIT ITSELF KEEPS THE SHARED CLONE ON main, WHATEVER TYPED THE COMMAND (2026-12-31).
 *
 * The first guard (the-shared-clone-is-never-switched-by-a-tool) reads the text of one
 * tool. A `cd` into the clone through the Mac's terminal, or a script, went round it.
 * This one runs inside git, before the tree is touched, so these tests run real git on a
 * throwaway clone and compare the tree, the index and HEAD before and after.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
let home = '';
let clone = '';
let tree = '';

const env = () => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(e))
    if (k.startsWith('GIT_') && k !== 'GIT_CONFIG_NOSYSTEM') delete e[k];
  return e;
};
/** git with the guard off, for arranging and for looking. */
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
const run = (command: string, cwd = clone) =>
  spawnSync('bash', ['-c', command], { cwd, env: env(), encoding: 'utf8' });
const state = () => ({
  head: readFileSync(join(clone, '.git/HEAD'), 'utf8'),
  status: git(clone, 'status', '--porcelain'),
  file: readFileSync(join(clone, 'file.txt'), 'utf8'),
  stashes: git(clone, 'stash', 'list'),
  lock: existsSync(join(clone, '.git/index.lock')),
});

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'shared-clone-in-git-'));
  clone = join(home, 'Documents/club-arena');
  tree = join(home, 'tree');
  mkdirSync(join(clone, '.husky'), { recursive: true });
  git(clone, 'init', '-q', '-b', 'main');
  git(clone, 'config', 'user.name', 't');
  git(clone, 'config', 'user.email', 't@example.test');
  copyFileSync(
    join(ROOT, '.husky/reference-transaction'),
    join(clone, '.husky/reference-transaction')
  );
  chmodSync(join(clone, '.husky/reference-transaction'), 0o755);
  writeFileSync(join(clone, 'file.txt'), 'one');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'one');
  git(clone, 'switch', '-q', '-c', 'other');
  writeFileSync(join(clone, 'file.txt'), 'two');
  git(clone, 'commit', '-q', '-am', 'two');
  git(clone, 'switch', '-q', 'main');
  git(clone, 'config', 'extensions.worktreeConfig', 'true');
  git(clone, 'config', 'core.hooksPath', '.husky');
  const installed = run(`bash ${join(ROOT, 'operations/ops-mac/install-shared-clone-guard.sh')}`);
  expect(installed.stderr).toBe('');
  expect(installed.status).toBe(0);
});
beforeEach(() => {
  git(clone, 'switch', '-q', '-f', 'main');
  git(clone, 'reset', '-q', '--hard', 'main');
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const REFUSED = [
  'git switch other',
  'git switch -f other',
  'git switch -c fix/x other',
  'git switch -c fix/x',
  'git switch --detach main',
  'git checkout other',
  'git checkout -b fix/x other',
  'git checkout -b fix/x',
  'git checkout --detach',
  'git reset --hard',
  'git reset --hard other',
  'git reset --keep other',
  'git stash',
  'git stash push -m note',
  'git stash -u',
];

describe('git itself keeps the shared clone on main', () => {
  it.each(REFUSED)('refuses, and leaves everything as it was: %s', (command) => {
    writeFileSync(join(clone, 'file.txt'), 'an edit somebody has not saved');
    const before = state();
    const r = run(command);
    expect(r.stderr).toContain('REFUSED, nothing was changed');
    expect(r.status).not.toBe(0);
    expect(state()).toEqual(before);
    expect(git(clone, 'branch', '--list', 'fix/x')).toBe('');
  });

  it('refuses a pop, which no other hook can', () => {
    writeFileSync(join(clone, 'file.txt'), 'three');
    git(clone, 'stash');
    const before = state();
    expect(run('git stash pop').stderr).toContain('REFUSED');
    expect(run('git stash apply').stderr).toContain('REFUSED');
    expect(state()).toEqual(before);
    git(clone, 'stash', 'drop');
  });

  it.each([
    'cd "$HOME/Documents/club-arena" && git switch other',
    'D=Documents; cd ~/$D/club-arena; git switch other',
    'git -C ~/Documents/club-arena switch other',
    'printf "cd ~/Documents/club-arena\\ngit switch other\\n" > ~/s.sh; sh ~/s.sh',
    'cd ~/Documents/club-arena/.husky && git checkout other',
  ])('by any route: %s', (command) => {
    expect(run(command, home).stderr).toContain('REFUSED');
    expect(state().head).toBe('ref: refs/heads/main\n');
  });

  it.each([
    'git status',
    'git switch main',
    'git checkout main',
    'git checkout -- file.txt',
    'git checkout file.txt',
    'git checkout other -- file.txt',
    'git reset -q',
    'git reset --soft HEAD',
    'git stash list',
    'git branch made && git branch -D made',
    'git log --grep checkout',
    'git fetch . other',
  ])('allows: %s', (command) => {
    const r = run(command);
    expect(r.stderr).not.toContain('REFUSED');
    expect(r.status).toBe(0);
  });

  it('allows the update of the clone, by merge and by pull', () => {
    for (const update of ['git merge --ff-only other', 'git pull -q --ff-only . other']) {
      expect(run(update).status).toBe(0);
      expect(readFileSync(join(clone, 'file.txt'), 'utf8')).toBe('two');
      git(clone, 'reset', '-q', '--hard', 'HEAD~1');
    }
  });

  it('says nothing in a linked worktree, even one that copied the setting', () => {
    expect(run(`git worktree add -q -b mine ${tree}`).status).toBe(0);
    git(tree, 'config', '--worktree', 'core.fsmonitor', join(home, 'bin/ca-shared-clone-guard'));
    const r = run(
      'git switch -c a && git switch -c b other && git switch mine && echo x > file.txt && git reset --hard',
      tree
    );
    expect(r.stderr).not.toContain('REFUSED');
    expect(r.status).toBe(0);
  });

  it('the installer touches only the clone it is given, and never a config all worktrees share', () => {
    expect(readFileSync(join(clone, '.git/config'), 'utf8')).not.toContain('fsmonitor');
    const plain = join(home, 'plain');
    git(home, 'init', '-q', plain);
    const r = run(
      `bash ${join(ROOT, 'operations/ops-mac/install-shared-clone-guard.sh')} ${plain}`
    );
    expect(r.status).toBe(1);
    expect(readFileSync(join(plain, '.git/config'), 'utf8')).not.toContain('fsmonitor');
    expect(
      readFileSync(join(ROOT, 'operations/ops-mac/install-mac-housekeeping.sh'), 'utf8')
    ).toContain('install-shared-clone-guard.sh');
  });
});
