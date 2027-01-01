// MERGE QUEUE (2026-11-11): which migration files a queued merge-group commit
// changes over the group's FIXED base (the merge base recorded in the trusted
// proof), never against a moving main. The producer and the finishing reporter
// share this one reading, so the set proven at the start is the set re-read at
// the finish.
//   content: migration files the head holds that the base does not hold with
//            the same bytes and mode (added, modified, renamed to, copied),
//            whose bytes are verified;
//   removed: migration paths the base holds and the head does not (deleted, or
//            renamed away), bound to the set by path so a later change of them
//            is still a mismatch.
//
// DEEP QUEUES (2026-12-31). Until this date the set was read from a GitHub
// compare, whose file list stops at 300 files, and the reading refused a list
// of 300 or more ("diff truncated"). A group commit holds main plus every
// entry ahead of it in the queue, so in a deep queue the compare passes 300
// changed files and every entry behind that point failed its required check
// and was removed from the queue, whatever it changed. The refusal was right
// (a cut list can hide a migration); the source was wrong. The set is now read
// from the two commits' own migration trees, one listing each, which has no
// file cap: the way scripts/ci/merge-group.mjs reads them for the rehearsals.
//
// Every refusal is kept or tightened, never loosened:
//   - the head must still be strictly ahead of the fixed base;
//   - a tree GitHub cut short, or that does not say whether it was cut, is
//     refused: an unread list is never an empty one;
//   - an entry that is not a plain id, mode and name is refused;
//   - a changed migration's bytes, read by path at the head, must be the very
//     blob the head's tree names (assertTreeBlob).
import { createHash } from 'node:crypto';

export const MIGRATION = /^supabase\/migrations\/[^/]+\.sql$/;
export const MIGRATIONS_DIR = 'supabase/migrations';
const FULL_SHA = /^[a-f0-9]{40}$/;
const MODE = /^[0-7]{6}$/;

/**
 * One commit's migration files from GitHub's listing of its migrations
 * directory: Map path -> "mode type id". Anything but a complete, well formed
 * listing throws. A sub-directory is not a migration (the compare route never
 * matched a path below one); every other kind of entry is kept, so a link or a
 * submodule named like a migration is read as one and refused by the content
 * reader.
 */
export function migrationTreeEntries(answer) {
  if (!answer || typeof answer !== 'object' || answer.truncated !== false || !Array.isArray(answer.tree)) {
    throw Error('migration tree truncated or unreadable');
  }
  const entries = new Map();
  for (const t of answer.tree) {
    if (typeof t?.path !== 'string' || t.path === '' || t.path.includes('/') || typeof t.type !== 'string' || !MODE.test(t.mode ?? '') || !FULL_SHA.test(t.sha ?? '')) {
      throw Error('invalid migration tree entry');
    }
    const path = `${MIGRATIONS_DIR}/${t.path}`;
    if (entries.has(path)) throw Error('migration tree lists a path twice');
    if (t.type === 'tree' || !MIGRATION.test(path)) continue;
    entries.set(path, `${t.mode} ${t.type} ${t.sha}`);
  }
  return entries;
}

/** The migration set of head over base, from the two listings. Sorted paths; `blobs` names each changed file's blob at the head. */
export function treeMigrationFiles(baseAnswer, headAnswer) {
  const base = migrationTreeEntries(baseAnswer);
  const head = migrationTreeEntries(headAnswer);
  const content = [...head].filter(([path, id]) => base.get(path) !== id).map(([path]) => path).sort();
  const removed = [...base.keys()].filter((path) => !head.has(path)).sort();
  return { content, removed, blobs: Object.fromEntries(content.map((path) => [path, head.get(path).split(' ')[2]])) };
}

/**
 * The migration set a merge group adds over its fixed base, read from GitHub.
 * `gh(path)` answers a repository API path as parsed JSON and throws when it
 * cannot. The head must still be strictly ahead of the base.
 */
export async function readGroupMigrationFiles(gh, base, head) {
  if (!FULL_SHA.test(base ?? '') || !FULL_SHA.test(head ?? '') || base === head) throw Error('invalid merge group range');
  // per_page bounds the commit list; status and behind_by describe the whole range. The file list is not read.
  const cmp = await gh(`compare/${base}...${head}?per_page=1`);
  if (cmp?.status !== 'ahead' || cmp.behind_by !== 0) throw Error('merge group is not ahead of its base');
  const baseTree = await gh(`git/trees/${base}:${MIGRATIONS_DIR}`);
  const headTree = await gh(`git/trees/${head}:${MIGRATIONS_DIR}`);
  return treeMigrationFiles(baseTree, headTree);
}

/** The bytes read for `path` must be the blob the head's tree names for it. */
export function assertTreeBlob(changed, path, sql) {
  const bytes = Buffer.from(sql, 'utf8');
  const id = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if (typeof changed?.blobs?.[path] !== 'string' || changed.blobs[path] !== id) throw Error('migration content differs from the merge group tree');
}
