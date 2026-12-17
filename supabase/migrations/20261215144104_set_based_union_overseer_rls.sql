-- @install-window: daily-maintenance
-- @locks: public.club_members, public.agents
-- @live-proof: EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fn_viewer_overseen_club_ids') AND (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('club_members', 'agents') AND policyname = 'union_overseer_read' AND qual LIKE '%fn_viewer_overseen_club_ids%' AND qual NOT LIKE '%fn_union_oversees_club%') = 2
--
-- 20261215144104_set_based_union_overseer_rls.sql
--
-- Version reserved by scripts/reserve-migration-version.sh.
--
-- ROOT-CAUSE PERFORMANCE FIX FOR `union_overseer_read` RLS ON `club_members` AND `agents`:
--
-- After Wave 3 (20261215063240) eliminated per-row `agent_member_boundary` probes
-- (cutting KINGS CLUB agent scans from 2,880 ms to 13.7 ms), live EXPLAIN ANALYZE
-- showed that club owners who are also union overseers still spent ~350 ms of their
-- 358 ms `club_members` scan evaluating `fn_union_oversees_club(club_id, auth.uid())`
-- once per scanned row inside `union_overseer_read`.
--
-- This migration introduces `public.fn_viewer_overseen_club_ids()` (zero-argument
-- STABLE SECURITY DEFINER SETOF uuid) computing the exact set of club_ids overseen
-- by `auth.uid()` (matching `fn_is_any_union_overseer(auth.uid()) AND
-- fn_union_oversees_club(club_id, auth.uid())` identically across `unions.owner_id`,
-- `union_admins`, `clubs.is_union`, `club_members` union staff, `union_clubs`, and
-- `clubs.union_id`). Updating `union_overseer_read` in place on `club_members` and
-- `agents` lets PostgreSQL evaluate the check once per statement as a Hashed SubPlan
-- (~2 ms instead of ~350 ms).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_viewer_overseen_club_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH viewer AS (
    SELECT auth.uid() AS uid
  ),
  overseen_unions AS (
    SELECT u.id AS union_id
    FROM public.unions u
    CROSS JOIN viewer v
    WHERE v.uid IS NOT NULL AND u.owner_id = v.uid
    UNION
    SELECT a.union_id
    FROM public.union_admins a
    CROSS JOIN viewer v
    WHERE v.uid IS NOT NULL AND a.user_id = v.uid
    UNION
    SELECT c.id AS union_id
    FROM public.clubs c
    CROSS JOIN viewer v
    WHERE v.uid IS NOT NULL AND COALESCE(c.is_union, false) AND c.owner_id = v.uid
    UNION
    SELECT m.club_id AS union_id
    FROM public.club_members m
    JOIN public.clubs c2
      ON c2.id = m.club_id AND COALESCE(c2.is_union, false)
    CROSS JOIN viewer v
    WHERE v.uid IS NOT NULL
      AND m.user_id = v.uid
      AND m.role IN ('owner', 'co_owner', 'admin')
      AND m.status IN ('active', 'approved')
  ),
  -- Mirror COALESCE(union_clubs.union_id, clubs.union_id, self-if-union) precedence
  -- from fn_union_oversees_club(club_id, user_id):
  --   1. Clubs mapped via union_clubs (first matching union_id per club)
  --   2. Clubs not in union_clubs whose clubs.union_id is overseen
  --   3. Union records themselves when not mapped to a parent union
  effective_union_clubs AS (
    SELECT DISTINCT ON (uc.club_id) uc.club_id, uc.union_id
    FROM public.union_clubs uc
    ORDER BY uc.club_id
  )
  SELECT euc.club_id
  FROM effective_union_clubs euc
  JOIN overseen_unions ou ON ou.union_id = euc.union_id
  UNION
  SELECT c.id AS club_id
  FROM public.clubs c
  JOIN overseen_unions ou ON ou.union_id = c.union_id
  WHERE NOT EXISTS (
    SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id
  )
  UNION
  SELECT ou.union_id AS club_id
  FROM overseen_unions ou
  WHERE NOT EXISTS (
    SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = ou.union_id
  )
    AND NOT EXISTS (
      SELECT 1 FROM public.clubs c WHERE c.id = ou.union_id AND c.union_id IS NOT NULL
    )
    AND (
      EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = ou.union_id AND c.is_union IS TRUE)
      OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = ou.union_id)
    );
$function$;

REVOKE ALL ON FUNCTION public.fn_viewer_overseen_club_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_viewer_overseen_club_ids() TO authenticated, service_role;

ALTER POLICY "union_overseer_read" ON public.club_members
  USING (
    club_id IN (SELECT public.fn_viewer_overseen_club_ids())
  );

ALTER POLICY "union_overseer_read" ON public.agents
  USING (
    club_id IN (SELECT public.fn_viewer_overseen_club_ids())
  );

COMMIT;
