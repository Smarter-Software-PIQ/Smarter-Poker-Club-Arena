/**
 * LAW: Club BBJ switch eligibility has ONE SQL source of truth
 * (`public.fn_club_bbj_switch_allows_drop`), shared across
 * `fn_effective_bbj_drop`, `fn_rake_law_violations`, and
 * `fn_ca_remeasure_entity`; retired-club post-retirement switch flips never
 * zero historical drops; hand-time `cash_rake_policy->>'bbj_rake_enabled'`
 * snapshots override live club toggles; club retirement never mutates rake
 * rate/cap columns; and `ops/ownership.json` couples all BBJ-drop-law
 * functions under one claim.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestMigrationMatching } from './helpers/latestMigration';

const ROOT = process.cwd();
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const HARDENING_MIGRATION = join(
  MIGRATIONS_DIR,
  '20261229034500_bbj_switch_single_source_and_remeasure_clean.sql'
);

describe('retired club switch, single-source BBJ predicate, and remeasure hardening', () => {
  it('latest fn_club_bbj_switch_allows_drop enforces bbj_rake_enabled = false ONLY for non-retired clubs', () => {
    const { file, sql } = latestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_club_bbj_switch_allows_drop\s*\(/i,
      ROOT
    );
    expect(file >= '20261229034500').toBe(true);
    expect(sql).toMatch(/c\.bbj_rake_enabled,\s*c\.lifecycle_status/);
    expect(sql).toMatch(
      /IF\s+v_club_bbj\s+IS\s+FALSE\s+AND\s+COALESCE\(v_club_lifecycle,\s*''\)\s*<>\s*'retired'\s+THEN\s+RETURN\s+false;\s+END\s+IF;/is
    );
  });

  it('20261229034500 wires fn_effective_bbj_drop, fn_rake_law_violations, fn_ca_remeasure_entity, and remeasured_clean', () => {
    const sql = readFileSync(HARDENING_MIGRATION, 'utf8');
    expect(sql).toContain(
      'IF NOT public.fn_club_bbj_switch_allows_drop(p_club_id) THEN RETURN 0; END IF;'
    );
    expect(sql).toContain("cash_rake_policy ? ''bbj_rake_enabled''");
    expect(sql).toContain("''remeasured_clean'', true");
    expect(sql).toContain('-- @probe-for: public.fn_club_bbj_switch_allows_drop');
    expect(sql).toContain('-- @probe-for: public.fn_effective_bbj_drop');
    expect(sql).toContain('-- @probe-for: public.fn_rake_law_violations');
    expect(sql).toContain('-- @probe-for: public.fn_ca_remeasure_entity');
    expect(sql).toContain('-- @probe-for: public.fn_ca_escalate_reconcile_criticals');
  });

  it('ops/ownership.json couples all BBJ-drop-law functions under one claim', () => {
    const ownership = JSON.parse(readFileSync(join(ROOT, 'ops/ownership.json'), 'utf8'));
    const claim = ownership.claims['bbj-drop-law'];
    expect(claim).toBeDefined();
    expect(claim.functions).toEqual(
      expect.arrayContaining([
        'fn_club_bbj_switch_allows_drop',
        'fn_effective_bbj_drop',
        'fn_rake_law_violations',
        'fn_ca_remeasure_entity',
        'fn_rake_bbj_invariants',
      ])
    );
  });

  it('club retirement unwind functions never mutate default_rake_percent or rake_cap', () => {
    const { sql: welcomeUnwind } = latestMigrationMatching(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_unwind_unused_first_club_welcome_package\s*\(/i,
      ROOT
    );
    const { sql: cashUnwind } = latestMigrationMatching(/unwind_cash_fixture\s*\(/i, ROOT);
    for (const src of [welcomeUnwind, cashUnwind]) {
      expect(src).not.toMatch(/UPDATE\s+public\.clubs\s+SET[^;]*\bdefault_rake_percent\b/i);
      expect(src).not.toMatch(/UPDATE\s+public\.clubs\s+SET[^;]*\brake_cap\b/i);
    }
  });
});
