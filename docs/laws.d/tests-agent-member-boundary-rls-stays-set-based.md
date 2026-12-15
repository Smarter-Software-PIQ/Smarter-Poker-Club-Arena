# tests/agent-member-boundary-rls-stays-set-based.law.test.ts

`agent_member_boundary`, `cashier_downline_read`, and `agents_cashier_scoped_read` RLS policies on `club_members`, `agents`, and `player_stats` stay set-based using zero-argument `STABLE SECURITY DEFINER` hashed-subplan helpers instead of per-row `fn_can_read_club_member_data` calls.

- **Test file:** `tests/agent-member-boundary-rls-stays-set-based.law.test.ts`
- **Native PG proof:** `tests/unit/wave3SetBasedRls.pg.test.ts`
- **Anchor migration:** `supabase/migrations/20261215063240_set_based_agent_member_boundary_rls.sql`

## What this law protects

1. `public.fn_viewer_all_scope_club_ids()` and `public.fn_viewer_downline_member_keys()` remain zero-argument `STABLE SECURITY DEFINER` set-returning helpers with `search_path = 'public', 'pg_temp'`, explicit `REVOKE ... FROM PUBLIC, anon`, and `GRANT EXECUTE ... TO authenticated, service_role`.
2. `agent_member_boundary` (on `club_members`, `agents`, `player_stats`), `cashier_downline_read` (on `club_members`), and `agents_cashier_scoped_read` (on `agents`) never regress to per-row `fn_can_read_club_member_data(club_id, user_id)` or `fn_club_viewer_can_transact(club_id, user_id)` calls that evaluate recursive downline trees once per scanned row.
