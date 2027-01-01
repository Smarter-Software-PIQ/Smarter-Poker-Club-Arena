/**
 * scripts/ops/save-agent-work.sh copies uncommitted agent work into the shared
 * clone's object store, on the internal disk, because the external drives that
 * hold the worktrees drop off the bus. The dangerous directions are: changing the
 * worktree it reads, sending anything to the public repository, and saving a
 * credential. Each is run for real here against a throwaway clone.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../..');
const SAVE = join(ROOT, 'scripts/ops/save-agent-work.sh');
let dir: string;
let clone: string;
let tree: string;

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, CA_CLONE: clone, ...extra };
  for (const k of Object.keys(e)) if (k.startsWith('GIT_')) delete e[k];
  return e;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
  }).trim();
const save = (extra: Record<string, string> = {}, ...args: string[]) => {
  const r = spawnSync('bash', [SAVE, ...args], { env: env(extra), encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
};
const saved = (path: string) => git(clone, 'show', `refs/agent-saves/lane:${path}`);
const savedFiles = () =>
  git(clone, 'ls-tree', '-r', '--name-only', 'refs/agent-saves/lane').split('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'save-agent-work-'));
  clone = join(dir, 'clone');
  tree = join(dir, 'lane');
  git(dir, 'init', '-q', '-b', 'main', clone);
  writeFileSync(join(clone, '.gitignore'), 'ignored/\n*.log\n');
  writeFileSync(join(clone, 'a.txt'), 'one\n');
  writeFileSync(join(clone, 'gone.txt'), 'x\n');
  writeFileSync(join(clone, 'config.txt'), 'safe\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'one');
  git(clone, 'worktree', 'add', '-q', '-b', 'lane', tree);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const dirty = () => {
  writeFileSync(join(tree, 'a.txt'), 'two\n');
  writeFileSync(join(tree, 'staged.txt'), 'staged\n');
  git(tree, 'add', 'staged.txt');
  writeFileSync(join(tree, 'new file.txt'), 'untracked\n');
  writeFileSync(join(tree, 'noise.log'), 'ignored');
  symlinkSync('a.txt', join(tree, 'link'));
  unlinkSync(join(tree, 'gone.txt'));
};

describe('save-agent-work.sh', () => {
  it('saves tracked, staged, untracked and deleted work and leaves the worktree alone', () => {
    dirty();
    const index = join(clone, '.git/worktrees/lane/index');
    const before = [git(tree, 'status', '--porcelain'), git(tree, 'rev-parse', 'HEAD')];
    const indexBytes = readFileSync(index);
    const r = save();
    expect(r.out).toContain('saved  refs/agent-saves/lane');
    expect(readFileSync(index).equals(indexBytes)).toBe(true);
    expect([git(tree, 'status', '--porcelain'), git(tree, 'rev-parse', 'HEAD')]).toEqual(before);
    expect(saved('a.txt')).toBe('two');
    expect(saved('new file.txt')).toBe('untracked');
    expect(savedFiles().sort()).toEqual(
      ['.gitignore', 'a.txt', 'config.txt', 'link', 'new file.txt', 'staged.txt'].sort()
    );
    expect(git(clone, 'stash', 'list')).toBe('');
    expect(git(clone, 'for-each-ref', '--format=%(refname)', 'refs/heads')).toBe(
      'refs/heads/lane\nrefs/heads/main'
    );
  });

  it('sees an edit of the same size made in the second the index was written', () => {
    // git tells such an edit by the age of the index file, so the copy must keep that age.
    git(clone, 'config', 'core.trustctime', 'false');
    const second = new Date('2026-12-30T12:00:00Z');
    const file = join(tree, 'a.txt');
    const index = join(clone, '.git/worktrees/lane/index');
    utimesSync(file, second, second);
    git(tree, 'update-index', '--refresh');
    utimesSync(index, second, second);
    writeFileSync(file, 'two\n');
    utimesSync(file, second, second);
    save();
    expect(saved('a.txt')).toBe('two');
  });

  it('restores into a new worktree after the first one is lost', () => {
    dirty();
    save();
    rmSync(tree, { recursive: true, force: true });
    const back = join(dir, 'back');
    const base = git(clone, 'log', '-1', '--format=%s', 'refs/agent-saves/lane').split(' ')[1];
    git(clone, 'worktree', 'add', '-q', '--detach', back, base);
    git(back, 'restore', '--source=refs/agent-saves/lane', '--worktree', '--', '.');
    expect(readFileSync(join(back, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(back, 'new file.txt'), 'utf8')).toBe('untracked\n');
    expect(existsSync(join(back, 'gone.txt'))).toBe(false);
  });

  it('saves again only when the work changed, and keeps the save before it', () => {
    dirty();
    save();
    const first = git(clone, 'rev-parse', 'refs/agent-saves/lane');
    save();
    expect(git(clone, 'rev-parse', 'refs/agent-saves/lane')).toBe(first);
    writeFileSync(join(tree, 'a.txt'), 'three\n');
    save();
    expect(git(clone, 'rev-parse', 'refs/agent-saves/lane^')).toBe(first);
    // Work that was thrown away stays in the last save.
    git(tree, 'reset', '-q', '--hard');
    git(tree, 'clean', '-fdq');
    save();
    expect(saved('a.txt')).toBe('three');
  });

  it('never saves an env file, a file over 20 MB or a live credential, and never prints one', () => {
    const key = `sk_live_${'9kQ2vXw7LmB4nRtY8sZcD3fG'}`;
    writeFileSync(join(tree, '.env.local'), 'A=b\n');
    writeFileSync(join(tree, 'big.bin'), Buffer.alloc(20 * 1024 * 1024 + 1));
    writeFileSync(join(tree, 'leak.txt'), `key ${key}\n`);
    writeFileSync(join(tree, 'config.txt'), `key ${key}\n`);
    writeFileSync(join(tree, 'a.txt'), 'kept\n');
    const r = save();
    expect(saved('a.txt')).toBe('kept');
    expect(saved('config.txt')).toBe('safe');
    expect(savedFiles()).not.toContain('leak.txt');
    expect(savedFiles()).not.toContain('.env.local');
    expect(savedFiles()).not.toContain('big.bin');
    expect(r.out).toContain('not saved (credential scan)  lane  leak.txt');
    expect(r.out).toContain('not saved (over 20 MB)  lane  big.bin');
    expect(r.out).not.toContain(key);
  });

  it('does not take a sparse checkout for deletions', () => {
    git(tree, 'sparse-checkout', 'set', '--no-cone', '/*', '!/config.txt');
    expect(existsSync(join(tree, 'config.txt'))).toBe(false);
    writeFileSync(join(tree, 'a.txt'), 'two\n');
    save();
    expect(saved('config.txt')).toBe('safe');
  });

  it('expires a save after 14 days, starts nothing new past its budget, runs one at a time', () => {
    dirty();
    expect(save({ BUDGET: '0' }).out).toContain('looked at 0 worktree(s)');
    save();
    expect(save({ ACTIVE_MINUTES: '0', KEEP_DAYS: '-1' }).out).toContain('expired after');
    expect(git(clone, 'for-each-ref', 'refs/agent-saves')).toBe('');
    const lock = join(clone, '.git/agent-saves/.running');
    writeFileSync(lock, String(process.pid));
    expect(save().out).toContain('is still running');
    writeFileSync(lock, '999999999');
    expect(save().out).toContain('cleared a lock');
    expect(save().out).toContain('saved  refs/agent-saves/lane');
  });

  it('visits only recently used worktrees, and one on demand', () => {
    dirty();
    const old = new Date(Date.now() - 86_400_000);
    for (const f of ['index', 'HEAD']) utimesSync(join(clone, '.git/worktrees/lane', f), old, old);
    expect(save().out).toContain('looked at 0 worktree(s)');
    expect(save({}, '--tree', tree).out).toContain('saved  refs/agent-saves/lane');
    expect(save({}, '--list').out).toContain('refs/agent-saves/lane');
  });

  it('contacts no remote', () => {
    const code = readFileSync(SAVE, 'utf8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/\b(push|fetch|pull|ls-remote|curl|gh)\b/);
  });
});
