#!/usr/bin/env node
/**
 * ===========================================================================
 *  A LEDGER ROW ANOTHER FILE OWNS IS NOT THIS FILE'S RECORD
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-17, MergedMigrationNotInstalled for
 * 20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql)
 *
 * Every installer and gate asked supabase_migrations.schema_migrations "is
 * this file recorded?" as `version = $1 OR name = $2 OR name = left($2, 55)`.
 * The name arm exists for a real case: a direct apply stamps its own version,
 * so the same change is recorded under a version no file carries.
 *
 * scripts/new-migration.mjs cuts a slug at 60 characters and checked only the
 * VERSION for uniqueness. Two Horse options whose names share their first 37
 * characters (holdemTournamentOpenerFacingReraise...) therefore produced two
 * different migrations with one name:
 *
 *   20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql
 *   20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql
 *
 * The first installed on December 14. From then on the name arm answered
 * ALREADY-APPLIED for the second, in the queue check (run 50171827859 ended
 * green naming version 20261214041555) and in the applier itself, so no
 * dispatch, at any hour, could ever have installed it. Only the pager, which
 * reads by version, said so.
 *
 * THE RULE. A row matched only by NAME records this file only when that row's
 * version is not the version of a DIFFERENT file in this tree. A row whose
 * version has its own file is that file's record. The one exception is the
 * frozen list in scripts/ci/same-name-migration-files.json (`honoured`): the
 * re-stamped recordings of 2026-08..11, where two files are the same change
 * and production holds one of them; that list is never added to
 * (tests/a-migration-name-is-never-another-files-record.law.test.ts).
 *
 * `files` must be the whole supabase/migrations listing. A caller that cannot
 * list it must stop as COULD NOT TELL (CLAUDE.md 10.86), not pass [].
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
export const SAME_NAME_PATH = 'scripts/ci/same-name-migration-files.json';
export const NAME_PREFIX = 55;
const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;

/** Every migration filename in this tree. Throws when the directory is unreadable. */
export function migrationFiles(root = ROOT) {
  return readdirSync(join(root, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql'));
}

/** `Map<file, Set<version>>` of the frozen same-change pairs. Throws when unreadable. */
export function loadHonoured(root = ROOT) {
  const raw = JSON.parse(readFileSync(join(root, SAME_NAME_PATH), 'utf8'));
  if (!Array.isArray(raw?.honoured)) throw new Error(`${SAME_NAME_PATH} has no \`honoured\` array`);
  const out = new Map();
  for (const row of raw.honoured) {
    const file = String(row?.file ?? '');
    const v = String(row?.recordedAs ?? '');
    if (!FILE.test(file) || !/^\d{14}$/.test(v))
      throw new Error(`${SAME_NAME_PATH}: malformed row ${JSON.stringify(row)}`);
    if (!out.has(file)) out.set(file, new Set());
    out.get(file).add(v);
  }
  return out;
}

/**
 * Index the ledger rows ({version, name}) against the files of this tree.
 *   rowsFor(file)      the rows that record this file
 *   isRecorded(file)   rowsFor(file).length > 0
 *   foreignOnly(file)  true when the file has no version row and every row its
 *                      name could match (slug, whole stem, or either cut at 55
 *                      on either side) is another file's own record: a caller
 *                      with a wider name rule of its own uses this as a veto.
 */
export function ledgerIndex(rows, files, honoured) {
  if (!Array.isArray(files) || files.length === 0)
    throw new Error('ledgerIndex needs the supabase/migrations listing');
  const frozen = honoured ?? loadHonoured();
  const byVersion = new Map();
  const byName = new Map();
  const byPrefix = new Map();
  const push = (map, key, row) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  for (const r of rows) {
    const row = { version: String(r.version), name: r.name == null ? '' : String(r.name) };
    byVersion.set(row.version, row);
    if (row.name) {
      push(byName, row.name, row);
      push(byPrefix, row.name.slice(0, NAME_PREFIX), row);
    }
  }
  const owner = new Map();
  for (const f of files) {
    const m = FILE.exec(String(f).split('/').pop());
    if (m) owner.set(m[1], m[0]);
  }
  const foreign = (file, row) => {
    const o = owner.get(row.version);
    return Boolean(o) && o !== file && !frozen.get(file)?.has(row.version);
  };
  const parse = (file) => FILE.exec(String(file).split('/').pop());

  function rowsFor(file) {
    const m = parse(file);
    if (!m) return [];
    const [base, version, slug] = m;
    const out = [];
    if (byVersion.has(version)) out.push(byVersion.get(version));
    for (const name of new Set([slug, slug.slice(0, NAME_PREFIX)])) {
      for (const row of byName.get(name) ?? []) {
        if (row.version === version || foreign(base, row) || out.includes(row)) continue;
        out.push(row);
      }
    }
    return out;
  }

  function foreignOnly(file) {
    const m = parse(file);
    if (!m) return false;
    const [base, version, slug] = m;
    if (byVersion.has(version)) return false;
    const stem = base.slice(0, -4);
    const seen = new Set();
    for (const n of [slug, stem]) {
      for (const row of byName.get(n) ?? []) seen.add(row);
      for (const row of byPrefix.get(n.slice(0, NAME_PREFIX)) ?? []) seen.add(row);
    }
    if (seen.size === 0) return false;
    return [...seen].every((row) => foreign(base, row));
  }

  return { rowsFor, isRecorded: (file) => rowsFor(file).length > 0, foreignOnly };
}

/**
 * Command form, for a workflow step that has already read the ledger:
 *   node scripts/ci/migration-ledger-match.mjs <file> < rows.json
 * Prints the recording version and exits 0, prints nothing and exits 0 when
 * the file is not recorded, exits 3 when it could not tell.
 */
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const rows = JSON.parse(readFileSync(0, 'utf8'));
    const hit = ledgerIndex(rows, migrationFiles()).rowsFor(process.argv[2] || '');
    if (hit.length) process.stdout.write(hit[0].version);
  } catch (e) {
    console.error(`[ledger-match] COULD NOT TELL: ${e.message}`);
    process.exit(3);
  }
}
