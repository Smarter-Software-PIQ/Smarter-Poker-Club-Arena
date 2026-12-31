/**
 * WHERE PUSH-TO-LIVE RECORDS LIVE (2026-12-25).
 *
 * One orphan branch, `push-to-live-records`, holding `records/<YYYY-MM>.jsonl`
 * (the UTC month a change went live): one line per pull request. It is the same
 * shape as the chip-ledger fingerprints on `ledger-fingerprints`
 * (ledger-fingerprint.yml): first-party, append-only, no new service, and read
 * with git alone, so asking "how long does push-to-live take now" spends none
 * of the shared GitHub API allowance.
 *
 * The branch only ever moves forward: a push is never forced, and a rejected
 * push (another publication's record landed first) is read again and appended
 * to, three times at most.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const STORE_BRANCH = 'push-to-live-records';
export const STORE_DIRECTORY = 'records';
const MONTH_FILE = /^records\/(\d{4}-\d{2})\.jsonl$/;
const SHA = /^[0-9a-f]{40}$/;

export const monthFile = (liveAt) => `${STORE_DIRECTORY}/${String(liveAt).slice(0, 7)}.jsonl`;

const git = (cwd, args, options = {}) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });

/**
 * The store's commit, fetched into `cwd`'s object store: a SHA, or null when
 * the branch does not exist yet. Any other failure throws; a store that could
 * not be read is never read as an empty one (CLAUDE.md 10.86).
 */
export function fetchStore(cwd, { remote = 'origin', depth } = {}) {
  let listed;
  try {
    listed = git(cwd, [
      'ls-remote',
      '--exit-code',
      '--heads',
      remote,
      `refs/heads/${STORE_BRANCH}`,
    ]);
  } catch (error) {
    if (error.status === 2) return null;
    throw new Error('The push-to-live store could not be listed.');
  }
  const sha = listed.split(/\s+/)[0];
  if (!SHA.test(sha)) throw new Error('The push-to-live store named a malformed commit.');
  // In a complete clone --depth would make the whole clone, every worktree of it, shallow.
  const shallow = git(cwd, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  git(cwd, [
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-write-fetch-head',
    ...(depth && shallow ? [`--depth=${depth}`] : []),
    remote,
    `refs/heads/${STORE_BRANCH}`,
  ]);
  return sha;
}

/** The newest `months` month files of a store commit, oldest first: [{ path, text }]. */
export function readStore(cwd, sha, months) {
  if (sha === null) return [];
  const paths = git(cwd, ['ls-tree', '-r', '--name-only', sha, `${STORE_DIRECTORY}/`])
    .split('\n')
    .filter((p) => MONTH_FILE.test(p))
    .sort();
  return paths
    .slice(months ? -months : 0)
    .map((path) => ({ path, text: git(cwd, ['show', `${sha}:${path}`]) }));
}

/** One commit on top of `parent` (or a first commit) that replaces the given files; returns its SHA. */
export function commitStore(cwd, parent, files, message) {
  const scratch = mkdtempSync(join(tmpdir(), 'push-to-live-store-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    if (parent) git(cwd, ['read-tree', parent], { env });
    for (const { path, text } of files) {
      if (!MONTH_FILE.test(path))
        throw new Error(`The push-to-live store refuses the path ${path}.`);
      const file = join(scratch, 'blob');
      writeFileSync(file, text);
      const blob = git(cwd, ['hash-object', '-w', file]).trim();
      git(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { env });
    }
    const tree = git(cwd, ['write-tree'], { env }).trim();
    return git(
      cwd,
      [
        '-c',
        'user.name=github-actions[bot]',
        '-c',
        'user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit-tree',
        tree,
        ...(parent ? ['-p', parent] : []),
        '-m',
        message,
      ],
      { env }
    ).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Never forced, and only ever to the one store branch. False when the branch moved first. */
export function pushStore(cwd, commit, { remote = 'origin' } = {}) {
  if (!SHA.test(commit)) throw new Error('The push-to-live store commit is malformed.');
  try {
    git(cwd, ['push', '--quiet', remote, `${commit}:refs/heads/${STORE_BRANCH}`]);
    return true;
  } catch {
    return false;
  }
}

/** The lines scripts/agent-push.sh wrote on this machine, or '' when it wrote none. */
export function readPushTimes(cwd) {
  try {
    const shared = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return readFileSync(join(String(shared).trim(), 'agent-push-times.jsonl'), 'utf8');
  } catch {
    return '';
  }
}
