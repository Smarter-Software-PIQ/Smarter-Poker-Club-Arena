-- The club roster (Player Management) and its summary counts asked
-- fn_club_cashier_scope(p_club_id) once for EVERY member row. That reader is
-- STABLE SECURITY DEFINER with its own search_path, so PostgreSQL can never
-- inline or fold it: 0.29 ms a call, about 145 ms for a 500-member club, on
-- every roster page and every summary. The viewer's scope cannot change
-- between rows, so each reader now asks once, into v_downline_scope, before
-- the query runs. A NULL scope still reads as 'none', exactly as before.
--
-- An agent (scope 'downline') also paid fn_can_read_club_member_data for
-- every member: a second scope call plus an upward walk of the agent chain,
-- with a definer activity check on every hop, about 1.8 ms a member and
-- 650 ms for a KINGS CLUB agent who sees 2 rows. The agent's readable set is
-- now built once, by fn_club_viewer_downline_member_ids: the same active
-- chain (fn_cashier_member_is_active on each member, 20 hops), walked down
-- from the viewer, plus the viewer. Checked on production against the
-- per-row reader for all 71 downline-scoped agents of KINGS CLUB, Deep Stack
-- Society and The Felt Society over every member: 0 differences.
--
-- The member filter coalesce(cm.status, 'approved') IN ('active','approved')
-- is an expression with no statistics, so the planner guessed 3 members for a
-- 502-member club and chose nested loops that rescanned the access, wallet
-- and fee sets once per member. It is replaced by the identical predicate
-- (cm.status IN ('active','approved') OR cm.status IS NULL), which reads the
-- column statistics.
--
-- Replayed on production, rows identical both ways for every viewer:
--   Deep Stack Society owner 328 -> 119 ms, KINGS CLUB owner 141 -> 58 ms,
--   KINGS CLUB player 200 -> 15 ms.
--
-- Each reader is patched against its recorded live preimage, so nothing else
-- in either function changes: access checks, certification filter, grants,
-- owner, volatility and search_path all stay as they are.
-- @live-proof: to_regprocedure('public.fn_club_viewer_downline_member_ids(uuid)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_club_viewer_downline_member_ids(uuid)', 'EXECUTE')
-- @live-proof: position('v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);' IN pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure)) > 0
-- @live-proof: position('v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);' IN pg_get_functiondef('public.ca_club_members_summary(uuid)'::regprocedure)) > 0
-- @live-proof: position('fn_can_read_club_member_data' IN pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure)) = 0
-- @live-proof: position('fn_can_read_club_member_data' IN pg_get_functiondef('public.ca_club_members_summary(uuid)'::regprocedure)) = 0
-- @live-proof: position('coalesce(cm.status, ''approved'') IN' IN pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure)) = 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- The members a downline-scoped viewer may read in one club: the viewer, and
-- every member whose chain of active uplines reaches the viewer within 20
-- hops. This is the set fn_can_read_club_member_data answers one member at a
-- time for scope 'downline'; it is only ever asked inside the roster readers.
CREATE OR REPLACE FUNCTION public.fn_club_viewer_downline_member_ids(p_club_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH RECURSIVE live AS MATERIALIZED (
    SELECT m.user_id, m.agent_id
      FROM public.club_members m
     WHERE m.club_id = p_club_id
       AND m.agent_id IS NOT NULL
       AND auth.uid() IS NOT NULL
       AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
  ), walk(uid, depth) AS (
    SELECT l.user_id, 1 FROM live l WHERE l.agent_id = auth.uid()
    UNION
    SELECT l.user_id, w.depth + 1
      FROM walk w
      JOIN live l ON l.agent_id = w.uid
     WHERE w.depth < 20
  )
  SELECT CASE WHEN auth.uid() IS NULL THEN '{}'::uuid[]
              ELSE coalesce(array_agg(DISTINCT w.uid), '{}'::uuid[]) || auth.uid() END
    FROM walk w;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_viewer_downline_member_ids(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_viewer_downline_member_ids(uuid) TO service_role;

DO $roster_scope$
DECLARE
  per_row constant text :=
    E'AND (COALESCE(public.fn_club_cashier_scope(p_club_id),''none'') <> ''downline''\n'
    || E'            OR public.fn_can_read_club_member_data(p_club_id,cm.user_id))';
  once constant text :=
    E'AND (NOT v_downline_scope\n'
    || E'            OR cm.user_id = ANY(v_downline_members))';
  status_expr constant text := 'coalesce(cm.status, ''approved'') IN (''active'', ''approved'')';
  status_col constant text := '(cm.status IN (''active'', ''approved'') OR cm.status IS NULL)';
  ask_once constant text :=
    E'  v_downline_scope := coalesce(public.fn_club_cashier_scope(p_club_id), ''none'') = ''downline'';\n'
    || E'  IF v_downline_scope THEN\n'
    || E'    v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);\n'
    || E'  END IF;\n\n';
  r record;
  original text;
  patched text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.ca_club_roster_rows(uuid)', 'e9b0ca8877fd3d19fb4e355a7b0e3761',
       E'  v_needs_hierarchy boolean := false;\n', E'  RETURN QUERY\n', 6),
      ('public.ca_club_members_summary(uuid)', 'e7ae6007ba37898abac5d68ac7cdcfc5',
       E'  v_out jsonb;\n', E'  WITH base AS MATERIALIZED (\n', 5)
    ) AS t(sig, preimage, last_decl, query_start, status_uses)
  LOOP
    original := pg_get_functiondef(r.sig::regprocedure);
    IF md5(original) <> r.preimage THEN
      RAISE EXCEPTION 'ROSTER_SCOPE_SOURCE_CHANGED: %', r.sig;
    END IF;
    IF array_length(string_to_array(original, per_row), 1) IS DISTINCT FROM 2
       OR array_length(string_to_array(original, r.last_decl), 1) IS DISTINCT FROM 2
       OR array_length(string_to_array(original, r.query_start), 1) IS DISTINCT FROM 2
       OR array_length(string_to_array(original, status_expr), 1) - 1 IS DISTINCT FROM r.status_uses
       OR position('v_downline_' IN original) > 0 THEN
      RAISE EXCEPTION 'ROSTER_SCOPE_SHAPE_CHANGED: %', r.sig;
    END IF;
    patched := replace(original, r.last_decl,
      r.last_decl || E'  v_downline_scope boolean := false;\n  v_downline_members uuid[];\n');
    patched := replace(patched, r.query_start, ask_once || r.query_start);
    patched := replace(patched, per_row, once);
    patched := replace(patched, status_expr, status_col);
    EXECUTE patched;
  END LOOP;
END;
$roster_scope$;

-- Exercise both readers inside the install transaction, as the service role
-- and as a KINGS CLUB agent. No rows are returned or logged.
-- @probe-for: public.ca_club_roster_rows
-- @probe-for: public.ca_club_members_summary
-- @probe-for: public.fn_club_viewer_downline_member_ids
DO $probe$
BEGIN
  PERFORM public.ca_club_roster_rows('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  PERFORM public.ca_club_members_summary('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  PERFORM set_config('request.jwt.claims',
    '{"sub":"e922e29a-c18e-4428-9b81-3f1c297fda67","role":"authenticated"}', true);
  PERFORM public.ca_club_roster_rows('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  PERFORM public.ca_club_members_summary('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
