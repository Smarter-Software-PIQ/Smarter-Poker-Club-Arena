-- @live-proof: (SELECT NOT has_function_privilege('anon', 'public.fn_home_is_group_staff(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_home_is_group_staff(uuid,uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_home_caller_is_group_staff(uuid)', 'EXECUTE'))
--
-- 20261211034150_home_group_staff_policies_ask_only_about_the_caller.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- HOME GROUP STAFF POLICIES ASK ONLY ABOUT THE CALLER
-- (2026-12-10, security lane W3-C).
--
-- WHAT WAS LEFT:
--   public.fn_home_is_group_staff(p_caller uuid, p_group_id uuid) takes a
--   caller argument and is a SECURITY DEFINER callable over the Data API by
--   anon and authenticated (through PUBLIC). Since 2026-08-31
--   (20260831_phase4_group_staff_helper_stops_being_an_oracle) its body
--   ignores p_caller for every browser role and answers for auth.uid(), so it
--   no longer says whether a NAMED user is staff. But the arg-taking RPC stays
--   public surface, and the only thing keeping it honest is a branch inside
--   the body that a later edit could drop. It could not simply be revoked: 15
--   row-level policies on 9 tables and the security_invoker view
--   home_game_members call it, and a policy runs as the querying role, so a
--   revoke would deny every read of those tables.
--
-- WHAT THIS CHANGES:
--   1. public.fn_home_caller_is_group_staff(p_group_id uuid): no caller
--      argument at all. It asks fn_home_is_group_staff about auth.uid() and
--      nobody else. Executable by anon (answers false: a signed-out caller is
--      nobody's staff), authenticated and service_role; NOT by PUBLIC.
--   2. Every one of the 15 policies and the view now call the wrapper. Each
--      policy's expression was read from production on 2026-12-10 and its
--      md5 is pinned below; only the helper call changes.
--   3. EXECUTE on fn_home_is_group_staff(uuid, uuid) is revoked from PUBLIC,
--      anon and authenticated. service_role keeps it. The 16 SECURITY
--      DEFINER functions that call it are owned by postgres and keep working.
--   The staff rule itself (group owner, or an approved owner/admin/co_host
--   member) is unchanged.
--
-- LOCKS: ALTER POLICY takes ACCESS EXCLUSIVE on its table for the length of
-- this transaction: public.commander_home_content_reports, public.commander_home_game_reviews, public.commander_home_game_tables, public.commander_home_games, public.commander_home_members, public.commander_home_post_comments, public.commander_home_posts, public.commander_home_seat_reservations, public.home_game_vouches. These are the home games tables
-- (not clubs, tables, hand_history or any money/seat table); lock_timeout is
-- 2s and a refusal applies nothing.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- Pre-images: the helper body, and each policy's expression as read.
DO $pin$
DECLARE
  r record;
  v_now text;
BEGIN
  IF md5(pg_get_functiondef('public.fn_home_is_group_staff(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '34c272e636299f9f5eb201f3762502d3' THEN
    RAISE EXCEPTION 'HOME_STAFF_PREIMAGE_CHANGED: fn_home_is_group_staff is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.commander_home_content_reports', 'home_reports_host_sees_group_content', '7faf8487f41c78c344789f928d16a98c'),
    ('public.commander_home_game_reviews', 'home_game_reviews_select', 'bada4e9f2efe5b6e32706ab0d0ee6345'),
    ('public.commander_home_game_tables', 'home_game_tables_delete', '065f165f42477c382e26c3f3abed8a50'),
    ('public.commander_home_game_tables', 'home_game_tables_insert', 'ce6abf5e96a4c008b791baf8c8d975c7'),
    ('public.commander_home_game_tables', 'home_game_tables_update', '065f165f42477c382e26c3f3abed8a50'),
    ('public.commander_home_games', 'home_games_insert', 'b88ecf7b6137a10e20ba2f70e94fa90c'),
    ('public.commander_home_members', 'home_members_delete', '77aed9439871ca093323984318ef1fec'),
    ('public.commander_home_members', 'home_members_host_sees_group', '77aed9439871ca093323984318ef1fec'),
    ('public.commander_home_members', 'home_members_insert', 'ad6625ccd7a446ae02b250391dc1fe8a'),
    ('public.commander_home_members', 'home_members_update', 'bcd1d8829878603f91be7d5fe25c5453'),
    ('public.commander_home_post_comments', 'home_post_comments_select', '8f0db2bf56ba9c90c999749393fda826'),
    ('public.commander_home_posts', 'home_posts_select', '3d09e80ae7a646768e447fa955dacc5d'),
    ('public.commander_home_seat_reservations', 'home_seat_reservations_insert', '9945b8c5d151ec0962bd7aede5b662f1'),
    ('public.commander_home_seat_reservations', 'home_seat_reservations_update', 'e4f22f988f5d7e115f97d00afe7ff0ee'),
    ('public.home_game_vouches', 'home_game_vouches_read', 'add0ead54b93c75b3abcac089c4c9eac')
  ) AS v(tbl, pol, pre) LOOP
    SELECT md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
      INTO v_now FROM pg_policy p WHERE p.polrelid = r.tbl::regclass AND p.polname = r.pol;
    IF v_now IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'HOME_STAFF_PREIMAGE_CHANGED: policy % on % is no longer the expression this migration read', r.pol, r.tbl
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$pin$;

CREATE OR REPLACE FUNCTION public.fn_home_caller_is_group_staff(p_group_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  -- The caller is auth.uid() and nobody else; there is no argument to name
  -- another account with. Signed out is nobody's staff.
  IF v_caller IS NULL OR p_group_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN public.fn_home_is_group_staff(v_caller, p_group_id);
END;
$function$;
COMMENT ON FUNCTION public.fn_home_caller_is_group_staff(uuid) IS
  'Is the CALLER (auth.uid()) staff of this home group? The policy helper since 2026-12-10; fn_home_is_group_staff(uuid,uuid) is service-only.';

REVOKE ALL ON FUNCTION public.fn_home_caller_is_group_staff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_home_caller_is_group_staff(uuid) TO anon, authenticated, service_role;

ALTER POLICY home_reports_host_sees_group_content ON public.commander_home_content_reports
  USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND fn_home_caller_is_group_staff(CASE reported_type
    WHEN 'post'::text THEN ( SELECT commander_home_posts.group_id
       FROM commander_home_posts
      WHERE (commander_home_posts.id = commander_home_content_reports.reported_id))
    WHEN 'comment'::text THEN ( SELECT p.group_id
       FROM (commander_home_post_comments c
         JOIN commander_home_posts p ON ((p.id = c.post_id)))
      WHERE (c.id = commander_home_content_reports.reported_id))
    WHEN 'review'::text THEN ( SELECT g.group_id
       FROM (commander_home_game_reviews r
         JOIN commander_home_games g ON ((g.id = r.game_id)))
      WHERE (r.id = commander_home_content_reports.reported_id))
    WHEN 'game'::text THEN ( SELECT commander_home_games.group_id
       FROM commander_home_games
      WHERE (commander_home_games.id = commander_home_content_reports.reported_id))
    WHEN 'member'::text THEN ( SELECT commander_home_members.group_id
       FROM commander_home_members
      WHERE (commander_home_members.id = commander_home_content_reports.reported_id))
    ELSE NULL::uuid
END)));

ALTER POLICY home_game_reviews_select ON public.commander_home_game_reviews
  USING ((((reviewer_id = ( SELECT auth.uid() AS uid)) OR (game_id IN ( SELECT commander_home_games.id
   FROM commander_home_games
  WHERE (commander_home_games.host_id = ( SELECT auth.uid() AS uid)))) OR (game_id IN ( SELECT hg.id
   FROM (commander_home_games hg
     JOIN commander_home_groups g ON ((g.id = hg.group_id)))
  WHERE (g.owner_id = ( SELECT auth.uid() AS uid)))) OR (game_id IN ( SELECT hg.id
   FROM (commander_home_games hg
     JOIN commander_home_members m ON ((m.group_id = hg.group_id)))
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.status = 'approved'::text))))) AND ((COALESCE(is_hidden, false) = false) OR (reviewer_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM commander_home_games hg
  WHERE ((hg.id = commander_home_game_reviews.game_id) AND fn_home_caller_is_group_staff(hg.group_id)))))));

ALTER POLICY home_game_tables_delete ON public.commander_home_game_tables
  USING ((EXISTS ( SELECT 1
   FROM commander_home_games g
  WHERE ((g.id = commander_home_game_tables.game_id) AND ((g.host_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(g.group_id))))));

ALTER POLICY home_game_tables_insert ON public.commander_home_game_tables
  WITH CHECK ((EXISTS ( SELECT 1
   FROM commander_home_games g
  WHERE ((g.id = commander_home_game_tables.game_id) AND ((g.host_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(g.group_id))))));

ALTER POLICY home_game_tables_update ON public.commander_home_game_tables
  USING ((EXISTS ( SELECT 1
   FROM commander_home_games g
  WHERE ((g.id = commander_home_game_tables.game_id) AND ((g.host_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(g.group_id))))));

ALTER POLICY home_games_insert ON public.commander_home_games
  WITH CHECK (((fn_home_caller_is_group_staff(group_id) OR (EXISTS ( SELECT 1
   FROM commander_home_members m
  WHERE ((m.group_id = commander_home_games.group_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.status = 'approved'::text))))) AND (fn_home_caller_is_group_staff(group_id) OR (host_id = ( SELECT auth.uid() AS uid)))));

ALTER POLICY home_members_delete ON public.commander_home_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id)));

ALTER POLICY home_members_host_sees_group ON public.commander_home_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id)));

ALTER POLICY home_members_insert ON public.commander_home_members
  WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id)));

ALTER POLICY home_members_update ON public.commander_home_members
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id)))
  WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id)));

ALTER POLICY home_post_comments_select ON public.commander_home_post_comments
  USING (((post_id IN ( SELECT p.id
   FROM (commander_home_posts p
     JOIN commander_home_groups g ON ((g.id = p.group_id)))
  WHERE ((g.owner_id = ( SELECT auth.uid() AS uid)) OR (NOT g.is_private) OR (p.group_id IN ( SELECT commander_home_members.group_id
           FROM commander_home_members
          WHERE ((commander_home_members.user_id = ( SELECT auth.uid() AS uid)) AND (commander_home_members.status = 'approved'::text))))))) AND ((COALESCE(is_hidden, false) = false) OR (author_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM commander_home_posts p
  WHERE ((p.id = commander_home_post_comments.post_id) AND fn_home_caller_is_group_staff(p.group_id)))))));

ALTER POLICY home_posts_select ON public.commander_home_posts
  USING ((((group_id IN ( SELECT commander_home_groups.id
   FROM commander_home_groups
  WHERE ((commander_home_groups.owner_id = ( SELECT auth.uid() AS uid)) OR (NOT commander_home_groups.is_private)))) OR (group_id IN ( SELECT commander_home_members.group_id
   FROM commander_home_members
  WHERE ((commander_home_members.user_id = ( SELECT auth.uid() AS uid)) AND (commander_home_members.status = 'approved'::text))))) AND ((COALESCE(is_hidden, false) = false) OR (author_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id))));

ALTER POLICY home_seat_reservations_insert ON public.commander_home_seat_reservations
  WITH CHECK (((claimed_by_user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM (commander_home_game_tables t
     JOIN commander_home_games g ON ((g.id = t.game_id)))
  WHERE ((t.id = commander_home_seat_reservations.table_id) AND (fn_home_caller_is_group_staff(g.group_id) OR (g.host_id = ( SELECT auth.uid() AS uid)) OR ((EXISTS ( SELECT 1
           FROM commander_home_members m
          WHERE ((m.group_id = g.group_id) AND (m.user_id = ( SELECT auth.uid() AS uid)) AND (m.status = 'approved'::text)))) AND (((commander_home_seat_reservations.is_guest = false) AND (commander_home_seat_reservations.user_id = ( SELECT auth.uid() AS uid))) OR ((commander_home_seat_reservations.is_guest = true) AND (commander_home_seat_reservations.user_id IS NULL) AND (commander_home_seat_reservations.guest_name IS NOT NULL))))))))));

ALTER POLICY home_seat_reservations_update ON public.commander_home_seat_reservations
  USING (((( SELECT auth.uid() AS uid) = claimed_by_user_id) OR (( SELECT auth.uid() AS uid) = user_id) OR (EXISTS ( SELECT 1
   FROM (commander_home_game_tables t
     JOIN commander_home_games g ON ((g.id = t.game_id)))
  WHERE ((t.id = commander_home_seat_reservations.table_id) AND ((g.host_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(g.group_id)))))));

ALTER POLICY home_game_vouches_read ON public.home_game_vouches
  USING (((user_id = ( SELECT auth.uid() AS uid)) OR fn_home_caller_is_group_staff(group_id) OR (EXISTS ( SELECT 1
   FROM commander_home_groups g
  WHERE ((g.id = home_game_vouches.group_id) AND (COALESCE(g.is_private, false) = false))))));

CREATE OR REPLACE VIEW public.home_game_members
  WITH (security_invoker = true) AS
 SELECT m.id,
    m.group_id,
    m.user_id,
        CASE
            WHEN (m.role = 'owner'::text) THEN 'host'::text
            ELSE m.role
        END AS role,
        CASE
            WHEN (m.status = 'approved'::text) THEN 'active'::text
            ELSE m.status
        END AS status,
    m.joined_at
   FROM (commander_home_members m
     JOIN commander_home_groups g ON ((g.id = m.group_id)))
  WHERE (((g.is_private = false) AND (g.is_active = true) AND (m.status = 'approved'::text)) OR ((auth.uid() IS NOT NULL) AND (m.user_id = auth.uid())) OR ((auth.uid() IS NOT NULL) AND fn_home_caller_is_group_staff(m.group_id)));

-- The view's grants, restated as read on 2026-12-10 (anon and authenticated
-- SELECT). It joins two tables, so it is not updatable: SELECT is the only
-- operation any role could use, service_role included.
REVOKE ALL ON public.home_game_members FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.home_game_members TO anon, authenticated, service_role; -- security-ok: restates the existing anon SELECT; the view is security_invoker, so anon sees only approved members of public active groups, the same rows the RLS on its tables allows

REVOKE EXECUTE ON FUNCTION public.fn_home_is_group_staff(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_home_is_group_staff(uuid, uuid) TO service_role;

-- Post-check: nothing a browser role evaluates still calls the arg-taking helper.
DO $post$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policy p
              WHERE coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
                    LIKE '%fn_home_is_group_staff%') THEN
    RAISE EXCEPTION 'a policy still calls fn_home_is_group_staff';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relkind IN ('v', 'm')
              AND pg_get_viewdef(c.oid) LIKE '%fn_home_is_group_staff%') THEN
    RAISE EXCEPTION 'a view still calls fn_home_is_group_staff';
  END IF;
  IF has_function_privilege('anon', 'public.fn_home_is_group_staff(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_home_is_group_staff(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_home_is_group_staff is still executable by a browser role';
  END IF;
END
$post$;

-- The post-image: fn_home_is_group_staff's body is unchanged (only its grants
-- move), declared so a later pin is checked against what is installed.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.fn_home_is_group_staff(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '34c272e636299f9f5eb201f3762502d3' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_home_is_group_staff(uuid,uuid)'; END IF;
END $post_images$;

-- The probe signs in as a random account and asks about a random group:
-- not staff. Always undone.
-- @probe-for: public.fn_home_caller_is_group_staff
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid()::text, 'role', 'authenticated')::text, true);
  IF public.fn_home_caller_is_group_staff(gen_random_uuid()) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fn_home_caller_is_group_staff probe said a stranger is staff' USING ERRCODE = 'P0002';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
