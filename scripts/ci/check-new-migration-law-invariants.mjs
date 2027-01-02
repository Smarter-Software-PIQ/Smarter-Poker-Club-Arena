#!/usr/bin/env node
/**
 * FAST PRE-PUSH MIGRATION LAW INVARIANT GATE (2026-12-02; hardened 2026-12-15)
 *
 * Runs in ~2 seconds BEFORE waiting in heavy-queue or pushing to CI:
 *   1. Inspects new/modified/renamed supabase/migrations/*.sql files against
 *      origin/main (or passed explicitly via --files).
 *   2. Rejects Dan's banned dash characters (em-dash U+2014 / en-dash U+2013)
 *      unless the line carries `-- dash-ok:`.
 *   3. Rejects direct DML/DDL on cron.job / cron.job_run_details (42501 under
 *      applier role).
 *   4. Rejects PROCEDURE/ROUTINE proconfig SET clauses that break COMMIT/ROLLBACK
 *      procedures (2D000 invalid transaction termination), including trailing SET,
 *      non-search_path GUCs, ALTER ROUTINE, single-quoted bodies, nested param
 *      parens, quoted identifiers, and dynamic pg_get_functiondef mutations.
 *   5. Rejects DO blocks or top-level statements invoking heavy full-day report/
 *      watch functions inside the 8-10s ordinary migration budget.
 *   6. Rejects revoking USAGE on schema smarter_private from PUBLIC/anon/
 *      authenticated without restoring anon+authenticated USAGE (breaks PostgREST
 *      pgrst.db_pre_request with 42501 across every browser client).
 *   7. Rejects revoking SELECT on public.tournament_players_public from anon
 *      without restoring it, or rewriting public.tournament_players_public with a
 *      top-level UNION (breaks PostgREST profiles!user_id FK embed with PGRST200).
 *   8. Runs the install-budget cost-shape check (migrationCostRisks from
 *      scripts/ci/migration-cost-shape.mjs).
 *   9. Extracts every public.<obj> / smarter_private.<obj> modified by the new
 *      migration(s), discovers every tests/*.law.test.ts referencing any of
 *      those objects, and runs them with Vitest immediately.
 *
 * ONE ANSWER, WITH EVERY REASON (2026-12-31). In 26 hours to January 1, 2027, 21 branches' full test
 * batches failed on rules that read nothing but the new migration: the missing function probe (10
 * branches) and the undeclared post-image (8) led. They had run before a push until December 27; since
 * then they ran only inside the client shards, nine minutes and about fifty machines in, and a draft
 * never heard of them. `--house-rules` runs them here (HOUSE_RULE_TESTS), in the first check every pull
 * request gets, draft or not, and nothing below stops at the first refusal.
 *
 *   node scripts/ci/check-new-migration-law-invariants.mjs --house-rules --files supabase/migrations/<file>.sql
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isCostChecked, migrationCostRisks } from './migration-cost-shape.mjs';
import { classifyMigration, loadManifest } from './recording-only.mjs';

/** The laws that read every migration and need no database. A few seconds together. */
export const HOUSE_RULE_TESTS = Object.freeze([
  'tests/a-migration-proves-its-functions-before-commit.law.test.ts',
  'tests/a-patched-function-declares-its-post-image.law.test.ts',
  'tests/browser-roles-cannot-execute-definer-trigger-functions.law.test.ts',
  'tests/phase4-db-headroom-and-migration-hygiene.law.test.ts',
  'tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts',
  'tests/wave5c-cron-spread-and-concurrent-index-hygiene.law.test.ts',
  'tests/wave6c-db-audit-hardening.law.test.ts',
]);
/** A money harness's input list is committed; a change under scripts/ci can leave it behind. */
export const HARNESS_TESTS = Object.freeze([
  'tests/unit/theAccountingJobNamesItsOwnInputs.test.ts',
]);

const BANNED_DASH_RE = /[\u2013\u2014]/;
const FN_REF_RE =
  /\b(?:public|smarter_private)\.((?:fn|sp|trg|assert|reliability)_[a-z0-9_]+|(?:hand|ca|atomic|prune|weekly|get|f06|original|tournament)_[a-z0-9_]+(?=\s*\())/gi;
const CREATE_OBJ_RE =
  /\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE|VIEW)\s+(?:"?(?:public|smarter_private)"?\.)?"?([a-z0-9_]+)"?/gi;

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
  const text = stripSqlComments(String(sql || ''));
  for (const m of text.matchAll(CREATE_OBJ_RE)) {
    names.add(m[1].toLowerCase());
  }
  const withoutRoutineBodies = text.replace(/\bAS\s+(\$[A-Za-z_0-9]*\$)[\s\S]*?\1/gi, ' AS $1 $1');
  for (const m of withoutRoutineBodies.matchAll(FN_REF_RE)) {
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
  const houseRules = argv.includes('--house-rules');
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
  return { dryRun, houseRules, base, files: files.length ? files : null };
}

function changesUnder(rootDir, baseRef, folder) {
  const out = execFileSync('git', ['diff', '--name-only', `${baseRef}...HEAD`, '--', folder], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  return out.trim() !== '';
}

/** Runs the named tests; true when they pass. A missing runner is a refusal where the rules are asked for. */
function runTests(rootDir, tests) {
  const vitestBin = join(rootDir, 'node_modules', '.bin', 'vitest');
  if (!existsSync(vitestBin)) {
    console.error(
      '[new-migration-law-gate] COULD NOT CHECK: vitest is not installed (run npm ci).'
    );
    return false;
  }
  try {
    execFileSync(vitestBin, ['run', ...tests], { cwd: rootDir, stdio: 'inherit' });
    return true;
  } catch {
    return false;
  }
}

function changedMigrationsAgainstBase(rootDir, baseRef) {
  const out = execFileSync(
    'git',
    [
      'diff',
      '--name-only',
      '--diff-filter=AMR',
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
 * when invoked inside an 8-10s ordinary migration transaction's DO block or
 * top-level probe (2026-12-14: 20261215001322 rolled back on fn_sp_daily_digest).
 * Migrations touching these functions must use `-- @probe-exempt:` + exact
 * pre/post-image MD5 pins rather than executing them during migration install.
 */
export const HEAVY_PROBE_FORBIDDEN_FUNCTIONS = [
  'fn_sp_daily_digest',
  'fn_sp_daily_metrics_snapshot',
  'fn_ca_free_buy_funding_watch',
  'fn_ca_horse_exposure_watch',
  'fn_horse_person_exploit_events',
];

/**
 * Strip SQL line (-- ...) and nested block (/* ... *\/) comments while leaving
 * single-quoted and dollar-quoted string literals intact (PostgreSQL lexer rules).
 */
export function stripSqlComments(sql) {
  const s = String(sql || '');
  let out = '';
  let i = 0;
  let blockDepth = 0;
  while (i < s.length) {
    if (blockDepth > 0) {
      if (s[i] === '/' && s[i + 1] === '*') {
        blockDepth += 1;
        out += '  ';
        i += 2;
      } else if (s[i] === '*' && s[i + 1] === '/') {
        blockDepth -= 1;
        out += '  ';
        i += 2;
      } else {
        out += s[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === "'") {
      out += s[i++];
      while (i < s.length) {
        out += s[i];
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            out += s[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          out += s.slice(i, close + tag.length);
          i = close + tag.length;
          continue;
        }
      }
    }
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      blockDepth = 1;
      out += '  ';
      i += 2;
      continue;
    }
    out += s[i++];
  }
  return out;
}

/**
 * Split comment-stripped SQL into top-level statements terminated by `;`,
 * preserving single-quoted and dollar-quoted literals intact.
 */
function splitTopLevelStatements(cleanedSql) {
  const statements = [];
  let start = 0;
  let i = 0;
  const s = cleanedSql;
  while (i < s.length) {
    if (s[i] === "'") {
      i += 1;
      while (i < s.length) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        if (close >= 0) {
          i = close + tag.length;
          continue;
        }
      }
    }
    if (s[i] === ';') {
      const stmt = s.slice(start, i + 1).trim();
      if (stmt) statements.push(stmt);
      start = i + 1;
    }
    i += 1;
  }
  const tail = s.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Extract the inner body of a single-quoted or dollar-quoted SQL literal
 * starting at `pos` (after skipping whitespace). Returns `{ body, end }` or null.
 */
function readSqlStringLiteral(s, pos) {
  let i = pos;
  while (i < s.length && /\s/.test(s[i])) i += 1;
  if (i >= s.length) return null;
  if (s[i] === '$') {
    const m = /^\$[A-Za-z_0-9]*\$/.exec(s.slice(i));
    if (!m) return null;
    const tag = m[0];
    const close = s.indexOf(tag, i + tag.length);
    if (close < 0) return null;
    return { body: s.slice(i + tag.length, close), end: close + tag.length };
  }
  if (s[i] === "'") {
    let body = '';
    i += 1;
    while (i < s.length) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          body += "'";
          i += 2;
          continue;
        }
        return { body, end: i + 1 };
      }
      body += s[i++];
    }
  }
  return null;
}

export function findHeavyProbeViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const hits = [];
  const checkText = (body) => {
    const bodyNoComments = stripSqlComments(body);
    for (const fn of HEAVY_PROBE_FORBIDDEN_FUNCTIONS) {
      if (new RegExp(`\\b${fn}\\s*\\(`, 'i').test(bodyNoComments)) {
        hits.push(fn);
      }
    }
  };

  for (const stmt of splitTopLevelStatements(cleaned)) {
    // 1. Any DO [LANGUAGE plpgsql] <literal> block ($$, $probe$, $verify$, $post$, '...')
    const doMatch = /^DO\b(?:\s+LANGUAGE\s+[a-z_0-9"]+)?\s*/i.exec(stmt);
    if (doMatch) {
      const lit = readSqlStringLiteral(stmt, doMatch[0].length);
      if (lit) {
        // Ignore catalog/MD5 introspection referencing the name inside regprocedure strings
        // without actually calling the function; strip single-quoted string literals inside DO body
        // before scanning for direct invocations.
        const execSurface = stripSingleQuotedStrings(stripSqlComments(lit.body));
        checkText(execSurface);
      }
      continue;
    }
    // 2. Top-level SELECT / PERFORM / CALL outside CREATE FUNCTION/PROCEDURE/VIEW
    if (/^(?:SELECT|WITH|PERFORM|CALL)\b/i.test(stmt)) {
      const execSurface = stripSingleQuotedStrings(stmt);
      checkText(execSurface);
    }
  }
  return [...new Set(hits)];
}

function stripSingleQuotedStrings(sql) {
  const s = String(sql || '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === "'") {
      out += "''";
      i += 1;
      while (i < s.length) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += s[i++];
  }
  return out;
}

/**
 * Direct DML/DDL on cron.job or cron.job_run_details fails under the migration
 * applier role with SQLSTATE 42501 ("permission denied for table job";
 * 2026-12-15: 20261215062500 stalled the migration queue for 3h).
 * Migrations must use cron.schedule(), cron.alter_job(), or cron.unschedule().
 */
export function findCronJobDirectDmlViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const hits = [];
  const cronJobTarget = `"?cron"?\\s*\\.\\s*"?job"?\\b`;
  const cronDetailsTarget = `"?cron"?\\s*\\.\\s*"?job_run_details"?\\b`;
  const patterns = [
    new RegExp(`\\bUPDATE\\s+(?:ONLY\\s+)?${cronJobTarget}`, 'gi'),
    new RegExp(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${cronJobTarget}`, 'gi'),
    new RegExp(`\\bINSERT\\s+INTO\\s+${cronJobTarget}`, 'gi'),
    new RegExp(`\\bMERGE\\s+INTO\\s+(?:ONLY\\s+)?${cronJobTarget}`, 'gi'),
    new RegExp(`\\bTRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?${cronJobTarget}`, 'gi'),
    new RegExp(`\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${cronJobTarget}`, 'gi'),
    new RegExp(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${cronDetailsTarget}`, 'gi'),
    new RegExp(`\\bTRUNCATE\\s+(?:TABLE\\s+)?(?:ONLY\\s+)?${cronDetailsTarget}`, 'gi'),
  ];
  for (const re of patterns) {
    for (const m of cleaned.matchAll(re)) {
      hits.push(
        m[0]
          .replace(/\s+/g, ' ')
          .replace(/"/g, '')
          .replace(/\s*\.\s*/g, '.')
          .trim()
      );
    }
  }
  // Catch `SET [LOCAL] search_path ... cron` followed by unqualified DML on `job`
  if (/\bSET\s+(?:LOCAL\s+)?search_path\b[^;]*\bcron\b/i.test(cleaned)) {
    const barePatterns = [
      /\bUPDATE\s+(?:ONLY\s+)?"?job"?\b/gi,
      /\bDELETE\s+FROM\s+(?:ONLY\s+)?"?job"?\b/gi,
      /\bINSERT\s+INTO\s+"?job"?\b/gi,
      /\bMERGE\s+INTO\s+(?:ONLY\s+)?"?job"?\b/gi,
      /\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?"?job"?\b/gi,
    ];
    for (const re of barePatterns) {
      for (const m of cleaned.matchAll(re)) {
        hits.push(`${m[0].replace(/\s+/g, ' ').replace(/"/g, '').trim()} (via search_path=cron)`);
      }
    }
  }
  return [...new Set(hits)];
}

/**
 * PostgreSQL forbids COMMIT / ROLLBACK inside any PROCEDURE carrying ANY
 * proconfig SET clause (search_path, work_mem, statement_timeout, lock_timeout,
 * etc. - 2026-12-15: 20261215024500 ran ALTER PROCEDURE ... SET search_path on
 * 5 COMMIT/ROLLBACK procedures and broke all 4 daily-missions-outbox-minute*
 * cron jobs every minute with "ERROR: invalid transaction termination at COMMIT").
 *
 * Catches:
 *   1. ALTER PROCEDURE|ROUTINE ... SET <param> (=|TO|FROM CURRENT) (direct or dynamic format())
 *   2. CREATE [OR REPLACE] PROCEDURE ... with ANY leading OR trailing proconfig
 *      SET <param> clause (handling nested parens in param types/defaults,
 *      double-quoted names, single-quoted or dollar-quoted bodies) whose body
 *      contains COMMIT or ROLLBACK.
 *   3. Dynamic pg_get_functiondef(...) + replace(...) injecting proconfig SET
 *      into a PROCEDURE definition.
 */
const PROCONFIG_SET_RE = /\bSET\s+"?[a-z_][a-z0-9_."]*"?\s*(?:=|TO\b|FROM\s+CURRENT\b)/i;

function findBalancedParenEnd(s, openIdx) {
  let depth = 0;
  let i = openIdx;
  while (i < s.length) {
    if (s[i] === "'") {
      i += 1;
      while (i < s.length) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (s[i] === '(') depth += 1;
    else if (s[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

export function findProcedureSetSearchPathViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const hits = [];

  // 1. Direct or dynamic ALTER PROCEDURE / ALTER ROUTINE ... SET <guc>
  const alterRe =
    /\bALTER\s+(?:PROCEDURE|ROUTINE)\b[^;']*?\bSET\s+"?[a-z_][a-z0-9_."]*"?\s*(?:=|TO\b|FROM\s+CURRENT\b)/gi;
  for (const m of cleaned.matchAll(alterRe)) {
    hits.push(m[0].replace(/\s+/g, ' ').trim().slice(0, 120));
  }

  // 2. Dynamic pg_get_functiondef + replace(..., 'SET ...') on a procedure
  if (
    /\bpg_get_functiondef\b/i.test(cleaned) &&
    /\b(?:sp_|prokind\s*=\s*'p'|PROCEDURE)\b/i.test(cleaned) &&
    /\breplace\s*\([^;]*\bSET\s+"?[a-z_][a-z0-9_."]*"?\s*(?:=|TO\b|FROM\s+CURRENT\b)/i.test(cleaned)
  ) {
    hits.push('dynamic pg_get_functiondef replace() injecting proconfig SET on PROCEDURE');
  }

  // 3. CREATE [OR REPLACE] PROCEDURE with leading OR trailing proconfig SET + COMMIT/ROLLBACK
  for (const stmt of splitTopLevelStatements(cleaned)) {
    const headMatch =
      /^CREATE\s+(?:OR\s+REPLACE\s+)?PROCEDURE\s+((?:"[^"]+"|[a-z_][a-z0-9_]*)(?:\s*\.\s*(?:"[^"]+"|[a-z_][a-z0-9_]*))?)\s*\(/i.exec(
        stmt
      );
    if (!headMatch) continue;
    const procName = headMatch[1].replace(/\s+/g, '');
    const openParen = stmt.indexOf('(', headMatch.index);
    const closeParen = findBalancedParenEnd(stmt, openParen);
    if (closeParen < 0) continue;

    const afterParams = stmt.slice(closeParen + 1);
    const asMatch = /\bAS\b/i.exec(afterParams);
    if (!asMatch) continue;
    const beforeAs = afterParams.slice(0, asMatch.index);
    const lit = readSqlStringLiteral(afterParams, asMatch.index + asMatch[0].length);
    if (!lit) continue;
    const afterBody = afterParams.slice(lit.end);
    const bodyNoComments = stripSqlComments(lit.body);

    const hasProconfigSet = PROCONFIG_SET_RE.test(beforeAs) || PROCONFIG_SET_RE.test(afterBody);
    const hasTxControl = /\b(?:COMMIT|ROLLBACK)\b/i.test(bodyNoComments);
    if (hasProconfigSet && hasTxControl) {
      hits.push(`CREATE PROCEDURE ${procName} ... proconfig SET with COMMIT/ROLLBACK`);
    }
  }

  return [...new Set(hits)];
}

/**
 * PostgREST executes `pgrst.db_pre_request = smarter_private.fn_smarter_data_api_pre_request`
 * AFTER `SET LOCAL ROLE anon/authenticated`. Revoking USAGE on schema smarter_private
 * from PUBLIC, anon, or authenticated without restoring GRANT USAGE to BOTH anon and
 * authenticated breaks every browser API request with SQLSTATE 42501 (Dec 12-15 2026
 * outage: 20261212170359 caused 1,966+ live browser errors).
 */
export function findSmarterPrivateSchemaRevokeViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const stmts = splitTopLevelStatements(cleaned);
  let revoked = false;
  let restoredAnon = false;
  let restoredAuth = false;

  const revokeRe =
    /\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|USAGE)\s+ON\s+SCHEMA\s+"?smarter_private"?\s+FROM\s+([^;]+)/i;
  const grantRe =
    /\bGRANT\s+(?:ALL(?:\s+PRIVILEGES)?|USAGE)\s+ON\s+SCHEMA\s+"?smarter_private"?\s+TO\s+([^;]+)/i;

  for (const stmt of stmts) {
    const rm = revokeRe.exec(stmt);
    if (rm && /\b(?:PUBLIC|anon|authenticated)\b/i.test(rm[1])) {
      revoked = true;
      restoredAnon = false;
      restoredAuth = false;
      continue;
    }
    const gm = grantRe.exec(stmt);
    if (gm && revoked) {
      const roles = gm[1];
      if (/\b(?:PUBLIC|anon)\b/i.test(roles)) restoredAnon = true;
      if (/\b(?:PUBLIC|authenticated)\b/i.test(roles)) restoredAuth = true;
    }
  }

  if (revoked && (!restoredAnon || !restoredAuth)) {
    return [
      'REVOKE ON SCHEMA smarter_private without restoring GRANT USAGE TO anon, authenticated (breaks PostgREST db_pre_request with 42501)',
    ];
  }
  return [];
}

/**
 * Because PostgreSQL grants EXECUTE ON FUNCTIONS TO PUBLIC globally by default
 * (and per-schema ALTER DEFAULT PRIVILEGES cannot override that global default),
 * every new migration defining a routine in `smarter_private` (other than
 * `fn_smarter_data_api_pre_request`) must explicitly REVOKE EXECUTE/ALL FROM PUBLIC
 * in the same migration so restoring schema USAGE never exposes internal helpers.
 */
export function findSmarterPrivateFunctionPublicExecViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const stmts = splitTopLevelStatements(cleaned);
  const created = new Set();
  const revoked = new Set();

  const createRe =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+"?smarter_private"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?\s*\(/i;
  const revokeRe =
    /\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|EXECUTE)\s+ON\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+"?smarter_private"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?[^;]*\bFROM\b[^;]*\bPUBLIC\b/i;

  for (const stmt of stmts) {
    const cm = createRe.exec(stmt);
    if (cm) {
      const fn = cm[1].toLowerCase();
      if (fn !== 'fn_smarter_data_api_pre_request') created.add(fn);
    }
    const rm = revokeRe.exec(stmt);
    if (rm) {
      revoked.add(rm[1].toLowerCase());
    }
  }

  return [...created]
    .filter((fn) => !revoked.has(fn))
    .sort()
    .map((fn) => `CREATE FUNCTION/PROCEDURE smarter_private.${fn} without REVOKE ... FROM PUBLIC`);
}

/**
 * `public.tournament_players_public` must stay:
 *   1. Readable by `anon` (required by public tournament details/results & m3_cases.sql;
 *      20261215175600 accidentally dropped `anon` from its trailing GRANT).
 *   2. Free of top-level `UNION` / `UNION ALL` (20261215034900 broke PostgREST
 *      `profiles!user_id` FK inference with PGRST200 across TournamentDetails).
 */
export function findTournamentPlayersPublicViolations(sql) {
  const cleaned = stripSqlComments(sql);
  const stmts = splitTopLevelStatements(cleaned);
  const hits = [];
  let anonRevoked = false;
  let anonRestored = false;

  const revokeRe =
    /\bREVOKE\s+(?:ALL(?:\s+PRIVILEGES)?|SELECT)\s+ON\s+(?:TABLE\s+)?(?:public\s*\.\s*)?"?tournament_players_public"?\s+FROM\s+([^;]+)/i;
  const grantRe =
    /\bGRANT\s+(?:ALL(?:\s+PRIVILEGES)?|SELECT)\s+ON\s+(?:TABLE\s+)?(?:public\s*\.\s*)?"?tournament_players_public"?\s+TO\s+([^;]+)/i;
  const createViewRe =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:public\s*\.\s*)?"?tournament_players_public"?\b/i;

  for (const stmt of stmts) {
    if (createViewRe.test(stmt) && /\bUNION\b/i.test(stmt)) {
      hits.push(
        'CREATE VIEW public.tournament_players_public uses UNION (breaks PostgREST profiles!user_id FK inference with PGRST200)'
      );
    }
    const rm = revokeRe.exec(stmt);
    if (rm && /\b(?:PUBLIC|anon)\b/i.test(rm[1])) {
      anonRevoked = true;
      anonRestored = false;
      continue;
    }
    const gm = grantRe.exec(stmt);
    if (gm && anonRevoked && /\b(?:PUBLIC|anon)\b/i.test(gm[1])) {
      anonRestored = true;
    }
  }

  if (anonRevoked && !anonRestored) {
    hits.push('REVOKE ON public.tournament_players_public without restoring GRANT SELECT TO anon');
  }
  return [...new Set(hits)];
}

function main() {
  const rootDir = process.cwd();
  const { dryRun, houseRules, base, files: explicitFiles } = parseCliArgs(process.argv.slice(2));
  const files = explicitFiles ?? changedMigrationsAgainstBase(rootDir, base);
  let refused = false;
  const harness =
    houseRules && !explicitFiles && changesUnder(rootDir, base, 'scripts/ci') ? HARNESS_TESTS : [];

  if (!files.length) {
    console.log(`[new-migration-law-gate] no new/modified migrations against ${base}; skipping.`);
    if (harness.length && !runTests(rootDir, harness)) process.exit(1);
    return;
  }

  const dashViolations = [];
  const recordingManifest = loadManifest();
  const heavyProbeViolations = [];
  const cronJobDmlViolations = [];
  const procedureSearchPathViolations = [];
  const smarterPrivateRevokeViolations = [];
  const smarterPrivateFnPublicViolations = [];
  const tppViolations = [];
  const touchedFunctions = new Set();
  const migrations = [];
  for (const rel of files) {
    const abs = resolve(rootDir, rel);
    const sql = readFileSync(abs, 'utf8');
    migrations.push({ file: rel, sql });
    const bad = findBannedDashLines(sql);
    // A verified recording is the bytes production already ran: one changed character is a false record.
    if (bad.length && classifyMigration(rel, { manifest: recordingManifest }).state !== 'recorded')
      dashViolations.push({ file: rel, hits: bad });
    const heavy = findHeavyProbeViolations(sql);
    if (heavy.length) heavyProbeViolations.push({ file: rel, fns: heavy });
    const cronDml = findCronJobDirectDmlViolations(sql);
    if (cronDml.length) cronJobDmlViolations.push({ file: rel, hits: cronDml });
    const procSp = findProcedureSetSearchPathViolations(sql);
    if (procSp.length) procedureSearchPathViolations.push({ file: rel, hits: procSp });
    const spRevoke = findSmarterPrivateSchemaRevokeViolations(sql);
    if (spRevoke.length) smarterPrivateRevokeViolations.push({ file: rel, hits: spRevoke });
    const spFnPublic = findSmarterPrivateFunctionPublicExecViolations(sql);
    if (spFnPublic.length) smarterPrivateFnPublicViolations.push({ file: rel, hits: spFnPublic });
    const tpp = findTournamentPlayersPublicViolations(sql);
    if (tpp.length) tppViolations.push({ file: rel, hits: tpp });
    for (const fn of extractTouchedFunctions(sql)) touchedFunctions.add(fn);
  }

  if (cronJobDmlViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: direct DML/DDL on cron.job fails with 42501 (permission denied for table job) under the migration applier role:'
    );
    for (const v of cronJobDmlViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      '  Use cron.schedule(...), cron.alter_job(...), or cron.unschedule(...) instead of raw DML on cron.job.'
    );
    refused = true;
  }

  if (procedureSearchPathViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: PROCEDURE/ROUTINE proconfig SET breaks COMMIT/ROLLBACK procedures (ERROR: invalid transaction termination):'
    );
    for (const v of procedureSearchPathViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      "  Procedures with transaction control must use set_config('search_path', ..., true) inside each loop transaction, never proconfig SET."
    );
    refused = true;
  }

  if (smarterPrivateRevokeViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: revoking USAGE on schema smarter_private breaks PostgREST db_pre_request (42501) for every browser client:'
    );
    for (const v of smarterPrivateRevokeViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      '  Revoke privileges on individual objects inside smarter_private instead, and keep GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated.'
    );
    refused = true;
  }

  if (smarterPrivateFnPublicViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: new smarter_private function/procedure missing explicit REVOKE ... FROM PUBLIC:'
    );
    for (const v of smarterPrivateFnPublicViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    console.error(
      '  Add REVOKE ALL ON FUNCTION smarter_private.<name>(...) FROM PUBLIC, anon, authenticated; in the same migration.'
    );
    refused = true;
  }

  if (tppViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: public.tournament_players_public contract violation:'
    );
    for (const v of tppViolations) {
      console.error(`  ${v.file}: ${v.hits.join(', ')}`);
    }
    refused = true;
  }

  if (heavyProbeViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: migration invokes a heavy full-day report/watch function that times out inside the ordinary migration transaction budget:'
    );
    for (const v of heavyProbeViolations) {
      console.error(`  ${v.file}: ${v.fns.join(', ')}`);
    }
    console.error(
      '  Use "-- @probe-exempt: public.<fn> ..." with exact pre/post-image MD5 pins instead of executing it during migration install.'
    );
    refused = true;
  }

  if (dashViolations.length) {
    console.error(
      '[new-migration-law-gate] BLOCKED: banned em-dash/en-dash character in new migration:'
    );
    for (const v of dashViolations) {
      for (const h of v.hits) console.error(`  ${v.file}:${h.line}: ${h.text}`);
    }
    console.error('  Replace with plain ASCII hyphen "-" (or chr(8212) if genuinely required).');
    refused = true;
  }

  // A verified byte-exact recording (scripts/ci/recording-only.mjs) records SQL
  // production already ran; apply-recorded-migration.mjs never sends it, so the
  // install budget is not a question this branch can still answer for it.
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
    refused = true;
  }

  const lawTests = findReferencingLawTests(rootDir, [...touchedFunctions]);
  if (houseRules && !runTests(rootDir, [...HOUSE_RULE_TESTS, ...harness])) refused = true;
  if (refused) {
    console.error(
      '[new-migration-law-gate] Every reason is above. Repair them together, then ask again before you push: ' +
        'node scripts/ci/check-new-migration-law-invariants.mjs --house-rules --files <file>'
    );
    process.exit(1);
  }
  console.log(
    `[new-migration-law-gate] ${files.length} new migration(s) fit the install budget; ${touchedFunctions.size} object(s), ${lawTests.length} referencing law test(s).`
  );
  if (!lawTests.length || dryRun || houseRules) return;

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
