#!/usr/bin/env node
/**
 * A VERSION PRODUCTION ALREADY HOLDS FOR ANOTHER MIGRATION IS NOT FREE
 * (2026-12-18).
 *
 * scripts/new-migration.mjs reserves a version against this tree, main and
 * every remote branch. It cannot see a migration installed straight into
 * production (apply_migration stamps the current second), and on 2026-12-18
 * one was installed in the same second this lane's file was reserved:
 * production's supabase_migrations.schema_migrations holds
 * 20261219002107 "scheduled_job_watch", with no file in the repo, while PR
 * #13716 added 20261219002107_im_back_on_a_lightning_anchor_with_no_pool_enters_the_pool.sql.
 *
 * Every installer path answers "does production hold this file?" by version
 * first (scripts/ci/recorded-as-this-file.mjs, rowIsThisFile), so that file
 * would have merged and been answered ALREADY-APPLIED: the fix would never
 * have run, silently. The window rehearsal skipped it for the same reason
 * (a version in installed.txt is "never applied again").
 *
 * The rule: a migration file a pull request adds or changes must not carry a
 * version that production has recorded under a DIFFERENT name. A row with
 * this file's own name (or its 55-character cut) is this file, installed
 * ahead: that is not a collision.
 *
 * Input (the window rehearsal's capture, read-only, from production):
 *   CHANGED        file of changed repo paths (supabase/migrations/...)
 *   INSTALLED_ROWS file of "version|name" lines from schema_migrations
 * Exit: 0 clean, 1 a collision, 2 the inputs could not be read.
 */
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;
export const TRUNCATED_NAME_LENGTH = 55;

/** Parse "version|name" lines. */
export function parseInstalledRows(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const bar = t.indexOf('|');
    const version = bar < 0 ? t : t.slice(0, bar);
    const name = bar < 0 ? '' : t.slice(bar + 1);
    rows.push({ version, name });
  }
  return rows;
}

/**
 * The problems: one per changed migration file whose version production
 * holds under another name.
 */
export function productionVersionCollisions(changedPaths, rows) {
  const byVersion = new Map();
  for (const row of rows || []) {
    const v = String(row?.version ?? '');
    if (!byVersion.has(v)) byVersion.set(v, []);
    byVersion.get(v).push(String(row?.name ?? ''));
  }
  const problems = [];
  for (const p of changedPaths || []) {
    const base = String(p).trim().split('/').pop();
    if (!String(p).trim().startsWith('supabase/migrations/')) continue;
    const m = FILE.exec(base);
    if (!m) continue;
    const [, version, slug] = m;
    const names = byVersion.get(version);
    if (!names) continue;
    const own = names.some((n) => n === slug || n === slug.slice(0, TRUNCATED_NAME_LENGTH));
    if (own) continue;
    problems.push({
      file: base,
      version,
      recordedAs: names,
      message:
        `${base}: production already records version ${version} as "${names.join('", "')}". ` +
        'The installer answers by version, so this file would be skipped as ALREADY-APPLIED and never run. ' +
        'Reserve a fresh version (node scripts/new-migration.mjs) and move the body into it.',
    });
  }
  return problems;
}

function main() {
  const changed = process.env.CHANGED;
  const installed = process.env.INSTALLED_ROWS;
  if (!changed || !existsSync(changed)) {
    console.error('[version-free-in-production] CHANGED is not readable: UNKNOWN, not passed.');
    process.exit(2);
  }
  if (!installed || !existsSync(installed)) {
    console.error(
      '[version-free-in-production] INSTALLED_ROWS is not readable (the capture did not record ' +
        "production's version|name rows): UNKNOWN, not passed. Re-run the workflow."
    );
    process.exit(2);
  }
  const rows = parseInstalledRows(readFileSync(installed, 'utf8'));
  if (rows.length < 100) {
    console.error(`[version-free-in-production] only ${rows.length} installed rows read: UNKNOWN, not passed.`);
    process.exit(2);
  }
  const paths = readFileSync(changed, 'utf8').split('\n').filter(Boolean);
  const problems = productionVersionCollisions(paths, rows);
  if (problems.length === 0) {
    console.log(
      `[version-free-in-production] OK - ${paths.length} changed path(s); no migration takes a version ` +
        `production holds for another (${rows.length} rows read).`
    );
    return;
  }
  for (const p of problems) console.error(`::error::${p.message}`);
  process.exit(1);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main();
}
