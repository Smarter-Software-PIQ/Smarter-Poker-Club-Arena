import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
const WAVE3_RLS_VERSION = '20261215063240';

type Migration = { file: string; sql: string };

function migrations(): Migration[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(DIR, file), 'utf8') }));
}

function latestFunctionMigration(
  files: Migration[],
  signature: string
): { file: string; sql: string; body: string } {
  const escaped = signature.replace('.', '\\.');
  const createRe = new RegExp(`create\\s+or\\s+replace\\s+function\\s+${escaped}\\s*\\(`, 'i');
  const hits = files.filter((m) => createRe.test(m.sql));
  expect(hits.length, `${signature} must be defined in migrations`).toBeGreaterThan(0);
  const latest = hits[hits.length - 1];
  const start = latest.sql.search(createRe);
  const rest = latest.sql.slice(start);
  const end = rest.indexOf('$function$;');
  expect(end, `${signature} in ${latest.file} must end with $function$;`).toBeGreaterThan(0);
  return { file: latest.file, sql: latest.sql, body: rest.slice(0, end) };
}

describe('agent_member_boundary RLS stays set-based (Wave 3 hardening)', () => {
  it('defines set-based helpers fn_viewer_all_scope_club_ids and fn_viewer_downline_member_keys with explicit grants', () => {
    const files = migrations();
    const allScope = latestFunctionMigration(files, 'public.fn_viewer_all_scope_club_ids');
    expect(allScope.body).toContain('auth.uid()');
    expect(allScope.body).toContain('fn_cashier_member_is_active');
    expect(allScope.sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_viewer_all_scope_club_ids\(\) FROM PUBLIC, anon/i
    );
    expect(allScope.sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_viewer_all_scope_club_ids\(\) TO authenticated, service_role/i
    );

    const downlineKeys = latestFunctionMigration(files, 'public.fn_viewer_downline_member_keys');
    expect(downlineKeys.body).toContain('WITH RECURSIVE');
    expect(downlineKeys.body).toContain('t.depth < 20');
    expect(downlineKeys.body).toContain('fn_cashier_member_is_active');
    expect(downlineKeys.sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_viewer_downline_member_keys\(\) FROM PUBLIC, anon/i
    );
    expect(downlineKeys.sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_viewer_downline_member_keys\(\) TO authenticated, service_role/i
    );
  });

  it('never regresses agent_member_boundary, cashier_downline_read, or agents_cashier_scoped_read to per-row fn_can_read_club_member_data', () => {
    const later = migrations().filter((m) => m.file.slice(0, 14) >= WAVE3_RLS_VERSION);
    expect(later.length).toBeGreaterThan(0);
    for (const mig of later) {
      const codeOnly = mig.sql.replace(/--[^\n]*/g, '');
      const touchesTargetPolicy =
        /(?:CREATE|ALTER)\s+POLICY\s+"?(?:agent_member_boundary|cashier_downline_read|agents_cashier_scoped_read)"?\s+ON\s+(?:public\.)?(?:club_members|agents|player_stats)\b/i.test(
          codeOnly
        );
      if (!touchesTargetPolicy) continue;
      expect(
        codeOnly,
        `${mig.file} must not revert club_members/agents/player_stats RLS to per-row fn_can_read_club_member_data`
      ).not.toMatch(/fn_can_read_club_member_data\s*\(/i);
      expect(
        codeOnly,
        `${mig.file} must keep set-based fn_viewer_downline_member_keys in rewritten policies`
      ).toContain('fn_viewer_downline_member_keys');
    }
  });
  it('the post-deploy cashier contract certifies the set-based policies, not the per-row probes they replaced', () => {
    // 2026-12-16: the contract still required fn_club_viewer_can_transact in both
    // policies after this migration installed, so every production run failed with
    // "club_members cashier_downline_read policy drift" on a correct database.
    const contract = readFileSync('scripts/verification-harness/cashier-release-contract.sql', 'utf8');
    const start = contract.indexOf(`WHERE version = '${WAVE3_RLS_VERSION}'`);
    expect(start, 'the contract must branch on the set-based migration').toBeGreaterThan(0);
    const end = contract.indexOf('  ELSE\n', start);
    expect(end).toBeGreaterThan(start);
    const installed = contract.slice(start, end);
    expect(installed).toContain("qual LIKE '%fn_viewer_downline_member_keys(%'");
    expect(installed).toContain("qual LIKE '%fn_viewer_all_scope_club_ids(%'");
    expect(installed.match(/qual NOT LIKE '%fn_club_viewer_can_transact\(%'/g)?.length).toBe(2);
    expect(installed).toContain("NOT has_function_privilege('anon', p.oid, 'EXECUTE')");
    expect(installed).not.toMatch(/qual LIKE '%fn_club_viewer_can_transact\(%'/);
  });
});
