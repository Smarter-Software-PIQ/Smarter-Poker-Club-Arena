import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HEALTH_SQL } from '../../scripts/ops/db-perf-health-check.mjs';

const REPO_ROOT = resolve(__dirname, '../..');
const MIG_PATH = resolve(
  REPO_ROOT,
  'supabase/migrations/20261215175600_scope_hand_disposal_receipt_lookup_to_table_pk.sql'
);

describe('Wave 10: fn_ca_dispose_superseded_hand_submissions PK scoping and frozen-table SQL schema match', () => {
  it('scopes both hand_submission_disposals receipt_id lookups to table_id = p_table_id', () => {
    const sql = readFileSync(MIG_PATH, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    const matches =
      sql.match(/WHERE\s+table_id\s*=\s*p_table_id\s+AND\s+receipt_id\s*=\s*p_receipt_id/g) ?? [];
    expect(matches).toHaveLength(2);
    expect(sql).not.toMatch(/WHERE\s+receipt_id\s*=\s*p_receipt_id/);
  });

  it('db-perf-health-check.mjs omits nonexistent tables.is_paused and catches waiting frozen tables', () => {
    expect(HEALTH_SQL).not.toContain('t.is_paused');
    expect(HEALTH_SQL).toContain("t.status IN ('active', 'running', 'waiting')");
  });

  it('keeps public.tournament_players_public free of UNION ALL so PostgREST preserves profiles!user_id FK embed', () => {
    const sql = readFileSync(MIG_PATH, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(sql).toContain('CREATE OR REPLACE VIEW public.tournament_players_public');
    expect(sql).toContain('WITH (security_invoker = false)');
    expect(sql).not.toMatch(/\bUNION\b/i);
  });
});
