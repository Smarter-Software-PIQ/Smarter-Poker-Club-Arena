/**
 * LAW - A ROSTER READS THE VIEWER'S CASHIER SCOPE ONCE
 *
 * Player Management (ca_club_members_page -> ca_club_roster_rows) and its
 * summary counts (ca_club_members_summary) asked fn_club_cashier_scope once
 * per member row. It is a STABLE SECURITY DEFINER function with its own
 * search_path, so PostgreSQL never inlines or folds it: about 145 ms for a
 * 500-member club on every page. Agents also paid fn_can_read_club_member_data
 * per member (a second scope call and an upward walk of the agent chain), about
 * 650 ms for a KINGS CLUB agent who sees two rows. The member filter
 * coalesce(cm.status, 'approved') IN (...) has no statistics, so the planner
 * guessed 3 members for 502 and chose nested loops over the access, wallet and
 * fee sets.
 *
 * The fix asks the scope once into v_downline_scope, builds an agent's
 * readable set once with fn_club_viewer_downline_member_ids, and filters on the
 * plain column predicate. This law pins the fix and keeps any later migration
 * from putting a per-row viewer scope or a coalesced status filter back into a
 * roster reader.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const NAME = '20261217194820_a_roster_reads_the_viewer_cashier_scope_once.sql';
const VERSION = NAME.slice(0, 14);
const sql = readFileSync(join(MIGRATIONS, NAME), 'utf8');
const READERS = ['ca_club_roster_rows', 'ca_club_members_summary'];

function helperBody(): string {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_club_viewer_downline_member_ids');
  expect(start).toBeGreaterThan(0);
  return sql.slice(start, sql.indexOf('$function$;', start));
}

describe("A roster reads the viewer's cashier scope once", () => {
  it('patches both readers against their recorded live preimages', () => {
    expect(sql).toContain("('public.ca_club_roster_rows(uuid)', 'e9b0ca8877fd3d19fb4e355a7b0e3761'");
    expect(sql).toContain("('public.ca_club_members_summary(uuid)', 'e7ae6007ba37898abac5d68ac7cdcfc5'");
    expect(sql).toContain('IF md5(original) <> r.preimage THEN');
    expect(sql).toContain("RAISE EXCEPTION 'ROSTER_SCOPE_SHAPE_CHANGED: %'");
    expect(sql).toContain('EXECUTE patched;');
  });

  it('asks the scope once, before the query, and never per member', () => {
    expect(sql).toContain(
      "v_downline_scope := coalesce(public.fn_club_cashier_scope(p_club_id), ''none'') = ''downline'';"
    );
    expect(sql).toContain('v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);');
    expect(sql).toContain("OR cm.user_id = ANY(v_downline_members))';");
    expect(sql).toContain('patched := replace(patched, per_row, once);');
  });

  it('keeps the member filter on the column, null still counted as approved', () => {
    expect(sql).toContain(
      "status_col constant text := '(cm.status IN (''active'', ''approved'') OR cm.status IS NULL)';"
    );
    expect(sql).toContain('patched := replace(patched, status_expr, status_col);');
  });

  it("builds an agent's readable set from the same active chain the per-row reader walks", () => {
    const body = helperBody();
    expect(body).toMatch(/STABLE\s+SECURITY DEFINER\s+SET search_path = public, pg_temp/);
    expect(body).toContain('public.fn_cashier_member_is_active(m.club_id, m.user_id)');
    expect(body).toContain('WHERE l.agent_id = auth.uid()');
    expect(body).toContain('WHERE w.depth < 20');
    expect(body).toContain("|| auth.uid() END");
    expect(body).toContain("WHEN auth.uid() IS NULL THEN '{}'::uuid[]");
    expect(body).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });

  it('the readable-set helper is never callable from the API', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_club_viewer_downline_member_ids(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_club_viewer_downline_member_ids(uuid) TO service_role;'
    );
    expect(sql).toContain(
      "-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_club_viewer_downline_member_ids(uuid)', 'EXECUTE')"
    );
  });

  it('proves the result live and installs in one transaction', () => {
    expect(sql).toMatch(/\nBEGIN;\n/);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).not.toMatch(/\b(UPDATE|DELETE FROM|INSERT INTO|TRUNCATE)\s+public\./i);
    for (const reader of READERS) {
      expect(sql).toContain(
        `position('fn_can_read_club_member_data' IN pg_get_functiondef('public.${reader}(uuid)'::regprocedure)) = 0`
      );
    }
    expect(sql).toContain('@probe-for: public.ca_club_roster_rows');
    expect(sql).toContain('@probe-for: public.ca_club_members_summary');
  });

  it('no later migration puts a per-row viewer scope or a coalesced status filter back into a roster reader', () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > VERSION)
      .sort();
    for (const file of later) {
      const text = readFileSync(join(MIGRATIONS, file), 'utf8');
      for (const reader of READERS) {
        const redefines = new RegExp(
          `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${reader}\\s*\\(`,
          'i'
        ).test(text);
        if (!redefines) continue;
        expect(text, `${file} redefines ${reader} with a per-member viewer read`).not.toMatch(
          /fn_can_read_club_member_data\s*\(\s*p_club_id\s*,\s*cm\.user_id\s*\)/i
        );
        expect(text, `${file} redefines ${reader} with the scope asked per member`).not.toMatch(
          /^\s*(AND|OR|WHERE)\b[^\n]*fn_club_cashier_scope\s*\(/im
        );
        expect(text, `${file} redefines ${reader} with a coalesced member status filter`).not.toMatch(
          /coalesce\s*\(\s*cm\.status\s*,\s*'approved'\s*\)\s*IN/i
        );
        expect(text, `${file} redefines ${reader} without the once-asked scope`).toContain(
          'v_downline_scope'
        );
      }
    }
  });
});
