#!/usr/bin/env node
// SAFE WORKTREE PRUNE: `git worktree prune` that deletes only the registration of a folder that is really gone.
//
//   node scripts/ops/safe-worktree-prune.mjs [--repo <clone or worktree>] [--dry-run] [--max-gone <n>]
//   node scripts/ops/safe-worktree-prune.mjs --mark-keep <worktree> --until YYYY-MM-DD --reason "<why>"
//   node scripts/ops/safe-worktree-prune.mjs --is-kept <worktree>      exit 0 kept, 3 not kept, 1 cannot tell
//
// A bare `git worktree prune` deletes the registration of every worktree whose folder is absent FROM WHERE
// IT RUNS. Two things are absent in exactly that way without being deleted:
//   - a worktree on an unmounted drive (2026-11-22: hs-river, hs-onepair and hs-relguard on SSD1);
//   - every worktree, when the prune runs where the clone is mounted under another root, such as an agent
//     sandbox (2026-12-17: about 340 of 370 registrations of the shared clone, every unlocked one, with
//     all their working folders intact; ten grade trees of one lane among them, and one grade was refused).
// git never prunes a locked worktree. So this decides for itself which registrations are really gone
// (drive-loss-lib.mjs worktreePruneDecision), takes a git worktree lock on every other absent one, lists
// again to be sure nothing else became absent meanwhile, prunes, and unlocks exactly the ones it locked.
// It prunes NOTHING when a protecting lock is refused, when the second listing shows a newly absent
// folder, or when more than --max-gone (default 25) registrations look gone at once.
//
// KEEP MARKER. `--mark-keep` writes <git common dir>/worktrees/<id>/agent-keep for a tree that must outlive
// idleness (a pinned build waiting for its grade date). Until its day passes: this helper never prunes
// the registration, scripts/agent-tree-janitor.sh never frees its build folders (node_modules) and
// scripts/prune-stale-worktrees.sh never removes it. `--is-kept` is what those two scripts ask.
//
// Exit 0: pruned (or dry run). Exit 1: git could not be run, or the prune was refused.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import {
  KEEP_MARKER_NAME,
  formatKeepMarker,
  keepMarkerState,
  parseWorktreePorcelain,
  worktreePruneDecision,
} from './drive-loss-lib.mjs';
import { fsDriveProbe } from './fs-drive-probe.mjs';

export const PROTECT_REASON = 'drive not mounted (held by safe-worktree-prune for one prune)';
export const EXIT_NOT_KEPT = 3;

function parseArgs(argv) {
  const a = { repo: process.cwd(), dryRun: false, maxGone: undefined, mode: 'prune' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--repo') a.repo = argv[(i += 1)];
    else if (argv[i] === '--dry-run') a.dryRun = true;
    else if (argv[i] === '--max-gone') {
      a.maxGone = Number(argv[(i += 1)]);
      if (!Number.isInteger(a.maxGone) || a.maxGone < 0)
        throw new Error('--max-gone takes a whole number');
    } else if (argv[i] === '--mark-keep') {
      a.mode = 'mark-keep';
      a.tree = argv[(i += 1)];
    } else if (argv[i] === '--is-kept') {
      a.mode = 'is-kept';
      a.tree = argv[(i += 1)];
    } else if (argv[i] === '--until') a.until = argv[(i += 1)];
    else if (argv[i] === '--reason') a.reason = argv[(i += 1)];
    else throw new Error(`unknown argument "${argv[i]}"`);
  }
  if (a.mode !== 'prune' && !a.tree) throw new Error(`--${a.mode} takes a worktree folder`);
  return a;
}

/** The git folder of the worktree at `tree` (its <common dir>/worktrees/<id>), or null when git cannot say. */
function ownGitDir(tree, deps) {
  const r = deps.git(tree, ['rev-parse', '--absolute-git-dir']);
  const dir = r.status === 0 ? String(r.stdout).trim() : '';
  return dir || null;
}

export function runSafePrune(argv, deps) {
  const args = parseArgs(argv);
  const say = (s) => deps.stdout(`[safe-worktree-prune] ${s}`);
  const now = deps.now ? deps.now() : new Date();

  if (args.mode === 'mark-keep') {
    const dir = ownGitDir(args.tree, deps);
    if (!dir || !/\/worktrees\/[^/]+$/.test(dir)) {
      deps.stderr(
        `[safe-worktree-prune] ${args.tree} is not a registered linked worktree; no marker written`
      );
      return 1;
    }
    deps.writeFile(
      join(dir, KEEP_MARKER_NAME),
      formatKeepMarker({ until: args.until, reason: args.reason, nowIso: now.toISOString() })
    );
    say(`KEEP MARKER until ${args.until}  ${args.tree}`);
    return 0;
  }
  if (args.mode === 'is-kept') {
    const dir = ownGitDir(args.tree, deps);
    if (!dir) {
      deps.stderr(`[safe-worktree-prune] cannot tell: git does not answer in ${args.tree}`);
      return 1;
    }
    const state = keepMarkerState(deps.readMarker(join(dir, KEEP_MARKER_NAME)), now.getTime());
    if (!state.fresh) return EXIT_NOT_KEPT;
    say(`KEPT until ${state.until ?? '(default)'}: ${state.reason}  ${args.tree}`);
    return 0;
  }

  const repo = args.repo;
  const list = () => deps.git(repo, ['worktree', 'list', '--porcelain']);
  const decide = (text) =>
    worktreePruneDecision(parseWorktreePorcelain(text), deps.probe, {
      keepMarker: deps.keepMarkerFor ? deps.keepMarkerFor(repo) : undefined,
      nowMs: now.getTime(),
      maxGone: args.maxGone,
      ownLockReason: PROTECT_REASON,
    });
  const listed = list();
  if (listed.status !== 0) {
    deps.stderr(`[safe-worktree-prune] git worktree list failed in ${repo}: ${listed.stderr}`);
    return 1;
  }
  const decision = decide(listed.stdout);
  for (const p of decision.missingDrive) say(`KEPT (drive not mounted)  ${p}`);
  for (const p of decision.unknownView)
    say(`KEPT (this view cannot tell a deleted folder from an unreachable one)  ${p}`);
  for (const p of decision.kept) say(`KEPT (keep marker)  ${p}`);
  const keptCount =
    decision.missingDrive.length + decision.unknownView.length + decision.kept.length;
  if (decision.massRefused) {
    deps.stderr(
      `[safe-worktree-prune] REFUSED: ${decision.gone.length} registrations look gone at once (limit ${decision.maxGone}). ` +
        'That is what a prune run from the wrong place sees, not housekeeping. Nothing was pruned. ' +
        'If the folders really were deleted, run again with --max-gone <n>.'
    );
    return 1;
  }
  if (args.dryRun) {
    say(
      `dry run: would prune ${decision.gone.length} registration(s), keep ${decision.missingDrive.length} on unmounted drives` +
        ` and ${decision.unknownView.length + decision.kept.length} other absent one(s)`
    );
    return 0;
  }
  const own = new Set(decision.staleOwnLocks);
  const held = [...decision.staleOwnLocks];
  let rc = 0;
  try {
    for (const p of decision.protect) {
      if (own.has(p)) continue; // an earlier pass of this helper still holds it
      const locked = deps.git(repo, ['worktree', 'lock', '--reason', PROTECT_REASON, p]);
      if (locked.status !== 0) {
        deps.stderr(
          `[safe-worktree-prune] REFUSED: could not protect ${p} (${String(locked.stderr).trim()}). Nothing was pruned.`
        );
        return 1;
      }
      held.push(p);
    }
    // The decision was made a moment ago. A drive that dropped since then makes more folders absent, and
    // git would prune them: look again, and prune only if nothing new became prunable.
    const again = list();
    const allowed = new Set(decision.gone);
    const surprise =
      again.status !== 0
        ? ['(git worktree list failed)']
        : parseWorktreePorcelain(again.stdout)
            .slice(1)
            .filter((wt) => !wt.locked && !allowed.has(wt.path) && !deps.probe.exists(wt.path))
            .map((wt) => wt.path);
    if (surprise.length > 0) {
      deps.stderr(
        `[safe-worktree-prune] REFUSED: ${surprise.length} more folder(s) became absent during the pass (${surprise[0]}). Nothing was pruned.`
      );
      return 1;
    }
    const pruned = deps.git(repo, ['worktree', 'prune']);
    if (pruned.status !== 0) {
      deps.stderr(`[safe-worktree-prune] git worktree prune failed: ${pruned.stderr}`);
      rc = 1;
    } else {
      say(
        `pruned ${decision.gone.length} registration(s) whose folder is gone; kept ${decision.missingDrive.length} on unmounted drives` +
          (keptCount > decision.missingDrive.length
            ? ` and ${keptCount - decision.missingDrive.length} other absent one(s)`
            : '')
      );
    }
  } finally {
    for (const p of held) {
      const unlocked = deps.git(repo, ['worktree', 'unlock', p]);
      if (unlocked.status !== 0) {
        deps.stderr(
          `[safe-worktree-prune] could not unlock ${p}; run: git -C ${repo} worktree unlock "${p}"`
        );
        rc = 1;
      }
    }
  }
  return rc;
}

function readMarker(file) {
  try {
    return { text: readFileSync(file, 'utf8'), mtimeMs: statSync(file).mtimeMs };
  } catch {
    return null;
  }
}

/** path -> marker for every registration of the clone `repo` belongs to (reads worktrees/<id>/gitdir). */
function keepMarkerFor(repo) {
  const r = spawnSync(
    'git',
    ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    {
      encoding: 'utf8',
    }
  );
  const byPath = new Map();
  if (r.status === 0) {
    const admin = join(r.stdout.trim(), 'worktrees');
    let ids = [];
    try {
      ids = readdirSync(admin);
    } catch {
      ids = [];
    }
    for (const id of ids) {
      try {
        const gitFile = readFileSync(join(admin, id, 'gitdir'), 'utf8').trim();
        byPath.set(resolve(gitFile.replace(/\/\.git$/, '')), join(admin, id, KEEP_MARKER_NAME));
      } catch {
        // a registration with no gitdir file has no path to match; git reports it itself
      }
    }
  }
  return (path) => {
    const file = byPath.get(resolve(path));
    return file ? readMarker(file) : null;
  };
}

// Compared by real path: run through a symlinked folder (/tmp on macOS) the two spellings differ, and a
// helper that then decides it is "not the main module" exits 0 having done nothing.
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url;
  } catch {
    return false;
  }
}
const isMain = isMainModule();
if (isMain) {
  try {
    process.exitCode = runSafePrune(process.argv.slice(2), {
      git: (repo, args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }),
      probe: fsDriveProbe(),
      keepMarkerFor,
      readMarker,
      writeFile: (file, text) => writeFileSync(file, text),
      stdout: (s) => console.log(s),
      stderr: (s) => console.error(s),
    });
  } catch (err) {
    console.error(`[safe-worktree-prune] ${err.message}`);
    process.exitCode = 1;
  }
}
