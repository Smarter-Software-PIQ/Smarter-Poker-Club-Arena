#!/usr/bin/env node
/**
 * Reserve a migration version that no other agent can already be holding.
 *
 * THE COLLISION THIS EXISTS TO PREVENT
 *
 * Migration files are named `<14-digit version>_<slug>.sql`, and
 * `tests/unit/migrationVersionUniqueness.test.ts` requires every version to be
 * unique. Agents pick the version by hand, reach for a round number, and two
 * of them land on the same one - `20260903020000` was taken twice on
 * 2026-09-03. Neither branch fails on its own, because each holds only one
 * file. The collision appears the moment the second branch takes main, and
 * then CI fails for work that was correct when it was written.
 *
 * It is not merely a CI annoyance. Supabase keys `schema_migrations` on the
 * version, so of two files sharing one version, the second is silently not
 * applied. A migration that never ran is worse than a red build.
 *
 * WHY A TIMESTAMP ALONE CANNOT FIX IT
 *
 * Using the real second instead of a round one narrows the window but does not
 * close it - twelve agents commit inside the same second often enough. The
 * only reliable answer is to ASK WHAT IS ALREADY TAKEN, including versions
 * that exist on branches nobody has merged yet, and step past them.
 *
 * Usage:  node scripts/new-migration.mjs "adds the thing"
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'supabase', 'migrations');

const sh = (args, ok = '', input = undefined) => {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    });
  } catch {
    return ok;
  }
};

/**
 * The first 55 characters of every migration name already spoken for. The
 * applier treats a schema_migrations row whose name equals a file's name, or
 * that name cut to 55 characters, as that file already installed (Supabase
 * stamped some older rows by name). So two files whose names agree in their
 * first 55 characters are one file to it: on 2026-12-17 the second
 * horse_option_register_holdem_tournament_opener_facing_rerais file was
 * answered ALREADY-APPLIED and never ran.
 */
const NAME_PREFIX = 55;
const takenNames = new Set();

/** Every version already spoken for: this tree, main, and every remote branch. */
function takenVersions() {
  const taken = new Set();
  const add = (name) => {
    const m = /(\d{14})_([a-z0-9_]+)\.sql/.exec(name) || /(\d{14})_/.exec(name);
    if (m) taken.add(m[1]);
    if (m && m[2]) takenNames.add(m[2].slice(0, NAME_PREFIX));
  };

  if (existsSync(DIR)) readdirSync(DIR).forEach(add);

  sh(['fetch', '-q', 'origin', 'main']);
  sh(['ls-tree', '-r', '--name-only', 'origin/main', 'supabase/migrations'])
    .split('\n')
    .forEach(add);

  // The branches are the point. A version taken on an unmerged branch is
  // exactly the one a hand-picked timestamp collides with.
  // Only a branch this clone has fetched can be read. Asking git about each of the
  // others took 17 minutes in a fresh clone on 2026-12-28 (1,509 branches, 3 fetched)
  // and answered nothing, so they are counted and said instead.
  const fetched = new Set(
    sh(['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']).split('\n')
  );
  let unread = 0;
  const branches = [];
  sh(['ls-remote', '--heads', 'origin'])
    .split('\n')
    .forEach((line) => {
      const ref = line.split('\t')[1];
      if (!ref) return;
      const local = ref.replace('refs/heads/', 'refs/remotes/origin/');
      if (!fetched.has(local)) {
        unread += 1;
        return;
      }
      branches.push(local);
    });
  // One git process answers for every branch (2026-12-31). A process for each of
  // 1,560 fetched branches, listing 8,400 files each, had not finished after six
  // minutes on a busy machine. Every file main holds is read above, so a branch
  // only has to name what it holds that main does not.
  const [onMain, ...trees] = sh(
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    '',
    ['origin/main', ...branches].map((ref) => `${ref}:supabase/migrations`).join('\n') + '\n'
  )
    .split('\n')
    .map((line) => (line.endsWith(' tree') ? line.split(' ')[0] : ''));
  const main = onMain || '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // git's empty tree
  const pairs = [...new Set(trees)].filter((tree) => tree && tree !== main);
  if (pairs.length) {
    sh(
      ['diff-tree', '--stdin', '-r', '--no-renames', '--diff-filter=A', '--name-only'],
      '',
      pairs.map((tree) => `${main} ${tree}`).join('\n') + '\n'
    )
      .split('\n')
      .forEach(add);
  }
  if (unread) {
    console.error(
      `${unread} remote branch(es) are not fetched here, so their versions were not read; ` +
        'the version below is this second, and CI refuses a clash on the merge.'
    );
  }

  return taken;
}

function stamp(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

const slug = (process.argv.slice(2).join(' ') || 'migration')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '_')
  .replace(/^_|_$/g, '')
  .slice(0, 60);

const taken = takenVersions();

// A NAME IS ONE FILE'S (2026-12-17). The slug is cut to 60 characters and
// the installer also reads the 55-character truncation, so two files whose
// names agree that far look like one migration in schema_migrations:
// 20261217162721 was skipped as ALREADY-APPLIED behind 20261214041555's row
// and held every engine release for a cycle. Refuse a name another file on
// this tree or main already has (scripts/ci/recorded-as-this-file.mjs is the
// installer side of the same rule).
{
  const names = new Set();
  const add = (name) => {
    const m = /(\d{14})_([a-z0-9_]+)\.sql$/.exec(name);
    if (m) names.add(m[2].slice(0, 55));
  };
  if (existsSync(DIR)) readdirSync(DIR).forEach(add);
  sh(['ls-tree', '-r', '--name-only', 'origin/main', 'supabase/migrations'])
    .split('\n')
    .forEach(add);
  if (names.has(slug.slice(0, 55))) {
    console.error(
      `the name "${slug}" matches an existing migration's name in its first 55 characters; ` +
        'pick a name that differs earlier (schema_migrations would read both files as one)'
    );
    process.exit(1);
  }
}

const now = new Date();
let version = stamp(now);
let bumped = 0;
while (taken.has(version)) {
  // step forward a second at a time
  now.setUTCSeconds(now.getUTCSeconds() + 1);
  version = stamp(now);
  if (++bumped > 86400) {
    console.error('could not find a free version in a day of seconds');
    process.exit(1);
  }
}

// A name that agrees with a taken one in its first 55 characters ends in this
// version's time of day instead, so it is unique where the applier compares.
const name = takenNames.has(slug.slice(0, NAME_PREFIX))
  ? `${slug.slice(0, NAME_PREFIX - 7)}_${version.slice(8)}`
  : slug;

if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
const file = join(DIR, `${version}_${name}.sql`);
writeFileSync(
  file,
  `-- ${version}_${name}.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).
--
-- Needs ACCESS EXCLUSIVE (or SHARE / SHARE ROW EXCLUSIVE) on a hot table such as
-- clubs, tables or hand_history? Then it waits for the daily 04:00 America/Chicago
-- break (CLAUDE.md section 2 rule 10). Declare it with the rule's header line
-- "install-window: daily-maintenance" (prefixed "-- @", on a line of its own),
-- and optionally name the hot relations this file locks on a second header
-- line "locks: public.clubs, public.tables" (same "-- @" prefix, comma
-- separated, schema-qualified) so the installer sends files sharing a relation
-- together. The locks line orders only; it never widens a timeout.
--
-- BEFORE YOU PUSH (seconds; every reason at once, the same check CI runs first):
--   node scripts/ci/check-new-migration-law-invariants.mjs --house-rules --files supabase/migrations/${version}_${name}.sql
-- The two it refuses most: a SECURITY DEFINER function with no probe after it
-- (copy scripts/ci/templates/function-probe.sql), and a function pinned by its
-- old md5 whose new md5 the file does not declare.

BEGIN;

-- your change here

COMMIT;
`
);

console.log(`reserved ${version}${bumped ? ` (stepped past ${bumped} taken version(s))` : ''}`);
console.log(file);
