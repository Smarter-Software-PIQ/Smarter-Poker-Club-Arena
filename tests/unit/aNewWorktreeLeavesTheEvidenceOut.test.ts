/**
 * scripts/agent-workspace.sh makes a worktree without docs/evidence and
 * server/release-evidence (2026-12-30: 45% of 93,000 files, all read by every
 * `git status` on the Mac's external drives). What must never happen is
 * that the absent files are taken for deletions. This runs the real script, the
 * real guards and a real commit in a throwaway clone.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evidenceNotice } from '../../server/src/testing/evidenceNotCheckedOut';

const ROOT = join(__dirname, '../..');
let dir = '';
let clone = '';
let log = '';
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: dir,
    AGENT_WORKTREE_ROOT: join(dir, 'trees'),
  };
  for (const k of Object.keys(e)) if (k.startsWith('GIT_') || k === 'CI') delete e[k];
  delete e.GITHUB_ACTIONS;
  return { ...e, ...extra };
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const put = (path: string, text = 'x\n') => {
  mkdirSync(dirname(join(clone, path)), { recursive: true });
  writeFileSync(join(clone, path), text);
};
const claim = (agent: string, extra: Record<string, string> = {}) => {
  const r = spawnSync(
    'bash',
    ['scripts/agent-workspace.sh', agent, `fix/${agent}`, '--print-path'],
    {
      cwd: clone,
      env: env(extra),
      encoding: 'utf8',
    }
  );
  expect(r.status, r.stderr).toBe(0);
  log = r.stderr;
  return r.stdout.trim();
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lean-worktree-'));
  const origin = join(dir, 'origin.git');
  clone = join(dir, 'Documents/club-arena');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', clone);
  for (const f of [
    'agent-workspace',
    'guard-mass-deletion',
    'check-canonical-clone',
    'guard-shared-clone',
    'ensure-hooks',
    'check-node-modules',
    'check-unpushed-work',
    'check-checkout-freshness',
  ])
    cpSync(join(ROOT, `scripts/${f}.sh`), join(clone, `scripts/${f}.sh`));
  for (let i = 0; i < 150; i++) put(`docs/evidence/run/${i}.json`);
  for (let i = 0; i < 50; i++) put(`server/release-evidence/${i}.json`);
  put('src/a.ts');
  put('docs/readme.md');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'one');
  git(clone, 'remote', 'add', 'origin', origin);
  git(clone, 'push', '-q', 'origin', 'main');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a new worktree leaves the evidence out', () => {
  let tree = '';
  it('checks out everything else, and says how to get the two folders back', () => {
    tree = claim('lean');
    expect(existsSync(join(tree, 'docs/evidence'))).toBe(false);
    expect(existsSync(join(tree, 'server/release-evidence'))).toBe(false);
    expect(existsSync(join(tree, 'src/a.ts')) && existsSync(join(tree, 'docs/readme.md'))).toBe(
      true
    );
    expect(git(tree, 'status', '--porcelain')).toBe('');
    expect(log).toContain(
      'not checked out: docs/evidence   (git sparse-checkout add docs/evidence'
    );
    // The shared clone keeps its full tree.
    expect(existsSync(join(clone, 'docs/evidence/run/1.json'))).toBe(true);
    expect(git(clone, 'status', '--porcelain')).toBe('');
  });

  it('a commit of everything deletes none of them, and the guards agree', () => {
    writeFileSync(join(tree, 'src/a.ts'), 'changed\n');
    git(tree, 'add', '-A');
    expect(git(tree, 'diff', '--cached', '--name-status')).toBe('M\tsrc/a.ts');
    for (const guard of ['guard-mass-deletion', 'check-canonical-clone', 'guard-shared-clone']) {
      const r = spawnSync('bash', [`scripts/${guard}.sh`], {
        cwd: tree,
        env: env(),
        encoding: 'utf8',
      });
      expect(r.status, r.stderr).toBe(0);
    }
    git(tree, 'commit', '-q', '-m', 'two');
    expect(
      git(tree, 'ls-tree', '-r', '--name-only', 'HEAD', 'docs/evidence').split('\n')
    ).toHaveLength(150);
  });

  it('the mass deletion guard still refuses a real one', () => {
    git(tree, 'rm', '-rq', '--cached', '--sparse', 'docs/evidence');
    const r = spawnSync('bash', ['scripts/guard-mass-deletion.sh'], { cwd: tree, env: env() });
    expect(r.status).toBe(1);
    git(tree, 'reset', '-q');
  });

  it('new evidence can be committed, and one command brings a folder back', () => {
    mkdirSync(join(tree, 'docs/evidence/mine'), { recursive: true });
    writeFileSync(join(tree, 'docs/evidence/mine/new.json'), '{}\n');
    git(tree, 'add', '--sparse', 'docs/evidence/mine/new.json');
    expect(git(tree, 'diff', '--cached', '--name-status')).toBe('A\tdocs/evidence/mine/new.json');
    git(tree, 'commit', '-q', '-m', 'three');
    git(tree, 'sparse-checkout', 'add', 'docs/evidence');
    expect(existsSync(join(tree, 'docs/evidence/run/1.json'))).toBe(true);
    expect(existsSync(join(tree, 'server/release-evidence'))).toBe(false);
    git(tree, 'sparse-checkout', 'disable');
    expect(existsSync(join(tree, 'server/release-evidence/1.json'))).toBe(true);
    expect(git(tree, 'status', '--porcelain')).toBe('');
  });

  it('a claim counts work no remote has without reading any other worktree', () => {
    // 2026-12-30: a claim ran `git status` in all 575 worktrees of the Mac.
    const trace = join(dir, 'trace');
    claim('counts', { GIT_TRACE2_EVENT: trace });
    expect(log).toContain('1 worktree(s) here end in a commit no remote branch has');
    const status = readFileSync(trace, 'utf8')
      .split('\n')
      .filter((line) => line.includes('"argv"') && line.includes('"status"'));
    expect(status).toEqual([]);
  });

  it('AGENT_FULL_CHECKOUT=1 makes the full tree', () => {
    expect(
      existsSync(join(claim('full', { AGENT_FULL_CHECKOUT: '1' }), 'docs/evidence/run/1.json'))
    ).toBe(true);
  });

  it('a local test run says the evidence is not there; CI and containers say nothing', () => {
    const lean = claim('notice');
    expect(evidenceNotice(lean, {})).toContain(
      'sparse-checkout add docs/evidence server/release-evidence'
    );
    expect(evidenceNotice(lean, { CI: 'true' })).toBeNull();
    expect(evidenceNotice(clone, {})).toBeNull();
    expect(evidenceNotice(dir, {})).toBeNull();
  });
});
