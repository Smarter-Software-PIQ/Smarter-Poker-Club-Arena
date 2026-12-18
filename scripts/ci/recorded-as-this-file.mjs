/**
 * A ROW RECORDED FOR ANOTHER COMMITTED FILE IS NOT THIS FILE'S (2026-12-17).
 *
 * Every installer path asks the same question: does production already hold
 * this migration file? It answers from supabase_migrations.schema_migrations
 * by version, or by name (or the name's 55-character truncation), because some
 * files were recorded under a version Supabase stamped at apply time rather
 * than the file's own.
 *
 * scripts/new-migration.mjs cuts a slug to 60 characters, so two different
 * files can carry the same name. On 2026-12-17
 * 20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql
 * (PR #13561) shared its 60-character name with
 * 20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql
 * (PR #13391). The applier matched the Dec 14 row by name and answered
 * ALREADY-APPLIED, so the Dec 17 file never ran. The Backup selector, which
 * counts versions only, kept calling it uninstalled, so no engine release could
 * be certified and the 7 PM Chicago cutover shipped nothing.
 *
 * The rule: a row counts for this file when it carries this file's version, or
 * when its name matches AND its version is not the version of a DIFFERENT
 * committed file. A row whose version is another committed file's belongs to
 * that file. A name recorded under a version no file carries is still the
 * apply-time stamp this name fallback exists for.
 */
const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;
export const TRUNCATED_NAME_LENGTH = 55;

/** The versions of the committed migration files (bare file names). */
export function committedVersions(files) {
  const out = new Set();
  for (const f of files || []) {
    const m = FILE.exec(String(f).split('/').pop());
    if (m) out.add(m[1]);
  }
  return out;
}

/** True when this schema_migrations row records this file. */
export function rowIsThisFile(file, row, committed) {
  const m = FILE.exec(String(file).split('/').pop());
  if (!m) return false;
  const [, version, slug] = m;
  const rowVersion = String(row?.version ?? '');
  const rowName = String(row?.name ?? '');
  if (rowVersion === version) return true;
  if (rowName !== slug && rowName !== slug.slice(0, TRUNCATED_NAME_LENGTH)) return false;
  return !committed.has(rowVersion);
}

/** The rows that record this file. */
export function rowsForFile(file, rows, committed) {
  return (rows || []).filter((row) => rowIsThisFile(file, row, committed));
}

/** True when production holds this file. */
export function isHeld(file, rows, committed) {
  return (rows || []).some((row) => rowIsThisFile(file, row, committed));
}
