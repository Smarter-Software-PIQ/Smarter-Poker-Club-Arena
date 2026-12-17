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
import { createHash } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'supabase', 'migrations');

const sh = (args, ok = '') => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return ok;
  }
};

/** Every version already spoken for: this tree, main, and every remote branch. */
const takenNames = new Set();
function takenVersions() {
  const taken = new Set();
  const add = (name) => {
    const m = /(\d{14})_([a-z0-9_]+)\.sql$/.exec(name);
    if (!m) return;
    taken.add(m[1]);
    takenNames.add(m[2].slice(0, 55));
  };

  if (existsSync(DIR)) readdirSync(DIR).forEach(add);

  sh(['fetch', '-q', 'origin', 'main']);
  sh(['ls-tree', '-r', '--name-only', 'origin/main', 'supabase/migrations'])
    .split('\n').forEach(add);

  // The branches are the point. A version taken on an unmerged branch is
  // exactly the one a hand-picked timestamp collides with.
  sh(['ls-remote', '--heads', 'origin']).split('\n').forEach((line) => {
    const ref = line.split('\t')[1];
    if (!ref) return;
    sh(['ls-tree', '-r', '--name-only', ref.replace('refs/heads/', 'origin/'), 'supabase/migrations'])
      .split('\n').forEach(add);
  });

  return taken;
}

function stamp(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
         `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

const fullSlug = (process.argv.slice(2).join(' ') || 'migration')
  .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
let slug = fullSlug.slice(0, 60);

const taken = takenVersions();
// A NAME IS NEVER REUSED (2026-12-17). The installers and gates also match the
// ledger by name, cut at 55 characters. Two Horse options whose names share
// their first 37 characters produced two files named
// horse_option_register_holdem_tournament_opener_facing_rerais; the first
// installed and the second (20261217162721) then read as ALREADY-APPLIED on
// every dispatch. When the cut name is taken, the tail becomes a hash of the
// WHOLE description, so the name is unique inside its first 55 characters.
if (takenNames.has(slug.slice(0, 55))) {
  for (let salt = 0; ; salt++) {
    const tag = createHash('sha256').update(`${fullSlug}#${salt}`).digest('hex').slice(0, 8);
    const candidate = `${fullSlug.slice(0, 46).replace(/_+$/, '')}_${tag}`;
    if (!takenNames.has(candidate.slice(0, 55))) { slug = candidate; break; }
  }
  console.error(`name taken by another migration; using ${slug}`);
}
const now = new Date();
let version = stamp(now);
let bumped = 0;
while (taken.has(version)) {           // step forward a second at a time
  now.setUTCSeconds(now.getUTCSeconds() + 1);
  version = stamp(now);
  if (++bumped > 86400) { console.error('could not find a free version in a day of seconds'); process.exit(1); }
}

if (!existsSync(DIR)) mkdirSync(DIR, { recursive: true });
const file = join(DIR, `${version}_${slug}.sql`);
writeFileSync(file, `-- ${version}_${slug}.sql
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

BEGIN;

-- your change here

COMMIT;
`);

console.log(`reserved ${version}${bumped ? ` (stepped past ${bumped} taken version(s))` : ''}`);
console.log(file);
