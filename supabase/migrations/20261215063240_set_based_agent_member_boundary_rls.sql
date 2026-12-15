-- @install-window: daily-maintenance
-- @locks: public.club_members, public.agents, public.player_stats
-- @live-proof: EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fn_viewer_all_scope_club_ids') AND EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fn_viewer_downline_member_keys') AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND ((tablename IN ('club_members', 'agents', 'player_stats') AND policyname = 'agent_member_boundary') OR (tablename = 'club_members' AND policyname = 'cashier_downline_read') OR (tablename = 'agents' AND policyname = 'agents_cashier_scoped_read')) AND qual LIKE '%fn_viewer_downline_member_keys%' AND qual NOT LIKE '%fn_can_read_club_member_data%') = 5
--
-- 20261215063240_set_based_agent_member_boundary_rls.sql
--
-- Version reserved by scripts/reserve-migration-version.sh.
--
-- ROOT-CAUSE PERFORMANCE FIX FOR RLS ON club_members, agents, AND player_stats:
--
-- Previously, the RESTRICTIVE `agent_member_boundary` policy on `club_members`,
-- `agents`, and `player_stats` called `fn_can_read_club_member_data(club_id, user_id)`
-- once per scanned row, and the PERMISSIVE `cashier_downline_read` (`club_members`)
-- and `agents_cashier_scoped_read` (`agents`) policies called
-- `fn_club_viewer_cashier_scope(club_id)` and `fn_club_viewer_can_transact(club_id, user_id)`
-- once per scanned row. On a 238-member club under 2XL memory pressure, scanning
-- `club_members` took ~935 ms for owners and ~2,880 ms for agents because PostgreSQL
-- executed hundreds of nested recursive-CTE + role-lookup SQL functions per query.
--
-- This migration introduces two zero-argument STABLE SECURITY DEFINER set-returning
-- helpers:
--   1. `public.fn_viewer_all_scope_club_ids()` -> all club_ids where `auth.uid()`
--      has `'all'` cashier scope (`clubs.owner_id = auth.uid()` or active
--      `owner`/`co_owner`/`admin` in `club_members`).
--   2. `public.fn_viewer_downline_member_keys()` -> all `(club_id, user_id)` pairs
--      in `auth.uid()`'s active downline (depth <= 20, cycle-safe, matching
--      `fn_club_is_in_downline` and `fn_cashier_member_is_active` semantics exactly)
--      across clubs where `auth.uid()` has `'downline'` cashier scope.
--
-- Because both helpers take zero arguments and are STABLE, PostgreSQL evaluates
-- them once per statement as Hashed SubPlans instead of once per scanned row,
-- cutting `club_members`/`agents`/`player_stats` RLS overhead by >20x while
-- preserving identical row-level authorization boundaries and policy names.
--
-- Scheduled in `daily-maintenance` because ALTER POLICY on `club_members`,
-- `agents`, and `player_stats` acquires ACCESS EXCLUSIVE locks on live tables.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_viewer_all_scope_club_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH viewer AS (
    SELECT auth.uid() AS uid
  )
  SELECT c.id AS club_id
  FROM public.clubs c
  CROSS JOIN viewer v
  WHERE v.uid IS NOT NULL
    AND c.owner_id = v.uid
  UNION
  SELECT m.club_id
  FROM public.club_members m
  CROSS JOIN viewer v
  WHERE v.uid IS NOT NULL
    AND m.user_id = v.uid
    AND m.role IN ('owner', 'co_owner', 'admin')
    AND public.fn_cashier_member_is_active(m.club_id, m.user_id);
$function$;

REVOKE ALL ON FUNCTION public.fn_viewer_all_scope_club_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_viewer_all_scope_club_ids() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_viewer_downline_member_keys()
RETURNS TABLE (club_id uuid, user_id uuid)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH RECURSIVE viewer AS (
    SELECT auth.uid() AS uid
  ),
  downline_clubs AS (
    SELECT m.club_id, v.uid
    FROM public.club_members m
    CROSS JOIN viewer v
    WHERE v.uid IS NOT NULL
      AND m.user_id = v.uid
      AND m.role IN ('super_agent', 'agent', 'sub_agent')
      AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.clubs c
        WHERE c.id = m.club_id
          AND c.owner_id = v.uid
      )
  ),
  tree(club_id, user_id, depth, path) AS (
    SELECT m.club_id, m.user_id, 1, ARRAY[m.user_id]
    FROM downline_clubs dc
    JOIN public.club_members m
      ON m.club_id = dc.club_id
     AND m.agent_id = dc.uid
    WHERE m.user_id <> dc.uid
      AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
    UNION ALL
    SELECT m.club_id, m.user_id, t.depth + 1, t.path || m.user_id
    FROM tree t
    JOIN public.club_members m
      ON m.club_id = t.club_id
     AND m.agent_id = t.user_id
    CROSS JOIN viewer v
    WHERE t.depth < 20
      AND m.user_id <> v.uid
      AND NOT (m.user_id = ANY(t.path))
      AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
  )
  SELECT DISTINCT t.club_id, t.user_id
  FROM tree t;
$function$;

REVOKE ALL ON FUNCTION public.fn_viewer_downline_member_keys() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_viewer_downline_member_keys() TO authenticated, service_role;

-- Update RESTRICTIVE agent_member_boundary policies in place (preserving policy
-- names, RESTRICTIVE kind, SELECT command, and authenticated role).
ALTER POLICY "agent_member_boundary" ON public.club_members
  USING (
    user_id = (SELECT auth.uid())
    OR club_id IN (SELECT public.fn_viewer_all_scope_club_ids())
    OR (club_id, user_id) IN (
      SELECT d.club_id, d.user_id
      FROM public.fn_viewer_downline_member_keys() d
    )
  );

ALTER POLICY "agent_member_boundary" ON public.agents
  USING (
    user_id = (SELECT auth.uid())
    OR club_id IN (SELECT public.fn_viewer_all_scope_club_ids())
    OR (club_id, user_id) IN (
      SELECT d.club_id, d.user_id
      FROM public.fn_viewer_downline_member_keys() d
    )
  );

ALTER POLICY "agent_member_boundary" ON public.player_stats
  USING (
    user_id = (SELECT auth.uid())
    OR club_id IN (SELECT public.fn_viewer_all_scope_club_ids())
    OR (club_id, user_id) IN (
      SELECT d.club_id, d.user_id
      FROM public.fn_viewer_downline_member_keys() d
    )
  );

-- Update PERMISSIVE downline/cashier-scoped read policies on club_members and
-- agents to reuse the exact same set-based helpers instead of per-row probes.
ALTER POLICY "cashier_downline_read" ON public.club_members
  USING (
    (club_id, user_id) IN (
      SELECT d.club_id, d.user_id
      FROM public.fn_viewer_downline_member_keys() d
    )
  );

ALTER POLICY "agents_cashier_scoped_read" ON public.agents
  USING (
    user_id = (SELECT auth.uid())
    OR club_id IN (SELECT public.fn_viewer_all_scope_club_ids())
    OR (club_id, user_id) IN (
      SELECT d.club_id, d.user_id
      FROM public.fn_viewer_downline_member_keys() d
    )
  );

COMMIT;
