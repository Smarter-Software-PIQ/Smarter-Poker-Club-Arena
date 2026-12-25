-- A social provider can return an initial even when a poker portrait exists.
-- All cashier roster versions inherit this projection. An empty string lets
-- the client select the player's assigned art until a profile is available.
-- @live-proof: md5(pg_get_functiondef('public.fn_club_cashier_members(uuid)'::regprocedure)) = 'b98c7036c4c17a2d7d79b103eeddc7bf'

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_cashier_members(uuid)'::regprocedure))
     <> '946866fcc1e0dc2e402acb514dfe86f6' THEN
    RAISE EXCEPTION 'CASHIER_MEMBERS_DEFINITION_CHANGED';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_members(p_club_id uuid)
 RETURNS TABLE(user_id uuid, role text, role_rank integer, depth integer, chip_balance numeric, name text, username text, player_number text, avatar_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_scope text;
BEGIN
  IF v_actor IS NULL OR p_club_id IS NULL THEN RETURN; END IF;
  v_scope := public.fn_club_cashier_scope(p_club_id, v_actor);
  IF v_scope = 'none' THEN RETURN; END IF;

  RETURN QUERY
  WITH RECURSIVE
  edges AS (
    SELECT edge.child, edge.parent
      FROM public.fn_club_active_cashier_edges(p_club_id) edge
  ),
  tree AS (
    SELECT e.child, ARRAY[e.child] AS path, 1 AS depth
      FROM edges e WHERE e.parent = v_actor
    UNION ALL
    SELECT e.child, t.path || e.child, t.depth + 1
      FROM tree t JOIN edges e ON e.parent = t.child
     WHERE NOT (e.child = ANY(t.path)) AND t.depth < 20
  ),
  flat AS (
    SELECT t.child AS uid, min(t.depth)::int AS d FROM tree t GROUP BY t.child
  ),
  scoped AS (
    SELECT cm.user_id AS uid,
           coalesce(cm.role, 'player') AS r,
           coalesce(cm.chip_balance, 0)::numeric AS bal,
           coalesce(f.d, 0) AS d
      FROM public.club_members cm
      LEFT JOIN flat f ON f.uid = cm.user_id
     WHERE cm.club_id = p_club_id
       AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id)
       AND (v_scope = 'all' OR f.uid IS NOT NULL OR cm.user_id = v_actor)
  )
  SELECT s.uid, s.r,
         (CASE s.r
           WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
           WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
           ELSE 0 END)::int,
         s.d, s.bal,
         public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                              pr.first_name, pr.last_name, pr.full_name)::text,
         coalesce(pr.username, '')::text,
         coalesce(pr.player_number, '')::text,
         coalesce(btrim(pr.arena_avatar_url), '')::text
    FROM scoped s
    LEFT JOIN public.profiles pr ON pr.id = s.uid
   ORDER BY s.d ASC,
            (CASE s.r
              WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
              WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
              ELSE 0 END) DESC,
            lower(public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                       pr.first_name, pr.last_name, pr.full_name));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_club_cashier_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_cashier_members(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_club_cashier_members
DO $probe$
BEGIN
  PERFORM * FROM public.fn_club_cashier_members(NULL::uuid);
  IF FOUND THEN RAISE EXCEPTION 'CASHIER_MEMBERS_SCOPE_REQUIRED'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
