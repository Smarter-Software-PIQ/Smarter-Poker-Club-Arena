/**
 * HOT RLS POLICIES AND VIEWS STAY SET-BASED (2026-12-15).
 *
 * Per-row SECURITY DEFINER probes inside RLS policies on high-traffic club
 * tables (`club_members`, `agents`, `player_stats`) caused multi-second roster
 * stalls after the 4XL -> 2XL right-sizing (2.88s agent / 935ms owner scans on
 * KINGS CLUB). Waves 3 and 4 replaced those per-row probes with zero-argument
 * STABLE SECURITY DEFINER set-returning helpers (`fn_viewer_all_scope_club_ids`,
 * `fn_viewer_downline_member_keys`, `fn_viewer_overseen_club_ids`) so PostgreSQL
 * evaluates them once per statement as Hashed SubPlans.
 *
 * This law prevents any future migration after Wave 3 (`20261215063240`) from
 * reintroducing per-row `fn_can_read_club_member_data(` or
 * `fn_club_viewer_can_transact(` calls in `CREATE/ALTER POLICY` statements on
 * `club_members`, `agents`, or `player_stats`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = 'supabase/migrations';
const FLOOR_VERSION = '20261215063240';

const HOT_TABLES_RE =
  /(?:CREATE|ALTER)\s+POLICY\s+[^\n;]+\bON\s+(?:public\.)?(?:club_members|agents|player_stats)\b[\s\S]*?;/gi;

describe('hot RLS policies stay set-based (CI performance regression gate)', () => {
  it('never reintroduces per-row fn_can_read_club_member_data or fn_club_viewer_can_transact in policies on club_members, agents, or player_stats', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= FLOOR_VERSION)
      .sort();

    for (const file of files) {
      const raw = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const codeOnly = raw.replace(/--[^\n]*/g, '');
      const policyStmts = codeOnly.match(HOT_TABLES_RE) ?? [];
      for (const stmt of policyStmts) {
        expect(
          stmt,
          `${file} reintroduces per-row fn_can_read_club_member_data() in a hot-table policy; use set-based fn_viewer_all_scope_club_ids() / fn_viewer_downline_member_keys() instead`
        ).not.toMatch(/\bfn_can_read_club_member_data\s*\(/i);
        expect(
          stmt,
          `${file} reintroduces per-row fn_club_viewer_can_transact() in a hot-table policy; use set-based fn_viewer_downline_member_keys() instead`
        ).not.toMatch(/\bfn_club_viewer_can_transact\s*\(/i);
      }
    }
  });
});
