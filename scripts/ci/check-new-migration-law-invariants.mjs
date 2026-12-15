#!/usr/bin/env node
/**
 * FAST PRE-PUSH MIGRATION LAW INVARIANT GATE (2026-12-02)
 *
 * Runs in ~2 seconds BEFORE waiting in heavy-queue or pushing to CI:
 *   1. Inspects new supabase/migrations/*.sql files added against origin/main
 *      (or passed explicitly via --files).
 *   2. Rejects Dan's banned dash characters (em-dash U+2014 / en-dash U+2013)
 *      unless the line carries `-- dash-ok:`.
 *   3. Runs the install-budget cost-shape check (migrationCostRisks from
 *      scripts/ci/migration-cost-shape.mjs, the SAME module the required CI
 *      test tests/unit/aMigrationFitsTheInstallBudget.test.ts and the applier
 *      call) on every new or modified migration, and refuses the push with
 *      CI's exact reasons. Added 2026-12-08: migration 20261208134440 passed
 *      this gate, then failed the required "Client Unit Tests (vitest)" check
 *      on a probe that called a watcher with now(), and missed its merge
 *      window. The gate imports the rule; it never re-implements it.
 *   4. Extracts every public.<fn> / smarter_private.<fn> modified by the new
 *      migration(s), discovers every tests/*.law.test.ts referencing any of
 *      those functions, and runs them with Vitest immediately.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isCostChecked, migrationCostRisks } from './migration-cost-shape.mjs';
import { classifyMigration, loadManifest } from './recording-only.mjs';

const BANNED_DASH_RE = /[\u2013\u2014]/;
const FN_REF_RE =
  /\b(?:public|smarter_private)\.((?:fn|sp|trg|assert|reliability|hand)_[a-z0-9_]+)\b/gi;
const CREATE_FN_RE =
  /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public|smarter_private)\.([a-z0-9_]+)\s*\(/gi;

export function findBannedDashLines(sql) {
  const hits = [];
  const lines = String(sql || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (BANNED_DASH_RE.test(line) && !/--\s*dash-ok:/i.test(line)) {
      hits.push({ line: i + 1, text: line.trim().slice(0, 100) });
    }
  }
  return hits;
}

export function extractTouchedFunctions(sql) {
  const names = new Set();
  const text = String(sql || '');
  for (const m of text.matchAll(FN_REF_RE)) {
    names.add(m[1].toLowerCase());
  }
  for (const m of text.matchAll(CREATE_FN_RE)) {
    names.add(m[1].toLowerCase());
  }
  return [...names].sort();
}

/**
 * The install-budget refusals CI would raise for these migrations. CI's test
 * ("every migration from the cut-over on is free of the known budget killers")
 * calls migrationCostRisks(<file name>, <sql>) for every file whose name
 * isCostChecked, and the applier does the same before it sends anything, so
 * this does exactly that and returns the same reason strings.
 *
 * @param {{ file: string, sql: string }[]} migrations file may be a path
 * @returns {{ file: string, risks: string[] }[]} only the refused files
 */
export function installBudgetRefusals(migrations) {
  const refused = [];
  for (const { file, sql } of migrations) {
    const name = basename(file);
    if (!isCostChecked(name)) continue;
    const risks = migrationCostRisks(name, sql);
    if (risks.length) refused.push({ file, risks });
  }
  return refused;
}

function collectLawTestFiles(dir, prefix, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectLawTestFiles(full, rel, out);
    } else if (entry.isFile() && entry.name.endsWith('.law.test.ts')) {
      out.push({ abs: full, rel });
    }
  }
}

export function findReferencingLawTests(rootDir, functionNames) {
  if (!functionNames.length) return [];
  const testsDir = join(rootDir, 'tests');
  if (!existsSync(testsDir)) return [];
  const candidates = [];
  collectLawTestFiles(testsDir, 'tests', candidates);
  const matched = [];
  for (const { abs, rel } of candidates) {
    const body = readFileSync(abs, 'utf8').toLowerCase();
    if (functionNames.some((fn) => body.includes(fn))) {
      matched.push(rel);
    }
  }
  return matched.sort();
}

export function parseCliArgs(argv) {
  const dryRun = argv.includes('--no-vitest');
  const baseIdx = argv.indexOf('--base');
  const base =
    baseIdx !== -1 && argv[baseIdx + 1] && !argv[baseIdx + 1].startsWith('--')
      ? argv[baseIdx + 1]
      : 'origin/main';
  const filesIdx = argv.indexOf('--files');
  const files = [];
  if (filesIdx !== -1) {
    for (let i = filesIdx + 1; i < argv.length && !argv[i].startsWith('--'); i += 1) {
      files.push(argv[i]);
    }
  }
  return { dryRun, base, files: files.length ? files : null };
}

function changedMigrationsAgainstBase(rootDir, baseRef) {
  const out = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '--diff-filter=AM',
      `${baseRef}...HEAD`,
      '--',
      'supabase/migrations/*.sql',
    ],
    { cwd: rootDir, encoding: 'utf8' }
  );
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.endsWith('.sql') && existsSync(join(rootDir, s)));
}

/**
 * Multi-second full-day report/watch functions that time out (SQLSTATE 57014)
 * when invoked inside an 8-10s ordinary migration transaction's DO $probe$
 * block (2026-12-14: 20261215001322 rolled back on fn_sp_daily_digest).
 * Migrations touching these functions must use `-- @probe-exempt:` + exact
 * pre/post-image MD5 pins rather than executing them inside DO $probe$.
 */
export const HEAVY_PROBE_FORBIDDEN_FUNCTIONS = [
  'fn_sp_daily_digest',
  'fn_sp_daily_metrics_snapshot',
  'fn_ca_free_buy_funding_watch',
  'fn_ca_horse_exposure_watch',
  'fn_horse_person_exploit_events',
];

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

export function findHeavyProbeViolations(sql) {
  const hits = [];
  const probeBlocks = sql.matchAll(/DO\s+\$probe\$([\s\S]*?)END\s+\$probe\$\s*;/gi);
  for (const m of probeBlocks) {
    const body = stripSqlComments(m[1]);
    for (const fn of HEAVY_PROBE_FORBIDDEN_FUNCTIONS) {
      if (new RegExp(`\\b${fn}\\s*\\(`, 'i').test(body)) {
        hits.push(fn);
      }
    }
  }
  return [...new Set(hits)];
}

/**
 * Direct DML on cron.job (UPDATE/DELETE/INSERT) fails under the migration
 * applier role with SQLSTATE 42501 ("permission denied for table job";
 * 2026-12-15: 20261215062500 stalled the migration queue for 3h).
 * Migrations must use cron.schedule(), cron.alter_job(), or cron.unschedule().
 */
export function findCronJobDirectDmlViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const hits = [];
  const patterns = [
    /\bUPDATE\s+(?:ONLY\s+)?cron\.job\b/gi,
    /\bDELETE\s+FROM\s+(?:ONLY\s+)?cron\.job\b/gi,
    /\bINSERT\s+INTO\s+cron\.job\b/gi,
  ];
  for (const re of patterns) {
    for (const m of cleaned.matchAll(re)) {
      hits.push(m[0].replace(/\s+/g, ' ').trim());
    }
  }
  return [...new Set(hits)];
}

/**
 * PostgreSQL forbids COMMIT / ROLLBACK inside any PROCEDURE carrying a
 * proconfig SET clause (2026-12-15: 20261215024500 ran ALTER PROCEDURE ...
 * SET search_path on 5 COMMIT/ROLLBACK procedures and broke all 4
 * daily-missions-outbox-minute* cron jobs every minute with
 * "ERROR: invalid transaction termination at COMMIT").
 * Procedures that manage transactions must set search_path inside each
 * transaction via set_config('search_path', ..., true) instead of proconfig.
 *
 * Catches BOTH:
 *   1. ALTER PROCEDURE ... SET search_path (direct or dynamic format())
 *   2. CREATE [OR REPLACE] PROCEDURE ... SET search_path ... whose body
 *      contains COMMIT or ROLLBACK (the CREATE-time equivalent loophole).
 */
export function findProcedureSetSearchPathViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const hits = [];
  const alterRe = /\bALTER\s+PROCEDURE\b[^;]*?\bSET\s+search_path\b/gi;
  for (const m of cleaned.matchAll(alterRe)) {
    hits.push(m[0].replace(/\s+/g, ' ').trim().slice(0, 120));
  }
  const createRe =
    /\bCREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\s+([a-z_][a-z0-9_."]*)\s*\([^)]*\)([\s\S]*?)\bAS\s+(\$[A-Za-z_0-9]*\$)([\s\S]*?)\3/gi;
  for (const m of cleaned.matchAll(createRe)) {
    const header = m[2] || '';
    const body = m[4] || '';
    if (/\bSET\s+search_path\b/i.test(header) && /\b(?:COMMIT|ROLLBACK)\b/i.test(body)) {
      hits.push(`CREATE PROCEDURE ${m[1]} ... SET search_path with COMMIT/ROLLBACK`);
    }
  }
  return [...new Set(hits)];
}

function main() {
  const rootDir = process.cwd();
  const { dryRun, base, files: explicitFiles } = parseCliArgs(process.argv.slice(2));
  const files = explicitFiles ?? changedMigrationsAgainstBase(rootDir, base);

  if (!files.length) {
    console.log(`[new-migration-law-gate] no new/modified migrations against ${base}; skipping.`);
    return;
  }

  const dashViolations = [];
  const heavyProbeViolations = [];
  const cronJobDmlViolations = [];
  const procedureSearchPathViolations = [];
  const touchedFunctions = new Set();
  const migrations = [];
  for (const rel of files) {
    const abs = resolve(rootDir, rel);
    const sql = readFileSync(abs, 'utf8');
    migrations.push({ file: rel, sql });
    const bad = findBannedDashLines(sql);
    if (bad.length) dashViolations.push({ file: rel, hits: bad });
    const heavy = findHeavyProbeViolations(sql);
    if (heavy.length) heavyProbeViolations.push({ file: rel, fns: heavy });
    const cronDml = findCronJobDirectDmlViolations(sql);
    if (cronDml.length) cronJobDmlViolations.push({ file: rel, hits: cronDml });
    const procSp = findProcedureSetSearchPathViolations(sql);
    if (procSp.length) procedureSearchPathViolations.push({ file: rel, hits: procSp });
    for (const fn of extractTouchedFunctions(sql)) touchedFunctions.add(fn);
  }

  if (cronJobDmlViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: direct DML on cron.job fails with 42501 (permission denied for table job) under the migration applier role:'
    );
    for (const v of cronJobDmlViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      '  Use cron.schedule(...), cron.alter_job(...), or cron.unschedule(...) instead of raw DML on cron.job.'
    );
    process.exit(1);
  }

  if (procedureSearchPathViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: ALTER PROCEDURE ... SET search_path breaks COMMIT/ROLLBACK procedures (ERROR: invalid transaction termination):'
    );
    for (const v of procedureSearchPathViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      '  Procedures with transaction control must use set_config(\'search_path\', ..., true) inside each loop transaction, never proconfig SET search_path.'
    );
    process.exit(1);
  }

  if (heavyProbeViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: DO $probe$ invokes a heavy full-day report/watch function that times out inside the ordinary migration transaction budget:'
    );
    for (const v of heavyProbeViolations) {
      console.error(`  ${v.file}: ${v.fns.join(', ')}`);
    }
    console.error(
      '  Use "-- @probe-exempt: public.<fn> ..." with exact pre/post-image MD5 pins instead of executing it in DO $probe$.'
    );
    process.exit(1);
  }

  if (dashViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: banned em-dash/en-dash character in new migration:'
    );
    for (const v of dashViolations) {
      for (const h of v.hits) console.error(`  ${v.file}:${h.line}: ${h.text}`);
    }
    console.error('  Replace with plain ASCII hyphen "-" (or chr(8212) if genuinely required).');
    process.exit(1);
  }

  // A verified byte-exact recording (scripts/ci/recording-only.mjs) records SQL
  // production already ran; apply-recorded-migration.mjs never sends it, so the
  // install budget is not a question this branch can still answer for it.
  const recordingManifest = loadManifest();
  const budget = installBudgetRefusals(
    migrations.filter(
      ({ file }) => classifyMigration(file, { manifest: recordingManifest }).state !== 'recorded'
    )
  );
  if (budget.length) {
    console.error(
      "[new-migration-law-gate] BLOCKED: migration does not fit the install budget. CI's required " +
        '"Client Unit Tests (vitest)" refuses it in tests/unit/aMigrationFitsTheInstallBudget.test.ts ' +
        '("every migration from the cut-over on is free of the known budget killers"), and ' +
        'apply-recorded-migration.mjs refuses to send it. Reasons (scripts/ci/migration-cost-shape.mjs):'
    );
    for (const { risks } of budget) for (const r of risks) console.error(`  ${r}`);
    process.exit(1);
  }

  const lawTests = findReferencingLawTests(rootDir, [...touchedFunctions]);
  console.log(
    `[new-migration-law-gate] ${files.length} new migration(s) fit the install budget; ${touchedFunctions.size} function(s), ${lawTests.length} referencing law test(s).`
  );
  if (!lawTests.length || dryRun) return;

  const vitestBin = join(rootDir, 'node_modules', '.bin', 'vitest');
  if (!existsSync(vitestBin)) {
    console.warn(
      '[new-migration-law-gate] vitest binary not present locally; skipping local run (CI will enforce).'
    );
    return;
  }
  execFileSync(vitestBin, ['run', ...lawTests], { cwd: rootDir, stdio: 'inherit' });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main();
}
