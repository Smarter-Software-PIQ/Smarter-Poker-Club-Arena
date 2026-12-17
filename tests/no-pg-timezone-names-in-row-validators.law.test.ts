/**
 * LAW: public.fn_schedule_time_zone_is_known and row-level validators never
 * scan pg_catalog.pg_timezone_names.
 *
 * Registry: docs/laws.d/tests-no-pg-timezone-names-in-row-validators.md
 *
 * On 2026-12-08 (run 48077871133), evaluating public.fn_schedule_time_zone_is_known
 * across 135+ tournament_schedules CHECK rows exceeded the 12 s transaction_timeout
 * because querying pg_catalog.pg_timezone_names scans the OS timezone directory
 * (~90 ms per call). Migration 20261208074455 replaced it with an O(1) lookup via
 * pg_catalog.timezone(p_zone, ...). This law prevents any future migration from
 * reintroducing pg_timezone_names in fn_schedule_time_zone_is_known or in new
 * row-level CHECK / trigger validators.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const CUTOFF_MIGRATION = '20261208074455';

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '');
}

interface FunctionDefinition {
  migration: string;
  body: string;
}

/**
 * Find the latest CREATE [OR REPLACE] FUNCTION definition of `functionName`
 * by scanning migrations in reverse timestamp order with a fast substring check
 * before parsing the dollar-quoted body.
 */
function findLatestFunctionDefinition(
  migrations: string[],
  functionName: string
): FunctionDefinition | null {
  const escaped = functionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${escaped}\\s*\\(`,
    'gi'
  );

  for (let i = migrations.length - 1; i >= 0; i -= 1) {
    const file = migrations[i];
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    if (!sql.includes(functionName)) continue;

    let lastMatchInFile: FunctionDefinition | null = null;
    headerRe.lastIndex = 0;
    let headerMatch: RegExpExecArray | null;
    while ((headerMatch = headerRe.exec(sql)) !== null) {
      const afterHeader = sql.slice(headerMatch.index);
      const asMatch = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(afterHeader);
      if (!asMatch) continue;
      const tag = asMatch[1];
      const bodyStart = asMatch.index + asMatch[0].length;
      const bodyEnd = afterHeader.indexOf(tag, bodyStart);
      if (bodyEnd === -1) continue;
      lastMatchInFile = {
        migration: file,
        body: afterHeader.slice(bodyStart, bodyEnd),
      };
    }
    if (lastMatchInFile) return lastMatchInFile;
  }
  return null;
}

describe('row-level validators never scan pg_timezone_names', () => {
  const migrations = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  it('latest definition of public.fn_schedule_time_zone_is_known does not scan pg_timezone_names', () => {
    const latest = findLatestFunctionDefinition(
      migrations,
      'public.fn_schedule_time_zone_is_known'
    );
    expect(latest).not.toBeNull();

    const executableBody = stripSqlComments(latest!.body);

    expect(
      executableBody,
      `Latest definition of public.fn_schedule_time_zone_is_known (${latest!.migration}) must not scan pg_timezone_names`
    ).not.toMatch(/\bpg_timezone_names\b/i);

    expect(
      executableBody,
      `Latest definition of public.fn_schedule_time_zone_is_known (${latest!.migration}) must use O(1) pg_catalog.timezone(...) lookup`
    ).toMatch(/\bpg_catalog\.timezone\s*\(/i);
  });

  it('no migration from 20261208074455 onward introduces pg_timezone_names in a CHECK constraint or trigger function', () => {
    const postCutoff = migrations.filter((file) => file.slice(0, 14) >= CUTOFF_MIGRATION);
    // A byte-exact recording of a direct apply (scripts/ci/recorded-migrations.manifest.json)
    // cannot gain a line. Its trigger function passes only when a later migration is the
    // latest definition of that same function and that definition no longer scans the zone
    // directory, so production runs the O(1) body.
    const recorded = new Set<string>(
      JSON.parse(
        readFileSync(join(ROOT, 'scripts', 'ci', 'recorded-migrations.manifest.json'), 'utf8')
      ).recordings.map((r: { file: string }) => r.file.split('/').pop())
    );
    const replacedLater = (file: string, functionName: string) => {
      const latest = findLatestFunctionDefinition(migrations, functionName);
      return (
        latest !== null &&
        latest.migration > file &&
        !/\bpg_timezone_names\b/i.test(stripSqlComments(latest.body))
      );
    };
    const offenders: string[] = [];

    for (const file of postCutoff) {
      const raw = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      if (!/pg_timezone_names/i.test(raw)) continue;

      const stripped = stripSqlComments(raw);
      if (!/\bpg_timezone_names\b/i.test(stripped)) continue;

      if (/\bCHECK\s*\([^;]*?\bpg_timezone_names\b/i.test(stripped)) {
        offenders.push(`${file} (CHECK constraint references pg_timezone_names)`);
      }

      const fnHeaderRe =
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w."]+)\s*\([^)]*\)\s+RETURNS\s+trigger\b/gi;
      let fnMatch: RegExpExecArray | null;
      while ((fnMatch = fnHeaderRe.exec(stripped)) !== null) {
        const tail = stripped.slice(fnMatch.index);
        const asMatch = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(tail);
        if (!asMatch) continue;
        const tag = asMatch[1];
        const bodyStart = asMatch.index + asMatch[0].length;
        const bodyEnd = tail.indexOf(tag, bodyStart);
        if (bodyEnd === -1) continue;
        if (
          /\bpg_timezone_names\b/i.test(tail.slice(bodyStart, bodyEnd)) &&
          !(recorded.has(file) && replacedLater(file, fnMatch[1]))
        ) {
          offenders.push(`${file} (trigger function references pg_timezone_names)`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
