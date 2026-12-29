/**
 * LAW: A retired club's post-retirement bbj_rake_enabled = false switch must
 * NEVER retroactively zero public.fn_effective_bbj_drop or trigger false
 * bbj_over_spec / bbj_under_spec / bbj_club_switch_ignored drift incidents.
 *
 * Root cause (2026-12-29, incident 99cd9df0-67bd-4517-bcb3-0cad85546e74):
 * - 20261228145655 guarded fn_rake_law_violations' bbj_club_switch_ignored
 *   branch against retired clubs.
 * - 45 minutes later, 20261228154241 added clubs.bbj_rake_enabled = false => 0
 *   to public.fn_effective_bbj_drop without excluding lifecycle_status = 'retired'.
 * - When Cert RH 04306263 collected 0.06 BBJ while active and retired 3 minutes
 *   later, fn_effective_bbj_drop returned 0 and filed a critical 0.06 chip
 *   reporting_mismatch (bbj_over_spec).
 *
 * This law scans the latest migration defining fn_effective_bbj_drop so no
 * future migration can drop the retired-club guard while preserving active
 * club bbj_rake_enabled = false enforcement.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');

function latestMigrationMatching(pattern: RegExp): { file: string; sql: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    if (pattern.test(sql)) {
      return { file, sql };
    }
  }
  throw new Error(`No migration matched ${pattern}`);
}

describe('retired club switch does not zero fn_effective_bbj_drop', () => {
  it('latest fn_effective_bbj_drop enforces bbj_rake_enabled = false ONLY for non-retired clubs', () => {
    const { file, sql } = latestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_effective_bbj_drop\s*\(/i
    );
    expect(file >= '20261229013000').toBe(true);
    expect(sql).toMatch(/c\.bbj_rake_enabled,\s*c\.lifecycle_status/);
    expect(sql).toMatch(
      /IF\s+v_club_bbj\s+IS\s+FALSE\s+AND\s+COALESCE\(v_club_lifecycle,\s*''\)\s*<>\s*'retired'\s+THEN\s+RETURN\s+0;\s+END\s+IF;/i
    );
  });

  it('20261229013000 symmetrically guards fn_rake_law_violations bbj_under_spec for retired clubs', () => {
    const sql = readFileSync(
      join(
        MIGRATIONS_DIR,
        '20261229013000_retired_club_switch_does_not_zero_fn_effective_bbj_drop.sql'
      ),
      'utf8'
    );
    expect(sql).toContain("rc.lifecycle_status = ''retired''");
    expect(sql).toContain('-- @probe-for: public.fn_effective_bbj_drop');
    expect(sql).toContain('-- @probe-for: public.fn_rake_law_violations');
    expect(sql).toContain('99cd9df0-67bd-4517-bcb3-0cad85546e74');
    expect(sql).toContain('55b3a943-9f13-4e7a-a936-6d27fe9eabb8');
  });
});
