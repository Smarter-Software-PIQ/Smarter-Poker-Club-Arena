import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A blind level is published on every table of an event under the event's
 * exclusive settlement lane. If that write also signals every seated member,
 * a large field stops dealing at each level (Nightly 35K, 2026-12-22).
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const DEFINES =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_publish_member_record_context\(\)[\s\S]*?AS\s+(\$\w*\$)([\s\S]*?)\1/i;

function latestBody(): string {
  let body = '';
  for (const file of readdirSync(DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    if (!sql.includes('fn_publish_member_record_context')) continue;
    const match = DEFINES.exec(sql);
    if (match) body = match[2];
  }
  return body.replace(/--.*$/gm, '').replace(/\s+/g, ' ');
}

describe('LAW: a blind raise never refreshes every member', () => {
  const body = latestBody();

  it('returns before any signal when only a tournament table stakes text changed', () => {
    const guard = body.indexOf(
      'AND (NEW.tournament_id IS NOT NULL OR NEW.stakes IS NOT DISTINCT FROM OLD.stakes) THEN RETURN NULL'
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf('FROM public.table_seats'));
  });

  it('never compares stakes in the row test that guards every other change', () => {
    const row = /IF ROW\(NEW\.status[^)]*\)/.exec(body)?.[0] ?? '';
    expect(row).toContain('NEW.name');
    expect(row).toContain('NEW.is_deleted');
    expect(row).not.toContain('stakes');
  });
});
