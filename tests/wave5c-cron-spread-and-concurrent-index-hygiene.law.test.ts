import { completedOneTimeJob } from './helpers/cronRosterSupersession';
/**
 * LAW: WAVE 5C CRON SPREAD, ROSTER SYNC, AND CONCURRENT INDEX HYGIENE (2026-12-16)
 *
 * Registry: docs/laws.d/tests-wave5c-cron-spread-and-concurrent-index-hygiene.md
 *
 * Guards four production-capacity invariants learned on Supabase 2XL:
 *   1. All 9 heavy hourly audit jobs stay spaced strictly > 2 minutes apart on
 *      the circular 60-minute clock in docs/attestation/cron-roster.tsv.
 *   2. No single minute in docs/attestation/cron-roster.tsv exceeds its hourly/
 *      30m/15m/10m concurrency ceiling (hourly+30m <= 5, explicit-minute
 *      combined <= 7, and all combined <= 15 on :00/:30, <= 10 on :15,
 *      <= 8 on :20/:45, <= 7 on every other minute).
 *   3. Every migration >= 20261216060000 that alters or schedules a pg_cron job
 *      via cron.alter_job(...) (named or positional, direct or multi-column VALUES)
 *      or cron.schedule(...) keeps docs/attestation/cron-roster.tsv synchronized
 *      with the latest schedule for every touched job.
 *   4. Every migration >= 20261216060000 that creates a concurrent index
 *      (CREATE INDEX CONCURRENTLY IF NOT EXISTS <idx>) verifies indisvalid for
 *      every <idx> inside BEGIN; ... COMMIT; and names every <idx> in
 *      -- @live-proof:, and NEVER issues a blocking non-concurrent CREATE INDEX
 *      on hot production tables (public or smarter_private).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { classifyMigration } from '../scripts/ci/recording-only.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const ROSTER_PATH = join(ROOT, 'docs', 'attestation', 'cron-roster.tsv');

export const ENFORCE_FROM_VERSION = '20261216060000';

export const HEAVY_HOURLY_AUDITS = [
  'ca-ratchet-watch-hourly',
  'union-integrity-sweep',
  'ca-escrow-shadow-hourly',
  'rake-bbj-invariant-audit-hourly',
  'rake-law-adherence-hourly',
  'ca-conservation-sweep-hourly',
  'ca-horse-exposure-watch-hourly',
  'spin_unpaid_check',
  'refresh-player-stats-hourly',
] as const;

export const HOT_PRODUCTION_TABLES = new Set([
  'tables',
  'hand_history',
  'cash_game_waitlist',
  'operational_alert_events',
  'cron_execution_log',
  'venue_live_tables',
  'chip_ledger',
  'table_seats',
  'tournament_players',
  'tournaments',
  'club_members',
  'profiles',
  'ca_hand_facts',
  'ca_hand_player_stat',
  'hand_atomic_commits',
  'smarter_private.f06_attempts',
  'smarter_private.hand_submissions',
]);

function stripSqlComments(sql: string): string {
  const s = String(sql);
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
        if (s[i] === "'" && s[i + 1] === "'") {
          out += s[i + 1];
          i += 2;
          continue;
        }
        if (s[i++] === "'") break;
      }
      continue;
    }
    if (s[i] === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        if (end !== -1) {
          out += s.slice(i, end + tag.length);
          i = end + tag.length;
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

function loadRosterMap(): Map<string, string> {
  const raw = readFileSync(ROSTER_PATH, 'utf8');
  const map = new Map<string, string>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [name, schedule] = trimmed.split('\t');
    if (name && schedule) map.set(name.trim(), schedule.trim());
  }
  return map;
}

function circularMinuteDistance(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 60 - diff);
}

function expandCronMinuteField(field: string): number[] {
  const mins = new Set<number>();
  for (const part of field.split(',')) {
    const stepMatch = /^(.+)\/(\d+)$/.exec(part.trim());
    const rangeStr = stepMatch ? stepMatch[1] : part.trim();
    const step = stepMatch ? Number(stepMatch[2]) : 1;
    let start = 0;
    let end = 59;
    if (rangeStr !== '*') {
      if (rangeStr.includes('-')) {
        const [a, b] = rangeStr.split('-').map(Number);
        start = a;
        end = b;
      } else {
        start = end = Number(rangeStr);
      }
    }
    for (let m = start; m <= end; m += step) {
      if (m >= 0 && m <= 59) mins.add(m);
    }
  }
  return [...mins].sort((a, b) => a - b);
}

function isCronScheduleLiteral(value: string): boolean {
  const s = value.trim();
  if (/^(?:[1-9]|[1-5][0-9]) seconds$/.test(s)) return true;
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((p) => /^[\d*,\-/]+$/.test(p));
}

/** Read a balanced parenthesised call starting at `openParenIdx` (respecting quotes). */
function readBalancedParens(
  src: string,
  openParenIdx: number
): { text: string; end: number } | null {
  if (src[openParenIdx] !== '(') return null;
  let depth = 0;
  let i = openParenIdx;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'") {
      i += 1;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (src[i++] === "'") break;
      }
      continue;
    }
    if (ch === '$') {
      const tagM = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i));
      if (tagM) {
        const end = src.indexOf(tagM[0], i + tagM[0].length);
        if (end !== -1) {
          i = end + tagM[0].length;
          continue;
        }
      }
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return { text: src.slice(openParenIdx + 1, i), end: i + 1 };
      }
    }
    i += 1;
  }
  return null;
}

/** Split top-level comma-separated SQL arguments (ignoring commas inside quotes/parens). */
function splitSqlArgs(argList: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < argList.length) {
    const ch = argList[i];
    if (ch === "'") {
      i += 1;
      while (i < argList.length) {
        if (argList[i] === "'" && argList[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (argList[i++] === "'") break;
      }
      continue;
    }
    if (ch === '$') {
      const tagM = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(argList.slice(i));
      if (tagM) {
        const end = argList.indexOf(tagM[0], i + tagM[0].length);
        if (end !== -1) {
          i = end + tagM[0].length;
          continue;
        }
      }
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === ',' && depth === 0) {
      args.push(argList.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }
  const tail = argList.slice(start).trim();
  if (tail) args.push(tail);
  return args;
}

function unquoteSqlLiteral(expr: string): string | null {
  const m = /^'((?:[^']|'')*)'(?:\s*::\s*[a-z_][a-z0-9_\s]*)?$/i.exec(expr.trim());
  return m ? m[1].replace(/''/g, "'") : null;
}

/**
 * Extract (jobname, schedule) pairs altered or scheduled via:
 *   - cron.alter_job(..., schedule := ... / schedule => ...)
 *   - positional cron.alter_job(job_id, '<schedule>' [, ...])
 *   - 2-column and multi-column VALUES (...) loops feeding cron.alter_job(...)
 *   - cron.schedule(...) / cron.schedule_in_database(...) (positional or named)
 */
export function extractAlteredCronSchedules(
  sql: string
): Array<{ jobname: string; schedule: string }> {
  const clean = stripSqlComments(sql);
  if (!/\bcron\.(?:alter_job|schedule(?:_in_database)?)\s*\(/i.test(clean)) return [];

  const found: Array<{ jobname: string; schedule: string }> = [];
  const seen = new Set<string>();
  const add = (jobname: string, schedule: string) => {
    const key = `${jobname}\t${schedule}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ jobname, schedule });
    }
  };

  // Pattern 1: VALUES (...) blocks (2 or more columns) inside a loop calling cron.alter_job(...)
  const valuesStartRe = /\bVALUES\s*\(/gi;
  for (const vm of clean.matchAll(valuesStartRe)) {
    const rows: string[][] = [];
    let pos = (vm.index ?? 0) + vm[0].length - 1;
    while (pos < clean.length) {
      while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
      if (clean[pos] !== '(') break;
      const tup = readBalancedParens(clean, pos);
      if (!tup) break;
      rows.push(splitSqlArgs(tup.text));
      pos = tup.end;
      while (pos < clean.length && /\s/.test(clean[pos])) pos += 1;
      if (clean[pos] === ',') {
        pos += 1;
        continue;
      }
      break;
    }
    if (rows.length === 0) continue;

    // Structurally read up to END LOOP; (or enclosing statement semicolon) without a fixed window.
    const rest = clean.slice(pos);
    const loopEnd = /\bEND\s+LOOP\s*;/i.exec(rest);
    const scope = loopEnd ? rest.slice(0, loopEnd.index + loopEnd[0].length) : rest;

    // Locate the first cron.alter_job(...) call inside this loop scope.
    const alterCallM = /\bcron\.alter_job\s*\(/i.exec(scope);
    if (!alterCallM) continue;
    const alterArgs = readBalancedParens(scope, alterCallM.index + alterCallM[0].length - 1);
    if (!alterArgs) continue;
    const parsedAlterArgs = splitSqlArgs(alterArgs.text);

    // Optional column alias list: `AS t(jobname, old_schedule, new_schedule)`
    const aliasM = /^\s*\)?\s*AS\s+[a-z_][a-z0-9_]*\s*\(([^)]+)\)/i.exec(scope);
    const colNames = aliasM
      ? aliasM[1].split(',').map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase())
      : [];

    // Determine which VALUES column feeds schedule (named `schedule := ...` or positional 2nd arg).
    let schedExpr: string | null = null;
    for (const arg of parsedAlterArgs) {
      const named = /^schedule\s*(?::=|=>)\s*([\s\S]+)$/i.exec(arg);
      if (named) {
        schedExpr = named[1].trim();
        break;
      }
    }
    if (
      !schedExpr &&
      parsedAlterArgs.length >= 2 &&
      !/^[a-z_][a-z0-9_]*\s*(?::=|=>)/i.test(parsedAlterArgs[1])
    ) {
      schedExpr = parsedAlterArgs[1].trim();
    }
    if (!schedExpr) continue;

    let schedColIdx = -1;
    const schedFieldM = /\.([a-z_][a-z0-9_]*)$/i.exec(schedExpr);
    if (schedFieldM && colNames.length > 0) {
      schedColIdx = colNames.indexOf(schedFieldM[1].toLowerCase());
    }

    let jobColIdx = 0;
    const jobWhereM = /\bjobname\s*=\s*[a-z_][a-z0-9_]*\.([a-z_][a-z0-9_]*)/i.exec(scope);
    if (jobWhereM && colNames.length > 0) {
      const idx = colNames.indexOf(jobWhereM[1].toLowerCase());
      if (idx >= 0) jobColIdx = idx;
    }

    for (const row of rows) {
      const jobLit = row[jobColIdx] !== undefined ? unquoteSqlLiteral(row[jobColIdx]) : null;
      if (!jobLit) continue;

      let schedLit: string | null = null;
      if (schedColIdx >= 0 && row[schedColIdx] !== undefined) {
        schedLit = unquoteSqlLiteral(row[schedColIdx]);
      } else if (row.length === 2) {
        schedLit = unquoteSqlLiteral(row[1]);
      } else {
        // Fallback when no alias matched: pick the last schedule-shaped literal in the row.
        for (let c = row.length - 1; c >= 0; c -= 1) {
          if (c === jobColIdx) continue;
          const lit = unquoteSqlLiteral(row[c]);
          if (lit && isCronScheduleLiteral(lit)) {
            schedLit = lit;
            break;
          }
        }
      }

      if (schedLit && isCronScheduleLiteral(schedLit)) {
        add(jobLit, schedLit);
      }
    }
  }

  // Pattern 2: Direct cron.alter_job(...) calls (named schedule := / => OR positional 2nd arg)
  const alterRe = /\bcron\.alter_job\s*\(/gi;
  for (const am of clean.matchAll(alterRe)) {
    const callStart = am.index ?? 0;
    const paren = readBalancedParens(clean, callStart + am[0].length - 1);
    if (!paren) continue;
    const args = splitSqlArgs(paren.text);
    if (args.length < 2) continue;

    let schedLit: string | null = null;
    for (const arg of args) {
      const named = /^schedule\s*(?::=|=>)\s*([\s\S]+)$/i.exec(arg);
      if (named) {
        schedLit = unquoteSqlLiteral(named[1]);
        break;
      }
    }
    if (!schedLit && !/^[a-z_][a-z0-9_]*\s*(?::=|=>)/i.test(args[1])) {
      schedLit = unquoteSqlLiteral(args[1]);
    }
    if (!schedLit || !isCronScheduleLiteral(schedLit)) continue;

    // Look for jobname inside the first argument subquery first, otherwise the nearest
    // preceding SELECT ... WHERE jobname = '...' in the same statement/DO block.
    const inlineJobM = /\bjobname\s*=\s*'([^']+)'/i.exec(args[0]);
    if (inlineJobM) {
      add(inlineJobM[1], schedLit);
      continue;
    }

    const beforeCall = clean.slice(0, callStart);
    const lastBlockStart = Math.max(
      beforeCall.lastIndexOf('BEGIN'),
      beforeCall.lastIndexOf('DO '),
      beforeCall.lastIndexOf('DO\n'),
      0
    );
    const precedingScope = beforeCall.slice(lastBlockStart);
    const jobMatches = [...precedingScope.matchAll(/\bjobname\s*=\s*'([^']+)'/gi)];
    if (jobMatches.length > 0) {
      add(jobMatches[jobMatches.length - 1][1], schedLit);
    }
  }

  // Pattern 3: cron.schedule(...) / cron.schedule_in_database(...) (positional or named)
  const schedRe = /\bcron\.schedule(?:_in_database)?\s*\(/gi;
  for (const sm of clean.matchAll(schedRe)) {
    const callStart = sm.index ?? 0;
    const paren = readBalancedParens(clean, callStart + sm[0].length - 1);
    if (!paren) continue;
    const args = splitSqlArgs(paren.text);
    if (args.length < 2) continue;

    let jobLit: string | null = null;
    let schedLit: string | null = null;
    for (const arg of args) {
      const namedJob = /^job_name\s*(?::=|=>)\s*([\s\S]+)$/i.exec(arg);
      if (namedJob) jobLit = unquoteSqlLiteral(namedJob[1]);
      const namedSched = /^schedule\s*(?::=|=>)\s*([\s\S]+)$/i.exec(arg);
      if (namedSched) schedLit = unquoteSqlLiteral(namedSched[1]);
    }
    if (!jobLit && !/^[a-z_][a-z0-9_]*\s*(?::=|=>)/i.test(args[0])) {
      jobLit = unquoteSqlLiteral(args[0]);
    }
    if (!schedLit && !/^[a-z_][a-z0-9_]*\s*(?::=|=>)/i.test(args[1])) {
      schedLit = unquoteSqlLiteral(args[1]);
    }
    if (jobLit && schedLit && isCronScheduleLiteral(schedLit)) {
      add(jobLit, schedLit);
    }
  }

  return found;
}

/**
 * Find any non-concurrent CREATE [UNIQUE] INDEX statements targeting hot
 * production tables (excluding comments and string literals), across both
 * public and smarter_private schemas.
 */
export function findNonConcurrentHotTableIndexes(sql: string): string[] {
  const clean = stripSqlComments(sql);
  // Blank single-quoted string literals so SQL snippets inside strings are ignored.
  const noStrings = clean.replace(/'(?:[^']|'')*'/g, "''");
  const hits: string[] = [];
  const re =
    /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"[^"]+"|[a-z_][a-z0-9_]*)\s+)?ON\s+(?:ONLY\s+)?(?:(?:"?(public|smarter_private)"?)\s*\.\s*)?"?([a-z_][a-z0-9_]*)"?/gi;
  for (const m of noStrings.matchAll(re)) {
    const schema = (m[1] ?? 'public').toLowerCase();
    const table = m[2].toLowerCase();
    const qualified = `${schema}.${table}`;
    if (
      HOT_PRODUCTION_TABLES.has(qualified) ||
      (schema === 'public' && HOT_PRODUCTION_TABLES.has(table))
    ) {
      hits.push(
        `${m[0].replace(/\s+/g, ' ').trim()} (hot table ${qualified} requires CONCURRENTLY)`
      );
    }
  }
  return hits;
}

/**
 * Validate concurrent index hygiene for a migration:
 *   - Every pre-BEGIN CREATE INDEX CONCURRENTLY IF NOT EXISTS <idx> is verified
 *     with indisvalid inside the BEGIN; ... COMMIT; transaction body.
 *   - Every <idx> is referenced in the migration's -- @live-proof: line(s).
 *   - No non-concurrent CREATE INDEX targets a hot production table.
 */
export function findConcurrentIndexHygieneViolations(sql: string): string[] {
  const violations: string[] = [];

  for (const hit of findNonConcurrentHotTableIndexes(sql)) {
    violations.push(hit);
  }

  const shape = splitConcurrentPreamble(sql);
  if (!shape.ok) {
    violations.push(`invalid concurrent preamble / transaction shape: ${shape.reason}`);
    return violations;
  }

  if (shape.indexes.length > 0) {
    const bodyClean = stripSqlComments(shape.body);
    const hasIndisvalid = /\bindisvalid\b/i.test(bodyClean);
    const proofs = declaredProofs(sql);
    const joinedProofs = proofs.join('\n');

    if (!hasIndisvalid) {
      violations.push(
        'concurrent index preamble present without indisvalid check inside BEGIN; ... COMMIT;'
      );
    }
    if (proofs.length === 0) {
      violations.push('concurrent index preamble present without -- @live-proof: declaration');
    }

    for (const idx of shape.indexes) {
      if (!bodyClean.includes(idx.name)) {
        violations.push(`concurrent index ${idx.name} is not asserted inside BEGIN; ... COMMIT;`);
      }
      if (!joinedProofs.includes(idx.name)) {
        violations.push(`concurrent index ${idx.name} is missing from -- @live-proof:`);
      }
    }

    for (const proof of proofs) {
      if (!proofIsRunnable(proof)) {
        violations.push(`-- @live-proof: expression is not runnable SQL: ${proof.trim()}`);
      }
    }
  }

  return violations;
}

describe('LAW: Wave 5C cron spread, roster sync, and concurrent index hygiene', () => {
  it('spaces all 9 heavy hourly audit jobs strictly > 2 minutes apart on the 60-minute clock', () => {
    const roster = loadRosterMap();
    const entries: Array<{ name: string; minute: number }> = [];

    for (const name of HEAVY_HOURLY_AUDITS) {
      const sched = roster.get(name);
      expect(sched, `missing heavy hourly audit ${name} in cron-roster.tsv`).toBeDefined();
      const fields = sched!.split(/\s+/);
      expect(
        fields.length === 5 && /^\d+$/.test(fields[0]) && fields[1] === '*',
        `${name} must stay an hourly '<min> * * * *' job, got '${sched}'`
      ).toBe(true);
      entries.push({ name, minute: Number(fields[0]) });
    }

    const collisions: string[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const dist = circularMinuteDistance(entries[i].minute, entries[j].minute);
        if (dist <= 2) {
          collisions.push(
            `${entries[i].name}@:${String(entries[i].minute).padStart(2, '0')} <-> ` +
              `${entries[j].name}@:${String(entries[j].minute).padStart(2, '0')} (gap ${dist}m)`
          );
        }
      }
    }
    expect(collisions, 'heavy hourly audits must be > 2 minutes apart').toEqual([]);
  });

  it('bounds combined hourly/30m/15m/10m concurrency on every minute of cron-roster.tsv', () => {
    const roster = loadRosterMap();
    const hourly30ByMin = new Map<number, string[]>();
    const explicitCombinedByMin = new Map<number, string[]>();
    const allCombinedByMin = new Map<number, string[]>();

    for (const [name, sched] of roster.entries()) {
      const fields = sched.split(/\s+/);
      if (fields.length !== 5 || fields[1] !== '*') continue;
      const mins = expandCronMinuteField(fields[0]);
      // Only hourly (1), 30m (2), 15m (4), 10m (6) cadences
      if (![1, 2, 4, 6].includes(mins.length)) continue;

      const isStepZero = fields[0].startsWith('*/');
      for (const m of mins) {
        const allList = allCombinedByMin.get(m) ?? [];
        allList.push(`${name}(${fields[0]})`);
        allCombinedByMin.set(m, allList);

        if (!isStepZero) {
          const expList = explicitCombinedByMin.get(m) ?? [];
          expList.push(`${name}(${fields[0]})`);
          explicitCombinedByMin.set(m, expList);
        }

        if (mins.length <= 2) {
          const h30List = hourly30ByMin.get(m) ?? [];
          h30List.push(`${name}(${fields[0]})`);
          hourly30ByMin.set(m, h30List);
        }
      }
    }

    const hourly30Over: string[] = [];
    const explicitOver: string[] = [];
    const allOver: string[] = [];

    for (let m = 0; m < 60; m += 1) {
      const h30 = hourly30ByMin.get(m) ?? [];
      if (h30.length > 5) {
        hourly30Over.push(`:${String(m).padStart(2, '0')} (${h30.length}): ${h30.join(', ')}`);
      }

      const exp = explicitCombinedByMin.get(m) ?? [];
      if (exp.length > 7) {
        explicitOver.push(`:${String(m).padStart(2, '0')} (${exp.length}): ${exp.join(', ')}`);
      }

      const all = allCombinedByMin.get(m) ?? [];
      const legacyCap = m === 0 || m === 30 ? 15 : m === 15 ? 10 : m === 20 || m === 45 ? 8 : 7;
      if (all.length > legacyCap) {
        allOver.push(
          `:${String(m).padStart(2, '0')} (${all.length} > ${legacyCap}): ${all.join(', ')}`
        );
      }
    }

    expect(hourly30Over, 'hourly+30m jobs per minute must stay <= 5').toEqual([]);
    expect(explicitOver, 'explicit hourly/30m/15m/10m jobs per minute must stay <= 7').toEqual([]);
    expect(allOver, 'combined hourly/30m/15m/10m jobs per minute exceeded cap').toEqual([]);
  });

  it('catches cron.alter_job schedule drift, missing indisvalid checks, missing live-proof names, and blocking hot-table indexes', () => {
    const sampleValuesSql = `
      BEGIN;
      DO $stagger$
      BEGIN
        FOR v_pair IN SELECT * FROM (VALUES ('job-alpha', '14 * * * *'), ('job-beta', '22,52 * * * *')) AS t(jobname, new_schedule)
        LOOP
          PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
        END LOOP;
      END $stagger$;
      COMMIT;
    `;
    expect(extractAlteredCronSchedules(sampleValuesSql)).toEqual([
      { jobname: 'job-alpha', schedule: '14 * * * *' },
      { jobname: 'job-beta', schedule: '22,52 * * * *' },
    ]);

    const sampleDirectSql = `
      BEGIN;
      DO $$
      BEGIN
        SELECT jobid INTO v_id FROM cron.job WHERE jobname = 'job-gamma' LIMIT 1;
        PERFORM cron.alter_job(v_id, schedule := '48 * * * *');
      END $$;
      COMMIT;
    `;
    expect(extractAlteredCronSchedules(sampleDirectSql)).toEqual([
      { jobname: 'job-gamma', schedule: '48 * * * *' },
    ]);

    const samplePositionalSql = `
      BEGIN;
      DO $$
      BEGIN
        SELECT jobid INTO v_id FROM cron.job WHERE jobname = 'job-positional' LIMIT 1;
        PERFORM cron.alter_job(v_id, '29 * * * *');
      END $$;
      COMMIT;
    `;
    expect(extractAlteredCronSchedules(samplePositionalSql)).toEqual([
      { jobname: 'job-positional', schedule: '29 * * * *' },
    ]);

    const sampleMultiColValuesSql = `
      BEGIN;
      DO $$
      BEGIN
        FOR r IN SELECT * FROM (VALUES
          ('job-multi-a', '6 * * * *', '9 * * * *'),
          ('job-multi-b', '11,41 * * * *', '24,54 * * * *')
        ) AS t(jobname, old_schedule, new_schedule)
        LOOP
          SELECT jobid INTO v_id FROM cron.job WHERE jobname = r.jobname;
          PERFORM cron.alter_job(v_id, r.new_schedule);
        END LOOP;
      END $$;
      COMMIT;
    `;
    expect(extractAlteredCronSchedules(sampleMultiColValuesSql)).toEqual([
      { jobname: 'job-multi-a', schedule: '9 * * * *' },
      { jobname: 'job-multi-b', schedule: '24,54 * * * *' },
    ]);

    const sampleScheduleSql = `
      BEGIN;
      SELECT cron.schedule('job-scheduled-pos', '14 * * * *', $$SELECT 1$$);
      SELECT cron.schedule(job_name => 'job-scheduled-named', schedule => '33 * * * *', command => $$SELECT 1$$);
      COMMIT;
    `;
    expect(extractAlteredCronSchedules(sampleScheduleSql)).toEqual([
      { jobname: 'job-scheduled-pos', schedule: '14 * * * *' },
      { jobname: 'job-scheduled-named', schedule: '33 * * * *' },
    ]);

    const blockingHotIndex = `
      BEGIN;
      CREATE INDEX idx_bad_blocking ON public.hand_history (created_at);
      CREATE INDEX idx_bad_members ON public.club_members (club_id);
      CREATE INDEX idx_bad_f06 ON smarter_private.f06_attempts (destination_table_id);
      CREATE INDEX idx_bad_subs ON smarter_private.hand_submissions (table_id);
      COMMIT;
    `;
    expect(findNonConcurrentHotTableIndexes(blockingHotIndex)).toHaveLength(4);

    const missingValidationSql = [
      '-- @live-proof: (SELECT 1) = 1',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_demo_a ON public.tables (id);',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');
    const missingViolations = findConcurrentIndexHygieneViolations(missingValidationSql);
    expect(missingViolations.some((v) => v.includes('indisvalid'))).toBe(true);
    expect(missingViolations.some((v) => v.includes('idx_demo_a') && v.includes('BEGIN'))).toBe(
      true
    );
    expect(
      missingViolations.some((v) => v.includes('idx_demo_a') && v.includes('@live-proof'))
    ).toBe(true);
  });

  it('every migration >= 20261216060000 keeps cron.alter_job schedules synced with cron-roster.tsv and enforces concurrent index hygiene', () => {
    if (!existsSync(MIGRATIONS_DIR)) return;
    const roster = loadRosterMap();
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) >= ENFORCE_FROM_VERSION)
      .sort();

    expect(
      files.length,
      'at least one Wave 5C migration >= 20261216060000 must exist'
    ).toBeGreaterThan(0);

    const latestAlteredSchedule = new Map<string, { schedule: string; file: string }>();
    const indexViolations: string[] = [];

    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      for (const { jobname, schedule } of extractAlteredCronSchedules(sql)) {
        if (completedOneTimeJob(file, jobname, sql)) latestAlteredSchedule.delete(jobname);
        else latestAlteredSchedule.set(jobname, { schedule, file });
      }
      // A newer migration that unschedules a job retires its altered schedule too,
      // even when the same migration schedules a replacement multiplexer job.
      const executable = sql.replace(/--[^\n]*/g, '');
      if (/\bcron\.unschedule\s*\(/.test(executable)) {
        for (const jobname of [...latestAlteredSchedule.keys()]) {
          const escaped = jobname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (
            new RegExp(`cron\\.unschedule\\s*\\(\\s*'${escaped}'`, 'i').test(executable) ||
            (new RegExp(`'${escaped}'`).test(executable) &&
              !/\bcron\.schedule\s*\(/.test(executable)) ||
            new RegExp(
              `FOREACH\\s+\\w+\\s+IN\\s+ARRAY\\s+ARRAY\\[[\\s\\S]*?'${escaped}'`,
              'i'
            ).test(executable)
          ) {
            latestAlteredSchedule.delete(jobname);
          }
        }
      }
      // A VERIFIED RECORDING KEEPS PRODUCTION'S SHAPE. A row in
      // scripts/ci/recorded-migrations.manifest.json whose file hashes to what
      // production ran (recording-only.mjs, manifestMatched) is that SQL byte for
      // byte, and it may carry no BEGIN; ... COMMIT;: wrapping it would make it a
      // different migration. apply-recorded-migration.mjs already answers such a
      // file from the history and sends nothing, so only its transaction shape is
      // excused here. Every other hygiene rule, including a non-concurrent index
      // on a hot table, still applies to it.
      const verifiedRecording =
        classifyMigration(`supabase/migrations/${file}`, { repo: ROOT }).manifestMatched === true;
      for (const v of findConcurrentIndexHygieneViolations(sql)) {
        if (verifiedRecording && v.startsWith('invalid concurrent preamble / transaction shape:'))
          continue;
        indexViolations.push(`${file}: ${v}`);
      }
    }

    const rosterDrift: string[] = [];
    for (const [jobname, { schedule, file }] of latestAlteredSchedule.entries()) {
      const pinned = roster.get(jobname);
      if (pinned !== schedule) {
        rosterDrift.push(
          `${file}: altered '${jobname}' to '${schedule}', but cron-roster.tsv holds '${pinned ?? '<missing>'}'`
        );
      }
    }

    expect(
      latestAlteredSchedule.size,
      'Wave 5C cron.alter_job migrations must be parsed'
    ).toBeGreaterThanOrEqual(5);
    expect(
      rosterDrift,
      'cron.alter_job schedules must match docs/attestation/cron-roster.tsv'
    ).toEqual([]);
    expect(indexViolations, 'concurrent index hygiene violations').toEqual([]);
  });

  it('keeps both tournament hand_history opener export queries materialized and indexed without reading hole cards', () => {
    const exportPaths = [
      'server/scripts/holdem-tournament-opener-fold-to-jam-fit/opener-fold-to-jam-export.sql',
      'server/scripts/holdem-tournament-opener-reraise-fit/opener-reraise-export.sql',
    ];
    for (const rel of exportPaths) {
      const sql = readFileSync(join(ROOT, rel), 'utf8');
      expect(sql, `${rel} must materialize CTE h`).toMatch(/\bwith\s+h\s+as\s+materialized\s*\(/i);
      expect(sql, `${rel} must prefer horse_exploit_dealt_count before JSONB players`).toContain(
        'coalesce(horse_exploit_dealt_count, jsonb_array_length(players)) >= 3'
      );
      expect(sql, `${rel} must never read hole_cards`).not.toMatch(/\bhole_cards\b/i);
    }
  });
});
