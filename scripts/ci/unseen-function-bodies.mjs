/**
 * A MIGRATION NEVER REPLACES A FUNCTION BODY IT HAS NOT SEEN (2026-12-23).
 *
 * #14046 and #14120 each redefined fn_ca_horse_option_trial_refused with the
 * whole list of names. Each was green on its own tree; the first merged at
 * 4:16 AM, and the second, written from the list of the day before, merged at
 * 7:10 AM without the first one's name. Main broke a law until 10:11 AM. A file
 * per migration means git never sees a conflict, a law is run again on the
 * merge only when one side changed the law, and the merge window asked about
 * versions and names, never about what the two files define.
 *
 * So the merge window asks it at merge time: a pull request whose migration
 * defines or rewrites a function is held while main holds a migration that
 * defines the same function and that the pull request's branch does not hold.
 * Merging main into the branch clears it, and shows the author the body to
 * carry over. An outage override does not: the installer would refuse the file
 * on @replaces-md5, or the older body would win in production.
 *
 * A file the branch RETIRED is one it has seen (2026-12-24). #14259 moved
 * 20261224105002, which production refuses, to supabase/retired-unapplied and
 * recorded the change that was installed instead. GitHub reports the move under
 * its new path only, so this read the file as unseen, and no merge of main could
 * ever clear it while every newer migration waited behind the file.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { definedFunctions } from './check-new-migration-version-collisions.mjs';

const DIR = 'supabase/migrations';
const RETIRED = 'supabase/retired-unapplied';
const MIGRATION = /^supabase\/migrations\/\d{14}_[^/]+\.sql$/;

export const gitBlobId = (text) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');

/** The functions the pull request's own migrations define or rewrite. */
export function functionsOf(files) {
  const out = new Set();
  for (const f of files ?? [])
    if (MIGRATION.test(f.path) && f.changeType !== 'DELETED' && typeof f.sql === 'string')
      for (const name of definedFunctions(f.sql)) out.add(name);
  return out;
}

/**
 * The hold for one pull request, or null.
 *   files  its own changed files, { path, changeType, sql }
 *   main   Map path -> blob id of main's migrations
 *   head   Map path -> blob id of the migrations its branch holds
 *   text   (path, blob) -> the SQL of one of main's migrations
 *   retired  () -> Set of file names its branch retired; read only to settle a hold
 */
export function unseenBodyHold({ files, main, head, text, retired = () => new Set() }) {
  const mine = functionsOf(files);
  if (!mine.size) return null;
  const own = new Set(files.map((f) => f.path));
  const unseen = [...main].filter(([path, id]) => !own.has(path) && head.get(path) !== id);
  // Newest first: the text names the body to carry over.
  for (const [path, id] of unseen.sort(([a], [b]) => (a < b ? 1 : -1))) {
    for (const name of definedFunctions(text(path, id))) {
      if (!mine.has(name)) continue;
      const file = path.slice(DIR.length + 1);
      if (!head.has(path) && retired().has(file)) break;
      const version = file.slice(0, 14);
      const says = `: ${version} on main redefined it after this branch. Merge main, carry its body, push`;
      const short = name.replace(/^public\./, '');
      return `${short.length + says.length > 140 ? `${short.slice(0, 137 - says.length)}...` : short}${says}`;
    }
  }
  return null;
}

/** Reads trees and texts through `gh`, each once: a tree by commit, a text by its content. */
export function bodyReader({ gh, repo, exists = existsSync, read = readFileSync }) {
  const texts = new Map();
  const heads = new Map();
  const retiredBy = new Map();
  const tree = (commit, dir = DIR) => {
    const answer = JSON.parse(gh(['api', `repos/${repo}/git/trees/${commit}:${dir}`]));
    if (answer.truncated || !Array.isArray(answer.tree))
      throw new Error(`the migrations of ${String(commit).slice(0, 12)} could not be listed`);
    return new Map(
      answer.tree.filter((t) => t.type === 'blob').map((t) => [`${dir}/${t.path}`, t.sha])
    );
  };
  return {
    main: () => tree('main'),
    head(commit) {
      if (!heads.has(commit)) heads.set(commit, tree(commit));
      return heads.get(commit);
    },
    retired(commit) {
      if (!retiredBy.has(commit)) {
        const paths = [...tree(commit, RETIRED).keys()];
        retiredBy.set(commit, new Set(paths.map((path) => path.slice(RETIRED.length + 1))));
      }
      return retiredBy.get(commit);
    },
    text(path, id) {
      if (texts.has(id)) return texts.get(id);
      // The job's own checkout of main holds nearly all of them; the id proves it is this text.
      let sql = exists(path) ? read(path, 'utf8') : null;
      if (sql === null || gitBlobId(sql) !== id)
        sql = gh([
          'api',
          '-H',
          'Accept: application/vnd.github.raw',
          `repos/${repo}/git/blobs/${id}`,
        ]);
      texts.set(id, sql);
      return sql;
    },
  };
}
