-- 20261223011531_hub_strip_and_post_targets_skip_retired_clubs.sql
--
-- A RETIRED CLUB IS NEVER OFFERED AS ONE OF YOUR CLUBS (2026-12-22).
--
-- The owner opened the World Hub and its games strip read "Lightning Internal
-- Pilot / Open Your Club Lobby". That test club was retired on 2026-10-31.
-- Retiring a club sets lifecycle_status and retired_at and leaves clubs.status
-- 'active' and the owner's own membership active, by design. hub_my_games read
-- only clubs.status, so the retired club, being his newest membership, won.
-- On that day 88 accounts held a live membership in a retired club.
--
-- Two sibling readers had the same omission: the social composer still offered
-- the retired club as a page to post as, and the club welcome message settings
-- still listed it. Each of the three now requires a club that is not retired,
-- the rule Club Arena's own club list (ClubsService) already applies.
--
-- Nothing else in the three bodies changes. No row changes: the pilot's hands,
-- rake and ledger rows are settled history and stay.
--
-- ROLLBACK: reinstall the bodies whose md5 is pinned below, without the
-- lifecycle_status / retired_at line.
--
-- @live-proof: SELECT pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure) LIKE '%c.retired_at IS NULL%' AND pg_get_functiondef('public.fn_list_my_post_targets()'::regprocedure) LIKE '%c.retired_at IS NULL%' AND pg_get_functiondef('public.fn_my_club_welcome_messages()'::regprocedure) LIKE '%c.retired_at IS NULL%'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) IS DISTINCT FROM 'dbd33c80d2b98eafc3e05f9666421d42' THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: public.hub_my_games(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_list_my_post_targets()'::regprocedure)) IS DISTINCT FROM 'dcf74693d7d4eb3523440cc1d38f678a' THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: public.fn_list_my_post_targets()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_my_club_welcome_messages()'::regprocedure)) IS DISTINCT FROM 'c725c0c52795da6204760cdd0ea640d8' THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: public.fn_my_club_welcome_messages()';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.hub_my_games(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH mine AS MATERIALIZED (
    SELECT c.id, c.name
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
     WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active'
       AND m.status IN ('active','approved') AND c.status = 'active'
       AND c.lifecycle_status = 'active' AND c.retired_at IS NULL
     ORDER BY m.last_active DESC NULLS LAST, m.joined_at DESC NULLS LAST, c.id
     LIMIT 1
  ), unions AS MATERIALIZED (
    SELECT uc.union_id FROM public.union_clubs uc JOIN mine ON mine.id = uc.club_id
  ), games AS MATERIALIZED (
    SELECT g.id FROM public.cash_games g
     WHERE g.enabled AND g.state = 'live'
       AND (g.club_id IN (SELECT id FROM mine) OR g.union_id IN (SELECT union_id FROM unions))
  ), running AS (
    SELECT count(*) AS tables, coalesce(sum(t.open), 0) AS seats
      FROM games g CROSS JOIN LATERAL (
        SELECT public.fn_cash_game_open_seats(t.id) AS open FROM public.tables t
         WHERE t.cluster_id = g.id AND coalesce(t.is_deleted, false) = false
           AND coalesce(t.lifecycle, '') <> 'closed'
        OFFSET 0
      ) t
  ), seat AS (
    SELECT t.id, t.name FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
     WHERE s.user_id = p_user_id AND s.left_at IS NULL AND NOT coalesce(s.leave_pending, false)
       AND coalesce(t.is_deleted, false) = false AND coalesce(t.lifecycle, '') <> 'closed'
     ORDER BY s.joined_at DESC NULLS LAST LIMIT 1
  ), free_buy AS (
    SELECT t.id, t.name, t.start_time FROM public.tournaments t
     WHERE t.status = 'REGISTERING' AND t.tournament_type = 'MTT' AND t.free_buy
       AND coalesce(t.is_private, false) = false AND coalesce(t.is_vip_only, false) = false
       AND t.start_time BETWEEN statement_timestamp() AND statement_timestamp() + interval '1 day'
       AND (t.club_id IN (SELECT id FROM mine) OR t.union_id IN (SELECT union_id FROM unions))
     ORDER BY t.start_time LIMIT 1
  )
  SELECT jsonb_build_object(
    'club',    (SELECT jsonb_build_object('id', id, 'name', name) FROM mine),
    'tables',  (SELECT tables FROM running),
    'seats',   (SELECT seats FROM running),
    'seat',    (SELECT jsonb_build_object('id', id, 'name', name) FROM seat),
    'freeBuy', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time) FROM free_buy));
$function$;

CREATE OR REPLACE FUNCTION public.fn_list_my_post_targets()
 RETURNS TABLE(kind text, target_id uuid, target_name text, target_slug text, target_avatar text, target_role text, social_page_id uuid, sort_order integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT * FROM (
    -- Personal: post as self
    SELECT 'personal'::text AS kind,
           p.id AS target_id,
           COALESCE(p.display_name, p.full_name, p.username, 'Me')::text AS target_name,
           p.username::text AS target_slug,
           p.avatar_url::text AS target_avatar,
           'owner'::text AS target_role,
           NULL::uuid AS social_page_id,
           0 AS sort_order
      FROM public.profiles p
     WHERE p.id = v_uid

    UNION ALL

    -- Clubs: post as Club Page
    SELECT 'club',
           c.id, c.name::text, c.slug::text, c.logo_url::text, cm.role::text,
           (SELECT sp.id FROM public.social_pages sp
             WHERE sp.linked_entity_type='club' AND sp.linked_entity_id = c.id::text LIMIT 1),
           1
      FROM public.club_members cm
      JOIN public.clubs c ON c.id = cm.club_id
     WHERE cm.user_id = v_uid
       AND cm.role IN ('owner','co_owner','admin','operator','manager')
       AND COALESCE(cm.is_active, true) = true
       AND c.lifecycle_status = 'active' AND c.retired_at IS NULL

    UNION ALL

    -- Home groups: translate owner→host for UI consistency with rest of HG launch
    SELECT 'home_group',
           g.id, g.name::text, sp.slug::text, g.profile_photo_url::text,
           (CASE
              WHEN g.owner_id = v_uid THEN 'host'
              ELSE m.role
            END)::text,
           sp.id, 2
      FROM public.commander_home_groups g
      LEFT JOIN public.commander_home_members m
             ON m.group_id = g.id AND m.user_id = v_uid
            AND m.status = 'approved' AND m.role IN ('admin','co_host')
      LEFT JOIN public.social_pages sp
             ON sp.linked_entity_type='home_group' AND sp.linked_entity_id = g.id::text
     WHERE (g.owner_id = v_uid OR m.id IS NOT NULL)
  ) t
  ORDER BY t.sort_order ASC, t.target_name ASC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_my_club_welcome_messages()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('club_id',c.id,'club_name',c.name,'role',s.role,
  'content',COALESCE(t.content,''),'enabled',COALESCE(t.enabled,false),'revision',COALESCE(t.revision,0),'owner_content',COALESCE(o.content,''),'owner_enabled',COALESCE(o.enabled,false),'owner_revision',COALESCE(o.revision,0)) ORDER BY c.name,c.id),'[]'::jsonb)
 FROM public.club_members m JOIN public.clubs c ON c.id=m.club_id
 CROSS JOIN LATERAL (SELECT public.fn_club_messenger_staff_role(c.id,auth.uid()) AS role) s
 LEFT JOIN public.club_messenger_welcome_templates t ON t.club_id=c.id AND t.user_id=auth.uid()
 LEFT JOIN public.club_messenger_owner_welcome_templates o ON o.club_id=c.id AND o.user_id=auth.uid() AND s.role='owner'
 WHERE auth.uid() IS NOT NULL AND m.user_id=auth.uid() AND s.role IS NOT NULL
  AND c.lifecycle_status = 'active' AND c.retired_at IS NULL
$function$;

-- The access these three already have, restated beside their new bodies.
REVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_list_my_post_targets() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_list_my_post_targets() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_my_club_welcome_messages() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_club_welcome_messages() TO authenticated, service_role;

-- The pilot's owner asks for his own lists. A copy of the schema with no rows
-- still executes both bodies, for an account that belongs to nothing.
-- @probe-for: public.fn_list_my_post_targets
DO $probe$
DECLARE
  v_pilot constant uuid := 'e14bc9f7-736d-425f-8f2c-e78305ebac1d';
  v_owner uuid := COALESCE((SELECT owner_id FROM public.clubs WHERE id = v_pilot),
                           '00000000-0000-0000-0000-000000000000');
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM 1 FROM public.fn_list_my_post_targets() t WHERE t.target_id = v_pilot;
  IF FOUND THEN
    RAISE EXCEPTION 'probe failed: the retired pilot is still a page to post as';
  END IF;
  IF public.fn_my_club_welcome_messages() @> jsonb_build_array(jsonb_build_object('club_id', v_pilot)) THEN
    RAISE EXCEPTION 'probe failed: the retired pilot still has welcome settings';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE
  v_pilot constant uuid := 'e14bc9f7-736d-425f-8f2c-e78305ebac1d';
  v_owner uuid;
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) IS DISTINCT FROM '6bb90fcb820078d8e2a74bf48825ea2a' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for public.hub_my_games(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_list_my_post_targets()'::regprocedure)) IS DISTINCT FROM '0a784d1758a16e59b8181eb890a235a7' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for public.fn_list_my_post_targets()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_my_club_welcome_messages()'::regprocedure)) IS DISTINCT FROM '2724a0652608f64b1c048af164cf82a7' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for public.fn_my_club_welcome_messages()';
  END IF;
  SELECT owner_id INTO v_owner FROM public.clubs WHERE id = v_pilot AND retired_at IS NOT NULL;
  IF v_owner IS NOT NULL
     AND public.hub_my_games(v_owner) -> 'club' ->> 'id' IS NOT DISTINCT FROM v_pilot::text THEN
    RAISE EXCEPTION 'post-apply failed: the retired pilot is still the Hub club';
  END IF;
  IF has_function_privilege('anon', 'public.hub_my_games(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.hub_my_games(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_list_my_post_targets()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_my_club_welcome_messages()', 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply failed: access widened';
  END IF;
END $post$;

COMMIT;
