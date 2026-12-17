#!/usr/bin/env node
/**
 * ===========================================================================
 *  A MIGRATION APPLIED OUTSIDE MAIN IS NAMED WITHIN THE HOUR, WITH ITS APPLIER
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-17)
 *
 * Eighteen migrations (20261212163655 .. 20261215022659) were applied to
 * production through the Supabase management API (the MCP `apply_migration`,
 * history rows `created_by` = the owner's Supabase account) by the Club Commander
 * and World Hub lanes, under versions no repository held. Nothing told anybody
 * for a day: `Installed and merged migrations agree` gives an installed gap 24
 * hours of grace on a pull request, so the first signal anyone saw was every
 * Club Arena pull request going red, two to five days after each apply, with a
 * list of versions and no word on who applied them or which repository owned
 * them. The twice-daily `Applied Migrations Are Recorded` issue (#6782) only
 * appended "Still drifting (~0\n?)" comments, so nobody read it.
 *
 * A database refusal was considered and is not safe (see the changelog
 * docs/changelog/2026-12-17-installed-migrations-recorded-and-drift-tracked.md):
 * the management API is the routine install route for World Hub and Commander
 * (268 history rows since 2026-12-01) and the owner's own tool, and it logs in
 * as `postgres`, the same role as the merged-main installer.
 *
 * So the hourly Production Integrity Audit (its existing `19 * * * *` timer)
 * runs this after check-applied-migrations-are-recorded.mjs --json, and keeps
 * ONE issue labelled `migration-drift` naming every installed version with no
 * file, when it was applied (Chicago), the identity that applied it, the lane
 * its name points to, and how long remains before it fails every pull request.
 * It never applies, records or repairs anything; the issue is its only write.
 *
 * THREE OUTCOMES (CLAUDE.md 10.86): exit 0 nothing to track, exit 1 at least one
 * gap older than the hour (the issue is opened or updated), exit 2 COULD NOT
 * TELL (unreadable input or no database answer for the identities).
 *
 * Usage:
 *   node scripts/ci/check-applied-migrations-are-recorded.mjs --json > gaps.json
 *   SUPABASE_DB_URL=... node scripts/ci/installed-migration-drift-issue.mjs gaps.json body.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** A gap younger than this is in flight: its author may still be committing it. */
export const TRACK_AFTER_HOURS = 1;
/** The pull-request ledger check's grace (migration-ledger-reconciled.yml). */
export const PR_GRACE_HOURS = 24;
export const TITLE_PREFIX = 'Installed migrations with no file on any main';

const VERSION = /^\d{14}$/;

export function appliedAtMs(version) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(version));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** Which lane a migration's name points to. A hint for the reader, never a verdict. */
export function likelyOwner(name) {
  const n = String(name || '').toLowerCase();
  if (/^(expand_)?commander_|_commander_/.test(n)) return 'Club Commander (Smarter-Poker/smarter-poker-commander)';
  if (/^(trivia|home_game|training|academy|video|magazine|club_invite)_/.test(n))
    return 'World Hub (Smarter-Poker/Smarter-Poker-World-Hub)';
  return 'not inferable from the name';
}

/** How the history row says it arrived. */
export function applier(createdBy) {
  const who = String(createdBy || '').trim();
  if (!who) return 'direct database session (no management API identity on the history row)';
  return `Supabase management API (MCP apply_migration or dashboard) as ${who}`;
}

const chicago = (ms) =>
  new Date(ms).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }) + ' Chicago';

/**
 * Decide and render. `gaps` is the --json output of
 * check-applied-migrations-are-recorded.mjs; `identities` maps version to
 * schema_migrations.created_by. Returns { tracked, title, body }.
 */
export function render(gaps, identities, now = Date.now()) {
  if (!gaps || !Array.isArray(gaps.missing)) throw new Error('the gap report has no `missing` list');
  const tracked = gaps.missing
    .filter((m) => VERSION.test(String(m.version)))
    .filter((m) => now - appliedAtMs(m.version) >= TRACK_AFTER_HOURS * 3600_000)
    .sort((a, b) => String(a.version).localeCompare(String(b.version)));
  const title = `${TITLE_PREFIX} (${tracked.length})`;
  const lines = [
    'Production has installed these migrations and no file exists for them on Club Arena, World Hub or Club Commander `main`.',
    'A migration reaches production only from protected main (CLAUDE.md section 2 rule 11); a direct apply is recorded byte-exact on main by the agent that applied it, as its next step.',
    '',
    '| Version | Name | Applied | Applied by | Likely owner | Fails every PR in |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const m of tracked) {
    const at = appliedAtMs(m.version);
    const left = Math.round((at + PR_GRACE_HOURS * 3600_000 - now) / 3600_000);
    lines.push(
      `| \`${m.version}\` | \`${m.name || ''}\` | ${chicago(at)} | ${applier(identities.get(String(m.version)))} | ${likelyOwner(m.name)} | ${left > 0 ? `${left} h` : '**already failing**'} |`
    );
  }
  lines.push(
    '',
    'To record one: write `array_to_string(statements, chr(10))` from `supabase_migrations.schema_migrations` for that version, byte for byte, as `supabase/migrations/<version>_<name>.sql` in the owning repository (or here, with a row in `scripts/ci/recorded-migrations.manifest.json`), and prove its md5 equals `public.fn_ca_migration_text(<version>)`.',
    '',
    `Maintained hourly by \`scripts/ci/installed-migration-drift-issue.mjs\` in Production Integrity Audit; closed by the first run that finds nothing older than ${TRACK_AFTER_HOURS} h.`
  );
  return { tracked, title, body: lines.join('\n') };
}

async function readIdentities(versions) {
  const ids = new Map();
  if (versions.length === 0) return ids;
  for (const v of versions) if (!VERSION.test(v)) throw new Error(`not a version: ${v}`);
  const url = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '';
  if (!url) throw new Error('no SUPABASE_DB_URL / DATABASE_URL for the applying identities');
  const { runPsql } = await import('./check-migrations-are-live.mjs');
  const sql =
    'SET default_transaction_read_only = on; ' +
    "SELECT version || chr(9) || coalesce(created_by, '') FROM supabase_migrations.schema_migrations " +
    `WHERE version IN (${versions.map((v) => `'${v}'`).join(',')})`;
  let out;
  try {
    out = runPsql([url, '-Atc', sql]).out;
  } catch (err) {
    throw new Error(String(err.message).split(url).join('<database url>'));
  }
  for (const line of String(out).split('\n')) {
    const [v, who] = line.split('\t');
    if (VERSION.test(v || '')) ids.set(v, who || '');
  }
  return ids;
}

async function main() {
  const [gapsPath, bodyPath] = process.argv.slice(2);
  if (!gapsPath || !bodyPath) throw new Error('usage: installed-migration-drift-issue.mjs <gaps.json> <body.md>');
  const gaps = JSON.parse(readFileSync(gapsPath, 'utf8'));
  const first = render(gaps, new Map());
  const ids = await readIdentities(first.tracked.map((m) => String(m.version)));
  const { tracked, title, body } = render(gaps, ids);
  writeFileSync(bodyPath, body + '\n');
  console.log(`title=${title}`);
  console.log(`[installed-migration-drift] ${tracked.length} installed migration(s) older than ${TRACK_AFTER_HOURS} h have no file.`);
  for (const m of tracked) console.log(`  ${m.version}  ${m.name}  ${applier(ids.get(String(m.version)))}`);
  return tracked.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`[installed-migration-drift] COULD NOT TELL: ${err.message}`);
      process.exit(2);
    }
  );
}
