// THE REPO-WIDE LAWS ON THE MERGE WITH THE CURRENT BASE (fitfix24, 2026-12-21; docs/horse-root-causes.d/
// measured-tables-go-stale.md, "A law landed between a PR's last check run and its merge").
//
// WHY. On 2026-12-21 #13899 put a new law on main (every priced measured table has a repository fit) at noon; #13875,
// whose checks had all run on a base without that law, merged at 1:13 PM with a new priced table and no fit, and main went
// red (client-tests shard 1) for every PR. The worker's preflight had said "green" because it ran the laws on its own
// HEAD, against an origin/main fetched hours earlier. A repo-wide law reads every option's files, so it is not selected
// by "the files this change touched" and it can turn red on a merge without either side failing alone.
//
// WHAT. The preflight (scripts/ops/horse-option-preflight.mjs) (1) brings the base up to date (git fetch of the base's
// branch: the only ref it moves is the remote-tracking one) and says FAIL when it cannot tell the base is the remote's
// current tip, and (2) runs MERGED_TREE_LAWS on the merge of HEAD with that base: on the working tree when HEAD already
// contains the base, else on the merge tree written out by `git archive` into a scratch folder (no ref, no index, no
// worktree; deleted after the run).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The repo-wide laws that read every option's records and generated files: run on the merge, whatever changed. */
export const MERGED_TREE_LAWS = Object.freeze({
  root: Object.freeze([
    // every priced measured table has a repository fit, a dated window and a reproduction record
    'tests/a-live-table-is-reproducible-from-the-repo.law.test.ts',
    // the measured-table declarations (docs/horse-measured-tables.json + declared/*.json measuredTables)
    'tests/a-measured-table-declares-its-fit-window.law.test.ts',
    'tests/a-table-older-than-its-play-needs-an-acknowledgement.law.test.ts',
    // the source-fix record (docs/horse-source-fixes.json)
    'tests/a-grade-before-a-source-fix-is-not-evidence.law.test.ts',
    // the pre-emption order record (docs/horse-option-preemption.json) as the switches read it
    'tests/a-switch-names-the-options-it-wakes.law.test.ts',
  ]),
  server: Object.freeze([
    // the pre-emption order record against the engine's receipt calls
    'src/engine/aHorseOptionsOnOneDecisionDeclareTheirOrder.law.test.ts',
  ]),
});

const gitIn = (root, args) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
};

/** 'origin/main' -> { remote: 'origin', branch: 'main' }; null for a ref that is not a remote-tracking branch. */
export function remoteOf(baseRef) {
  const m = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._/-]+)$/.exec(baseRef ?? '');
  return m ? { remote: m[1], branch: m[2] } : null;
}

/**
 * Is the base the remote's current tip? local: the base commit here; remote: the tip `git ls-remote` reports (null when
 * the remote could not be read). FAIL when they differ (the laws would run against a stale base), NOT_RUN when the remote
 * could not be read, PASS when equal.
 */
export function baseFreshness({ baseRef, local, remote }) {
  if (!remote)
    return { status: 'NOT RUN', detail: `could not read the remote tip of ${baseRef}: the merged laws ran on a base that may be stale` };
  if (local !== remote)
    return { status: 'FAIL', detail: `${baseRef} here is ${String(local).slice(0, 12)} but the remote tip is ${remote.slice(0, 12)}: a law that landed since is not checked` };
  return { status: 'PASS', detail: `${baseRef} is the remote tip ${remote.slice(0, 12)}` };
}

/** Fetch the base's branch (unless fetch is false) and read the remote tip. Returns { fetched, local, remote }. */
export function refreshBase(root, baseRef, { fetch = true } = {}) {
  const rb = remoteOf(baseRef);
  if (!rb) return { fetched: false, local: gitIn(root, ['rev-parse', '--verify', '-q', baseRef]).out || null, remote: null };
  const fetched = fetch ? gitIn(root, ['fetch', '--quiet', rb.remote, `+refs/heads/${rb.branch}:refs/remotes/${rb.remote}/${rb.branch}`]).ok : false;
  const local = gitIn(root, ['rev-parse', '--verify', '-q', `${baseRef}^{commit}`]).out || null;
  const ls = gitIn(root, ['ls-remote', rb.remote, `refs/heads/${rb.branch}`]);
  const remote = ls.ok ? ls.out.split(/\s+/)[0] || null : null;
  return { fetched, local, remote };
}

/** Write a tree object out into a fresh folder under scratch (git archive | tar: no ref, no index) and link the
 *  installed node_modules of root and server/ into it. Returns the folder. */
export function materializeTree(root, tree, scratch = tmpdir()) {
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, 'preflight-merge-'));
  const r = spawnSync('sh', ['-c', 'git -C "$1" archive --format=tar "$2" | tar -x -C "$3"', 'sh', root, tree, dir], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  });
  if (r.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`could not write the merge tree out: ${(r.stderr ?? '').slice(0, 300)}`);
  }
  for (const sub of ['', 'server']) {
    const from = join(root, sub, 'node_modules');
    const to = join(dir, sub, 'node_modules');
    if (existsSync(from) && existsSync(join(dir, sub)) && !existsSync(to)) symlinkSync(from, to);
  }
  return dir;
}

/** The laws of MERGED_TREE_LAWS that exist in a tree (a law not yet on an older base is skipped, never failed). */
export function lawsPresent(dir) {
  return {
    root: MERGED_TREE_LAWS.root.filter((f) => existsSync(join(dir, f))),
    server: MERGED_TREE_LAWS.server.filter((f) => existsSync(join(dir, 'server', f))),
  };
}

/**
 * Run the merged laws. run(bin, args, cwd, label) is the preflight's runner. where: the tree they run in (the working
 * tree when HEAD contains the base, else the written-out merge). binOf(pkg): the vitest binary of 'root' or 'server'.
 * Returns one preflight result.
 */
export function runMergedLaws({
  root,
  where,
  label,
  run,
  workers = '4',
  binOf = (pkg) => join(root, pkg === 'root' ? '' : 'server', 'node_modules/.bin/vitest'),
}) {
  const T = `repo-wide laws on the merge with the current base (${label})`;
  const laws = lawsPresent(where);
  const failing = [];
  const parts = [];
  for (const [pkg, files, cwd] of [
    ['root', laws.root, where],
    ['server', laws.server, join(where, 'server')],
  ]) {
    if (!files.length) continue;
    const bin = binOf(pkg);
    if (!existsSync(bin)) return { id: 'merged-laws', title: T, status: 'NOT RUN', detail: `${bin} is missing`, remedy: 'npm ci in root and server/', files: [] };
    const r = run(bin, ['run', ...files], cwd, `merged-laws-${pkg}`, { VITEST_MAX_THREADS: workers });
    const failed = [...new Set([...r.out.matchAll(/^\s*FAIL\s+(\S+\.test\.\S+)/gm)].map((m) => m[1]))];
    parts.push(`${pkg} ${files.length} file(s) exit ${r.status}`);
    if (r.status !== 0) failing.push(...(failed.length ? failed.map((f) => (pkg === 'root' ? f : `server/${f}`)) : [`${pkg} run (exit ${r.status})`]));
  }
  return failing.length
    ? { id: 'merged-laws', title: T, status: 'FAIL', detail: `${parts.join('; ')}; failing: ${failing.join(', ')}`, remedy: 'git merge the base and fix the failure at its source (a new law on main binds this change too); never weaken the law.', files: failing }
    : { id: 'merged-laws', title: T, status: 'PASS', detail: parts.join('; ') || 'no merged law present', remedy: '', files: [] };
}
