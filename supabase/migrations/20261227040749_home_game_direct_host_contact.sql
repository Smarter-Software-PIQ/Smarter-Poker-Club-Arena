-- Only the owner keeps a private arrival plan. Approval grants a seat, never an address.
-- @live-proof: md5(pg_get_functiondef('public.generate_home_group_ical(uuid,integer)'::regprocedure)) = '65ea52720eb7d91983ebfaa05e48da8f'
-- @live-proof: md5(pg_get_functiondef('public.get_home_game_tournaments_for_date(date,text,integer)'::regprocedure)) = '085076db5c3713113b295c4b92737af6'
-- @live-proof: md5(pg_get_functiondef('public.get_user_home_games_calendar(uuid,integer)'::regprocedure)) = 'a3bb8a5da10e24daf66c3997c2a1949c'
-- @live-proof: md5(pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure)) = 'd3448fb0f5010d552cfe824ff4580af6'
-- @live-proof: NOT has_column_privilege('authenticated','public.commander_home_games','address','SELECT') AND NOT has_column_privilege('anon','public.commander_home_groups','latitude','SELECT')
-- @live-proof: md5(pg_get_functiondef('public.compute_home_group_quality_score(uuid)'::regprocedure)) = '82d7fe99be9ef52027f86de9b477f106'
-- @live-proof: md5(pg_get_functiondef('public.get_daily_tournaments_unified(date,text,text,boolean,integer,integer)'::regprocedure)) = 'b63ce1e63172932ef025794e49df70bf'
-- @live-proof: md5(pg_get_functiondef('public.get_poker_near_me_unified(numeric,numeric,numeric,boolean,boolean,text,integer,integer)'::regprocedure)) = 'e8471a1a70f2c9dfed0fc21b90829482'
-- @live-proof: md5(pg_get_functiondef('public.rpc_hg_list_public_tournaments(uuid)'::regprocedure)) = '36e546b5b1aed830270b0171b5f5657e'
-- @live-proof: md5(pg_get_functiondef('public.compute_group_vitality_score(uuid)'::regprocedure)) = 'f64fab6e97b995a214bdf26cf6d7d5eb'
-- @live-proof: to_regprocedure('public.hg_general_area(uuid)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';

DO $edit0$
DECLARE s text := pg_get_functiondef('public.generate_home_group_ical(uuid,integer)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM 'a59370ae1d502cee90b90402ab40e180' THEN RAISE EXCEPTION 'generate_home_group_ical changed, requalify'; END IF;
  s := replace(s, $old$COALESCE(v_game.address, v_group.city || ', ' || v_group.state)$old$, $new$concat_ws(', ', v_group.city, v_group.state, 'Contact Host For Address')$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.generate_home_group_ical(uuid,integer)'::regprocedure)) IS DISTINCT FROM '65ea52720eb7d91983ebfaa05e48da8f' THEN RAISE EXCEPTION 'generate_home_group_ical update mismatch'; END IF;
END $edit0$;

DO $edit1$
DECLARE s text := pg_get_functiondef('public.get_home_game_tournaments_for_date(date,text,integer)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '56085da5157082645cd3f4600c277548' THEN RAISE EXCEPTION 'get_home_game_tournaments_for_date changed, requalify'; END IF;
  s := replace(s, $old$g.latitude,
        g.longitude,$old$, $new$NULL::numeric AS latitude,
        NULL::numeric AS longitude,$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.get_home_game_tournaments_for_date(date,text,integer)'::regprocedure)) IS DISTINCT FROM '085076db5c3713113b295c4b92737af6' THEN RAISE EXCEPTION 'get_home_game_tournaments_for_date update mismatch'; END IF;
END $edit1$;

DO $edit2$
DECLARE s text := pg_get_functiondef('public.get_user_home_games_calendar(uuid,integer)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '63046c718e5fcb6f1510b66596965eda' THEN RAISE EXCEPTION 'get_user_home_games_calendar changed, requalify'; END IF;
  s := replace(s, $old$-- Address visibility: show address only if yes-RSVP + member
        CASE$old$ || E' \n' || $old$          WHEN grp.owner_id=p_caller_user_id OR g.host_id=p_caller_user_id THEN g.address
          WHEN g.address_visible_to = 'all' THEN g.address
          WHEN g.address_visible_to = 'approved'$old$ || E' \n' || $old$               AND EXISTS (SELECT 1 FROM commander_home_members m$old$ || E' \n' || $old$                            WHERE m.group_id = g.group_id AND m.user_id = p_caller_user_id$old$ || E' \n' || $old$                              AND m.status='approved') THEN g.address
          WHEN g.address_visible_to = 'rsvp'$old$ || E' \n' || $old$               AND COALESCE(r.response, '') = 'yes' AND EXISTS (SELECT 1 FROM commander_home_members am WHERE am.group_id=g.group_id AND am.user_id=p_caller_user_id AND am.status='approved') THEN g.address
          ELSE NULL$old$ || E' \n' || $old$        END AS address,
        (CASE WHEN grp.owner_id=p_caller_user_id OR g.host_id=p_caller_user_id OR g.address_visible_to = 'all' OR$old$ || E' \n' || $old$                   (g.address_visible_to = 'approved' AND EXISTS (SELECT 1 FROM commander_home_members m WHERE m.group_id = g.group_id AND m.user_id = p_caller_user_id AND m.status='approved')) OR
                   (g.address_visible_to = 'rsvp' AND COALESCE(r.response,'') = 'yes' AND EXISTS (SELECT 1 FROM commander_home_members am WHERE am.group_id=g.group_id AND am.user_id=p_caller_user_id AND am.status='approved')) THEN true ELSE false END) AS address_visible,
        -- notes_for_attendees only if yes-RSVP
        CASE WHEN COALESCE(r.response, '') = 'yes' AND (grp.owner_id=p_caller_user_id OR g.host_id=p_caller_user_id OR EXISTS (SELECT 1 FROM commander_home_members am WHERE am.group_id=g.group_id AND am.user_id=p_caller_user_id AND am.status='approved')) THEN g.notes_for_attendees ELSE NULL END,$old$, $new$NULL::text AS address, false AS address_visible, NULL::text AS notes_for_attendees,$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.get_user_home_games_calendar(uuid,integer)'::regprocedure)) IS DISTINCT FROM 'a3bb8a5da10e24daf66c3997c2a1949c' THEN RAISE EXCEPTION 'get_user_home_games_calendar update mismatch'; END IF;
END $edit2$;

DO $edit3$
DECLARE s text := pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '2febe1c174d03c70e50b5e7c5ee6c484' THEN RAISE EXCEPTION 'hg_planner changed, requalify'; END IF;
  s := replace(s, $old$admitted:=running AND (staff OR helper OR ((plan.hours=0 OR now()>=starts-make_interval(hours=>plan.hours)) AND
     (plan.audience='members' OR (plan.audience='individual' AND viewer=ANY(plan.allowed)) OR
     (plan.audience='confirmed' AND EXISTS(SELECT 1 FROM public.commander_home_rsvps WHERE game_id=p_game AND user_id=viewer AND response='yes' AND is_confirmed)))));$old$, $new$admitted:=running AND viewer=own;$new$);
  s := replace(s, $old$'setup',CASE WHEN staff AND running$old$, $new$'setup',CASE WHEN viewer=own AND running$new$);
  s := replace(s, $old$ELSIF p_action='plan' AND running THEN$old$, $new$ELSIF p_action='plan' AND running AND viewer=own THEN$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM 'd3448fb0f5010d552cfe824ff4580af6' THEN RAISE EXCEPTION 'hg_planner update mismatch'; END IF;
END $edit3$;

-- General area matches the Hub grid. Invoker queries for distance, rank
-- and radius all see the same cell, never a distance to the actual home.
CREATE FUNCTION public.hg_general_area(p_group uuid) RETURNS numeric[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $area$
  SELECT ARRAY[round(g.latitude::numeric * 200) / 200, round(g.longitude::numeric * 200) / 200]
    FROM public.commander_home_groups g
   WHERE g.id = p_group AND g.is_active AND g.is_private IS FALSE
     AND g.latitude BETWEEN -90 AND 90 AND g.longitude BETWEEN -180 AND 180
$area$;
REVOKE ALL ON FUNCTION public.hg_general_area(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_general_area(uuid) TO anon, authenticated, service_role;
INSERT INTO public.ca_browser_definer_allowlist(proname,reason)
VALUES ('hg_general_area','Public discovery reads only the coarse map cell of an active public group. Private locations, exact coordinates, player identity and all writes are excluded.')
ON CONFLICT(proname) DO NOTHING;

DO $compat0$
DECLARE s text := pg_get_functiondef('public.compute_home_group_quality_score(uuid)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '5d5f2302d30ce9078b5cbd97ca5d1d63' THEN RAISE EXCEPTION 'compute_home_group_quality_score changed, requalify'; END IF;
  s := replace(s, $old$SELECT * INTO v_group$old$, $new$SELECT profile_photo_url, description, tagline, city, state, member_count, games_hosted, last_activity_at, created_at, tags, is_private, public.hg_general_area(id) AS area INTO v_group$new$);
  s := replace(s, $old$v_group.location_geog$old$, $new$v_group.area$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.compute_home_group_quality_score(uuid)'::regprocedure)) IS DISTINCT FROM '82d7fe99be9ef52027f86de9b477f106' THEN RAISE EXCEPTION 'compute_home_group_quality_score update mismatch'; END IF;
END $compat0$;

DO $compat1$
DECLARE s text := pg_get_functiondef('public.get_daily_tournaments_unified(date,text,text,boolean,integer,integer)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '31182516272312a108a33c483c143261' THEN RAISE EXCEPTION 'get_daily_tournaments_unified changed, requalify'; END IF;
  s := replace(s, $old$grp.latitude AS venue_lat$old$, $new$NULL::numeric AS venue_lat$new$);
  s := replace(s, $old$grp.longitude AS venue_lng$old$, $new$NULL::numeric AS venue_lng$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.get_daily_tournaments_unified(date,text,text,boolean,integer,integer)'::regprocedure)) IS DISTINCT FROM 'b63ce1e63172932ef025794e49df70bf' THEN RAISE EXCEPTION 'get_daily_tournaments_unified update mismatch'; END IF;
END $compat1$;

DO $compat2$
DECLARE s text := pg_get_functiondef('public.get_poker_near_me_unified(numeric,numeric,numeric,boolean,boolean,text,integer,integer)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '069dfb2e09bc21c57f7e0940749802d0' THEN RAISE EXCEPTION 'get_poker_near_me_unified changed, requalify'; END IF;
  s := replace(s, $old$grp.latitude::numeric, grp.longitude::numeric$old$, $new$area.point[1], area.point[2]$new$);
  s := replace(s, $old$grp.location_geog IS NOT NULL$old$, $new$area.point IS NOT NULL$new$);
  s := replace(s, $old$grp.location_geog$old$, $new$ST_SetSRID(ST_MakePoint(area.point[2], area.point[1]),4326)::geography$new$);
  s := replace(s, $old$FROM commander_home_groups grp$old$, $new$FROM commander_home_groups grp
        CROSS JOIN LATERAL (SELECT public.hg_general_area(grp.id) AS point OFFSET 0) area$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.get_poker_near_me_unified(numeric,numeric,numeric,boolean,boolean,text,integer,integer)'::regprocedure)) IS DISTINCT FROM 'e8471a1a70f2c9dfed0fc21b90829482' THEN RAISE EXCEPTION 'get_poker_near_me_unified update mismatch'; END IF;
END $compat2$;

DO $compat3$
DECLARE s text := pg_get_functiondef('public.rpc_hg_list_public_tournaments(uuid)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '4dd7a62a316ec80e71b3405724ce432c' THEN RAISE EXCEPTION 'rpc_hg_list_public_tournaments changed, requalify'; END IF;
  s := replace(s, $old$CASE WHEN g.address_visible_to = 'all' THEN g.address ELSE NULL END$old$, $new$NULL::text$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.rpc_hg_list_public_tournaments(uuid)'::regprocedure)) IS DISTINCT FROM '36e546b5b1aed830270b0171b5f5657e' THEN RAISE EXCEPTION 'rpc_hg_list_public_tournaments update mismatch'; END IF;
END $compat3$;

DO $compat4$
DECLARE s text := pg_get_functiondef('public.compute_group_vitality_score(uuid)'::regprocedure);
BEGIN
  IF md5(s) IS DISTINCT FROM '24263744dc0afff59a20145daad916e5' THEN RAISE EXCEPTION 'compute_group_vitality_score changed, requalify'; END IF;
  s := replace(s, $old$SELECT * INTO v_group$old$, $new$SELECT last_activity_at, created_at INTO v_group$new$);
  EXECUTE s;
  IF md5(pg_get_functiondef('public.compute_group_vitality_score(uuid)'::regprocedure)) IS DISTINCT FROM 'f64fab6e97b995a214bdf26cf6d7d5eb' THEN RAISE EXCEPTION 'compute_group_vitality_score update mismatch'; END IF;
END $compat4$;

-- @probe-for: public.rpc_hg_list_public_tournaments
DO $probe$
BEGIN
  IF public.rpc_hg_list_public_tournaments(gen_random_uuid()) IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'Unexpected tournament'; END IF;
  IF public.hg_general_area(gen_random_uuid()) IS NOT NULL THEN RAISE EXCEPTION 'Unexpected location'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Preserve RLS and service-role access. Browser roles receive no street, arrival or point fields.
REVOKE SELECT ON public.commander_home_games FROM anon, authenticated;
GRANT SELECT (id, group_id, host_id, title, description, game_type, stakes, buyin_min, buyin_max, scheduled_date, start_time, end_time, address_visible_to, max_players, min_players, rsvp_yes, rsvp_maybe, rsvp_no, waitlist_count, status, allow_guests, guest_limit, food_drinks, special_rules, settings, created_at, updated_at, schedule_days, social_page_id, neighborhood, format, cover_photo_url, cancelled_at, cancelled_by, cancellation_reason, rsvp_closes_at, rsvps_closed, timezone, starting_stack, structure) ON public.commander_home_games TO authenticated;
GRANT SELECT (id, group_id, host_id, title, description, scheduled_date, start_time, buyin_min, buyin_max, stakes, game_type, format, max_players, rsvp_yes, status) ON public.commander_home_games TO anon; -- security-ok: Narrow the existing whole-table read to the columns used by public directory, staff lookup and tournament invokers. RLS still restricts rows. No street, point, settings or invitation data.
REVOKE SELECT ON public.commander_home_groups FROM anon, authenticated;
GRANT SELECT (id, name, description, owner_id, club_code, invite_code, qr_code_url, is_private, requires_approval, city, state, zip_code, default_game_type, default_stakes, typical_buyin_min, typical_buyin_max, max_players, typical_day, typical_time, frequency, member_count, games_hosted, settings, is_active, created_at, updated_at, cover_photo_url, profile_photo_url, tagline, last_activity_at, inactivity_warning_sent_at, inactivity_hidden_sent_at, visibility_override_until, tags, share_click_count, view_count, promoted_to_club_id, promotion_requested_at, promotion_approved_at, messenger_conversation_id, search_vector, auto_generate_games, auto_generate_weeks_ahead, auto_ban_after_flakes, is_21_plus, is_charity, charity_beneficiary, smoking_policy, quality_score, vitality_score, vitality_refreshed_at, timezone, vouch_count, contact_phone, website_url) ON public.commander_home_groups TO authenticated;
GRANT SELECT (id, owner_id, name, city, state, profile_photo_url, last_activity_at, visibility_override_until, is_private, is_active, created_at, default_stakes, default_game_type, member_count, games_hosted, tagline, quality_score, vitality_score, search_vector, tags) ON public.commander_home_groups TO anon; -- security-ok: Narrow the existing whole-table read to the columns used by public directory, staff lookup and tournament invokers. RLS still restricts rows. No street, point, settings or invitation data.

-- @probe-for: public.generate_home_group_ical
DO $probe$
BEGIN
  IF public.generate_home_group_ical(gen_random_uuid(),1) IS DISTINCT FROM '' THEN RAISE EXCEPTION 'Unexpected group'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.get_home_game_tournaments_for_date
DO $probe$
BEGIN
  PERFORM public.get_home_game_tournaments_for_date('1900-01-01'::date,NULL,45);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.get_user_home_games_calendar
DO $probe$
BEGIN
  BEGIN
    PERFORM public.get_user_home_games_calendar(gen_random_uuid());
    RAISE EXCEPTION 'Expected authentication check';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'UNAUTHORIZED' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_planner
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_planner(gen_random_uuid());
    RAISE EXCEPTION 'Expected authentication check';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVALID_REQUEST' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.compute_home_group_quality_score
DO $probe$
BEGIN
  PERFORM public.compute_home_group_quality_score(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.get_daily_tournaments_unified
DO $probe$
BEGIN
  PERFORM public.get_daily_tournaments_unified('1900-01-01'::date,'ZZ',NULL,true,45,1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.get_poker_near_me_unified
DO $probe$
BEGIN
  PERFORM public.get_poker_near_me_unified(0,0,1,false,true,'ZZ',45,1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.compute_group_vitality_score
DO $probe$
BEGIN
  PERFORM public.compute_group_vitality_score(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $privacy$
DECLARE actor text; col text;
BEGIN
  IF has_column_privilege('anon','public.commander_home_groups','invite_code','SELECT')
     OR has_column_privilege('anon','public.commander_home_groups','settings','SELECT')
     OR has_column_privilege('anon','public.commander_home_games','settings','SELECT') THEN
    RAISE EXCEPTION 'Anonymous reads must exclude invitation codes and settings';
  END IF;
  FOREACH actor IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH col IN ARRAY ARRAY['address','location_notes','notes_for_attendees','approximate_lat','approximate_lng'] LOOP
      IF has_column_privilege(actor,'public.commander_home_games',col,'SELECT') THEN
        RAISE EXCEPTION 'Private game field still readable by %: %',actor,col;
      END IF;
    END LOOP;
    FOREACH col IN ARRAY ARRAY['latitude','longitude','location_geog'] LOOP
      IF has_column_privilege(actor,'public.commander_home_groups',col,'SELECT') THEN
        RAISE EXCEPTION 'Private group field still readable by %: %',actor,col;
      END IF;
    END LOOP;
    IF NOT has_column_privilege(actor,'public.commander_home_groups','city','SELECT') THEN
      RAISE EXCEPTION 'General location unavailable';
    END IF;
  END LOOP;
END $privacy$;

COMMIT;
