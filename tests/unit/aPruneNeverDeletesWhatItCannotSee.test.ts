/**
 * LAW: a prune deletes only the registration of a folder that is really gone.
 *
 * 2026-12-17, between 9:43 PM and 12:16 AM America/Chicago: about 340 of the shared clone's 370 worktree
 * registrations were deleted, every one that was not locked, on the boot disk and on both drives, with
 * every working folder left in place (228 trees were found the next morning with a `.git` file pointing at
 * nothing). No drive had dropped. That is the mark of a `git worktree prune` run where the clone is mounted
 * under another root, such as an agent sandbox: there every recorded path is absent. One lane lost ten
 * grade trees and one grade was refused. Earlier the same week the janitor freed node_modules in two idle
 * trees that were pinned for grades.
 *
 * What these tests pin, each failing on the helper as it was before:
 *   - a view that cannot see where a folder would be keeps the registration (no prune from a sandbox);
 *   - more absent registrations at once than a housekeeping pass ever sees refuses the whole prune;
 *   - a fresh keep marker keeps a registration even when its folder is absent, and keeps the tree's
 *     node_modules from the janitor;
 *   - a locked tree is never pruned, never swept;
 *   - a folder that becomes absent during the pass stops the prune.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KEEP_MARKER_NAME,
  MAX_GONE_DEFAULT,
  formatKeepMarker,
  keepMarkerState,
  parseWorktreePorcelain,
  viewCanJudgeAbsence,
  worktreePruneDecision,
} from '../../scripts/ops/drive-loss-lib.mjs';
import {
  EXIT_NOT_KEPT,
  PROTECT_REASON,
  runSafePrune,
} from '../../scripts/ops/safe-worktree-prune.mjs';

const ROOT = resolve(__dirname, '../..');
const HELPER = join(ROOT, 'scripts/ops/safe-worktree-prune.mjs');
const NOW = Date.parse('2026-12-18T15:00:00Z');

type Probe = { exists: (p: string) => boolean; dev: (p: string) => number; bootDev: number };
const probeOf = (paths: string[]): Probe => {
  const set = new Set(paths);
  return { exists: (p) => set.has(p), dev: () => 1, bootDev: 1 };
};
const porcelain = (trees: Array<{ path: string; locked?: string }>) =>
  [{ path: '/bootdisk/dan/Documents/club-arena' }, ...trees]
    .flatMap((t) => [
      `worktree ${t.path}`,
      'HEAD aaa',
      'detached',
      ...('locked' in t && t.locked !== undefined ? [`locked ${t.locked}`] : []),
      '',
    ])
    .join('\n');

/** A stand-in for the boot disk's home (a literal home path is not allowed in a test: tests-are-portable).
 * The Mac as the Mac sees it, and the same clone as a sandbox sees it (nothing of the Mac's paths exists). */
const MAC = [
  '/',
  '/bootdisk',
  '/bootdisk/dan',
  '/bootdisk/dan/agent-work',
  '/bootdisk/dan/Documents',
  '/bootdisk/dan/Documents/club-arena',
];
const SANDBOX = ['/', '/sessions', '/sessions/rcw-1', '/sessions/rcw-1/mnt'];

describe('a view that cannot see where a folder would be never calls it deleted', () => {
  it('judges absence only when a folder at least two levels below the root answers', () => {
    expect(viewCanJudgeAbsence('/bootdisk/dan/agent-work/tree-a', probeOf(MAC))).toBe(true);
    expect(viewCanJudgeAbsence('/bootdisk/dan/agent-work/tree-a', probeOf(SANDBOX))).toBe(false);
    expect(
      viewCanJudgeAbsence('/bootdisk/dan/agent-work/tree-a', probeOf(['/', '/bootdisk']))
    ).toBe(false);
  });

  it('from the sandbox every registration is kept and protected; from the Mac the deleted one is gone', () => {
    const list = parseWorktreePorcelain(
      porcelain([
        { path: '/bootdisk/dan/agent-work/tree-a' },
        { path: '/bootdisk/dan/Documents/club-arena/.agent-trees/tree-b' },
        { path: '/Volumes/SmarterWork/agent-work/extreme-capacity/lane/grade/wt' },
      ])
    );
    const there = worktreePruneDecision(list, probeOf(SANDBOX), { nowMs: NOW });
    expect(there.gone).toEqual([]);
    expect(there.protect).toHaveLength(3);
    expect(there.unknownView).toEqual([
      '/bootdisk/dan/agent-work/tree-a',
      '/bootdisk/dan/Documents/club-arena/.agent-trees/tree-b',
    ]);
    // /Volumes is answered by the sandbox's own root disk: the older missing-drive rule.
    expect(there.missingDrive).toEqual([
      '/Volumes/SmarterWork/agent-work/extreme-capacity/lane/grade/wt',
    ]);
    // On the Mac tree-b is there, tree-a was deleted, and the drive's tree is there too.
    const mac = probeOf([
      ...MAC,
      '/bootdisk/dan/Documents/club-arena/.agent-trees/tree-b',
      '/Volumes/SmarterWork/agent-work/extreme-capacity/lane/grade/wt',
    ]);
    const here = worktreePruneDecision(
      list,
      { ...mac, dev: (p) => (p.startsWith('/Volumes/') ? 7 : 1) },
      { nowMs: NOW }
    );
    expect(here.gone).toEqual(['/bootdisk/dan/agent-work/tree-a']);
    expect(here.protect).toEqual([]);
  });

  it('run from the sandbox the helper locks every registration before git may prune (the 2026-12-17 purge)', () => {
    const trees = Array.from({ length: 40 }, (_, i) => ({
      path: `/bootdisk/dan/agent-work/tree-${i}`,
    }));
    const locks = new Set<string>();
    const calls: string[][] = [];
    const code = runSafePrune(['--repo', '/sessions/rcw-1/mnt/Documents/club-arena'], {
      git: (_repo: string, args: string[]) => {
        calls.push(args);
        if (args[1] === 'list') {
          return {
            status: 0,
            stdout: porcelain(
              trees.map((t) => (locks.has(t.path) ? { ...t, locked: PROTECT_REASON } : t))
            ),
            stderr: '',
          };
        }
        if (args[1] === 'lock') locks.add(args[args.length - 1]);
        if (args[1] === 'unlock') locks.delete(args[args.length - 1]);
        return { status: 0, stdout: '', stderr: '' };
      },
      probe: probeOf(SANDBOX),
      now: () => new Date(NOW),
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    const pruneAt = calls.findIndex((c) => c[1] === 'prune');
    // All 40 were locked before the prune, so git had nothing it could delete, and all 40 unlocked after.
    expect(calls.slice(0, pruneAt).filter((c) => c[1] === 'lock')).toHaveLength(40);
    expect(calls.slice(pruneAt).filter((c) => c[1] === 'unlock')).toHaveLength(40);
    expect(locks.size).toBe(0);
  });
});

describe('more absent registrations than housekeeping ever sees refuses the whole prune', () => {
  const many = Array.from({ length: MAX_GONE_DEFAULT + 1 }, (_, i) => ({
    path: `/bootdisk/dan/agent-work/gone-${i}`,
  }));
  function run(argv: string[]) {
    const calls: string[][] = [];
    const out: string[] = [];
    const code = runSafePrune(['--repo', '/bootdisk/dan/Documents/club-arena', ...argv], {
      git: (_repo: string, args: string[]) => {
        calls.push(args);
        return { status: 0, stdout: args[1] === 'list' ? porcelain(many) : '', stderr: '' };
      },
      probe: probeOf(MAC),
      now: () => new Date(NOW),
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => out.push(s),
    });
    return { code, calls, out: out.join('\n') };
  }

  it('refuses, runs no prune and says why', () => {
    const { code, calls, out } = run([]);
    expect(code).toBe(1);
    expect(calls.some((c) => c[1] === 'prune')).toBe(false);
    expect(out).toContain(`REFUSED: ${MAX_GONE_DEFAULT + 1} registrations look gone at once`);
  });

  it('a dry run refuses the same way, and --max-gone raises the limit for a real mass cleanup', () => {
    expect(run(['--dry-run']).code).toBe(1);
    const raised = run(['--max-gone', String(MAX_GONE_DEFAULT + 1)]);
    expect(raised.code).toBe(0);
    expect(raised.calls.some((c) => c[1] === 'prune')).toBe(true);
  });
});

describe('a folder that becomes absent during the pass stops the prune', () => {
  it('prunes nothing when the second listing shows an absent folder the decision did not allow', () => {
    const paths = new Set([...MAC, '/bootdisk/dan/agent-work/alive']);
    const calls: string[][] = [];
    let lists = 0;
    const code = runSafePrune(['--repo', '/bootdisk/dan/Documents/club-arena'], {
      git: (_repo: string, args: string[]) => {
        calls.push(args);
        if (args[1] === 'list') {
          lists += 1;
          // Between the two listings the folder vanishes (a drive dropping, seen from the boot disk).
          if (lists === 2) paths.delete('/bootdisk/dan/agent-work/alive');
          return {
            status: 0,
            stdout: porcelain([{ path: '/bootdisk/dan/agent-work/alive' }]),
            stderr: '',
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      probe: { exists: (p: string) => paths.has(p), dev: () => 1, bootDev: 1 },
      now: () => new Date(NOW),
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(1);
    expect(calls.some((c) => c[1] === 'prune')).toBe(false);
  });
});

describe('a keep marker', () => {
  it('is fresh through its day, stale after it, and a damaged one errs towards keeping', () => {
    const text = formatKeepMarker({
      until: '2026-12-24',
      reason: 'pinned build for the Dec 24 grade',
      nowIso: new Date(NOW).toISOString(),
    });
    expect(keepMarkerState({ text, mtimeMs: NOW }, NOW)).toEqual({
      fresh: true,
      until: '2026-12-24',
      reason: 'pinned build for the Dec 24 grade',
    });
    expect(keepMarkerState({ text, mtimeMs: NOW }, Date.parse('2026-12-24T23:00:00Z')).fresh).toBe(
      true
    );
    expect(keepMarkerState({ text, mtimeMs: NOW }, Date.parse('2026-12-25T00:00:01Z')).fresh).toBe(
      false
    );
    expect(keepMarkerState({ text: 'garbage', mtimeMs: NOW }, NOW + 86_400_000).fresh).toBe(true);
    expect(keepMarkerState({ text: 'garbage', mtimeMs: NOW }, NOW + 31 * 86_400_000).fresh).toBe(
      false
    );
    expect(keepMarkerState(null, NOW).fresh).toBe(false);
    expect(() => formatKeepMarker({ until: 'soon', reason: 'x', nowIso: '' })).toThrow();
    expect(() => formatKeepMarker({ until: '2026-12-24', reason: '', nowIso: '' })).toThrow();
  });

  /** A real clone with real worktrees: what git itself does is the thing under test. */
  function realClone() {
    // git records real paths (/private/tmp on macOS), so the test speaks them too.
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'keep-marker-')));
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    };
    const repo = join(work, 'clone');
    const git = (...args: string[]) => spawnSync('git', args, { env, encoding: 'utf8' });
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'a');
    const add = (name: string) => {
      const dir = join(work, name);
      expect(git('-C', repo, 'worktree', 'add', '-q', '--detach', dir).status).toBe(0);
      return dir;
    };
    const registered = () => git('-C', repo, 'worktree', 'list', '--porcelain').stdout;
    const helper = (...args: string[]) =>
      spawnSync('node', [HELPER, ...args], { env, encoding: 'utf8' });
    return { work, env, repo, git, add, registered, helper };
  }

  it('keeps the registration of an absent tree, while an unmarked absent tree is pruned; a locked one stays', () => {
    const c = realClone();
    try {
      const marked = c.add('marked');
      const plain = c.add('plain');
      const locked = c.add('locked');
      expect(
        c.git('-C', c.repo, 'worktree', 'lock', '--reason', 'pinned build, keep', locked).status
      ).toBe(0);
      const m = c.helper('--mark-keep', marked, '--until', '2099-01-01', '--reason', 'grade tree');
      expect(m.status, m.stderr).toBe(0);
      expect(c.helper('--is-kept', marked).status).toBe(0);
      expect(c.helper('--is-kept', plain).status).toBe(EXIT_NOT_KEPT);
      for (const dir of [marked, plain, locked]) rmSync(dir, { recursive: true, force: true });
      const r = c.helper('--repo', c.repo);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(`KEPT (keep marker)  ${marked}`);
      const after = c.registered();
      expect(after).toContain(`worktree ${marked}\n`);
      expect(after).toContain(`worktree ${locked}\n`);
      expect(after).not.toContain(`worktree ${plain}\n`);
      // The helper's own lock is gone again; the owner's lock is untouched.
      const entries = parseWorktreePorcelain(after);
      expect(entries.find((e) => e.path === marked)?.locked).toBe(false);
      expect(entries.find((e) => e.path === locked)?.lockReason).toBe('pinned build, keep');
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  }, 60_000);

  it('a stale marker no longer keeps the registration, and --mark-keep refuses a folder that is no worktree', () => {
    const c = realClone();
    try {
      const old = c.add('old');
      const gitDir = c.git('-C', old, 'rev-parse', '--absolute-git-dir').stdout.trim();
      writeFileSync(join(gitDir, KEEP_MARKER_NAME), 'until=2020-01-01\nreason=long past\n');
      expect(c.helper('--is-kept', old).status).toBe(EXIT_NOT_KEPT);
      rmSync(old, { recursive: true, force: true });
      expect(c.helper('--repo', c.repo).status).toBe(0);
      expect(c.registered()).not.toContain(`worktree ${old}\n`);
      const notATree = join(c.work, 'plain-folder');
      mkdirSync(notATree);
      expect(
        c.helper('--mark-keep', notATree, '--until', '2099-01-01', '--reason', 'x').status
      ).toBe(1);
      expect(c.helper('--mark-keep', c.repo, '--until', '2099-01-01', '--reason', 'x').status).toBe(
        1
      );
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  }, 60_000);

  it('the janitor frees node_modules in an idle tree, never in a marked one and never in a locked one', () => {
    const c = realClone();
    try {
      const marked = c.add('marked');
      const plain = c.add('plain');
      const locked = c.add('locked');
      c.git('-C', c.repo, 'worktree', 'lock', '--reason', 'pinned build, keep', locked);
      for (const dir of [marked, plain, locked]) {
        mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
        writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), '1\n');
      }
      expect(
        c.helper('--mark-keep', marked, '--until', '2099-01-01', '--reason', 'grade tree').status
      ).toBe(0);
      // A cutoff in the future makes every tree idle; report mode lists what an --apply run would free.
      const r = spawnSync('bash', [join(ROOT, 'scripts/agent-tree-janitor.sh')], {
        env: { ...c.env, CA_CLONE: c.repo, IDLE_DAYS: '-1' },
        encoding: 'utf8',
      });
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(`would free`);
      expect(r.stdout).toContain(`${plain}/node_modules`);
      expect(r.stdout).not.toContain(`${marked}/node_modules`);
      expect(r.stdout).not.toContain(`${locked}/node_modules`);
      expect(r.stdout).toContain(`KEPT (keep marker)  ${marked}`);
      expect(existsSync(join(marked, 'node_modules', 'pkg', 'index.js'))).toBe(true);
      // The stale-tree pruner asks the same question before it lists a tree for removal.
      expect(readFileSync(join(ROOT, 'scripts/prune-stale-worktrees.sh'), 'utf8')).toMatch(
        /node "\$SAFE_PRUNE" --is-kept "\$WT"[^\n]*\n\s+if \[ "\$MARK" != 3 \]; then\n\s+echo "KEEP {2}\(marker\)/
      );
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  }, 120_000);

  it('the janitor names a tree git has lost track of, and leaves it alone', () => {
    // 2027-01-01: the sweep starts from `git worktree list`, so a tree whose registration was
    // gone was never seen again. Dozens sat on the boot disk while every run found nothing to do.
    const c = realClone();
    try {
      const lost = c.add('lost');
      const known = c.add('known');
      const gitDir = c.git('-C', lost, 'rev-parse', '--absolute-git-dir').stdout.trim();
      rmSync(gitDir, { recursive: true, force: true });
      const r = spawnSync('bash', [join(ROOT, 'scripts/agent-tree-janitor.sh')], {
        env: { ...c.env, CA_CLONE: c.repo, LOST_ROOT: c.work },
        encoding: 'utf8',
      });
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(`LOST  ${lost}\n`);
      expect(r.stdout).not.toContain(`LOST  ${known}\n`);
      expect(existsSync(join(lost, '.git'))).toBe(true);
    } finally {
      rmSync(c.work, { recursive: true, force: true });
    }
  }, 120_000);
});
