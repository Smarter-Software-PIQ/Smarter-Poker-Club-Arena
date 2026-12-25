/**
 * LAW: HAND DISPOSAL RPC PREDICATES STAY PK-SCOPED (2026-12-15).
 *
 * `smarter_private.hand_submission_disposals` is a 47 GB (43M+ row) immutable
 * table whose primary key is `(table_id, hand_number)`. After dropping the
 * standalone 1.7 GB `hand_submission_disposals_receipt_idx`, any lookup filtering
 * `WHERE receipt_id = p_receipt_id` without `table_id = p_table_id` triggers a
 * 47 GB sequential scan and hits `statement_timeout`, blocking operator disposal
 * of dead retained hands.
 *
 * This law inspects the latest migration defining
 * `public.fn_ca_dispose_superseded_hand_submissions` and enforces that every
 * `receipt_id` lookup on `hand_submission_disposals` is scoped by `table_id = p_table_id`
 * and never uses dynamic `_hand_disposal_batch` temp tables.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

function findLatestFunctionBody(fnName: string): { file: string; body: string } | null {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const fnRe = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fnName}\\b[\\s\\S]*?\\$function\\$[\\s\\S]*?\\$function\\$`,
    'i'
  );
  let latest: { file: string; body: string } | null = null;
  for (const file of files) {
    const clean = stripSqlComments(readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8'));
    const match = clean.match(fnRe);
    if (match) {
      latest = { file, body: match[0] };
    }
  }
  return latest;
}

describe('hand disposal RPC predicates stay PK-scoped', () => {
  it('keeps fn_ca_dispose_superseded_hand_submissions receipt_id lookups scoped by table_id = p_table_id', () => {
    const latest = findLatestFunctionBody('fn_ca_dispose_superseded_hand_submissions');
    expect(latest).not.toBeNull();
    expect(
      latest!.body,
      `${latest!.file} must not filter hand_submission_disposals by receipt_id without table_id`
    ).not.toMatch(/WHERE\s+receipt_id\s*=\s*p_receipt_id/i);
    const pkScoped =
      latest!.body.match(
        /WHERE\s+table_id\s*=\s*p_table_id\s+AND\s+receipt_id\s*=\s*p_receipt_id/gi
      ) ?? [];
    expect(pkScoped.length).toBeGreaterThanOrEqual(2);
    expect(latest!.body).not.toMatch(/CREATE\s+TEMP\s+TABLE\b/i);
  });
});
