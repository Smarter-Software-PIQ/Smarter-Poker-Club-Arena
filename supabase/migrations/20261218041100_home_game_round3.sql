-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_join_guard()'::regprocedure)) = 'fb9add9386c695000e378b7fde68c8a0'
-- @live-proof: md5(pg_get_functiondef('public.hg_listing(uuid,jsonb)'::regprocedure)) = '0d790218e958da19be8dbe901e2a3ed8'
-- @live-proof: md5(pg_get_functiondef('public.hg_night_directory(uuid[])'::regprocedure)) = '2a92ada1c957f3eac9c98b3e8438f777'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_account_leaves(uuid,boolean)'::regprocedure)) = 'c5cf2786f2170d577b3d7dc5d56dc278'
-- @live-proof: md5(pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure)) = '2febe1c174d03c70e50b5e7c5ee6c484'
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)'::regprocedure)) = '10e5bd986155a907d98320824f359c2f'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_trust_limit(text)'::regprocedure)) = 'b7b4fd56205b2902fa9942c370b2bf19'
-- @live-proof: md5(pg_get_functiondef('public.hg_plan_ops()'::regprocedure)) = '8295aa618e695f8072bab7817dbad0cd'
-- @live-proof: md5(pg_get_functiondef('public.hg_desk_ops()'::regprocedure)) = '25a894039a87ca050ffda5b6c59e3db2'
-- @live-proof: md5(pg_get_functiondef('public.hg_journey_ops(integer)'::regprocedure)) = '510a27452873c23a649da0bc82c3de59'
-- @live-proof: md5(pg_get_functiondef('public.hg_daily_summary(date)'::regprocedure)) = '9741c045c73afdf3b82566035ac199c9'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_expire_old_rows()'::regprocedure)) = 'aebb8b774f5c20b896aede44effda0ae'
-- @live-proof: to_regprocedure('public.hg_safety_alert(uuid,text,text)') IS NOT NULL AND to_regprocedure('public.hg_transfer_group(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.hg_my_data_export()') IS NOT NULL
--
-- TIER:    3
-- AFFECTS: new trigger a_hg_group_gates on commander_home_groups; new
--          functions (see below); twelve installed bodies edited in place,
--          each pinned by md5 on both sides.
-- NEEDS:   20261218041000_home_game_round3_schema, 20261218020023_home_game_feature_switches
--          (hg_feature_on, hg_expire_old_rows).
--
-- WHAT WAS WRONG: before strangers join games at people's homes, staff could
-- not pause new groups or join requests, anyone could list a public game
-- without a verified phone, nothing recorded who saw a game's address,
-- players and hosts could not rate each other, a player at a game had no
-- urgent way to reach staff, a host could not flag someone who looked
-- underage, a departing owner's group closed even with a co-host ready, and
-- a player could not download their Home Games data. The release check's
-- private group also counted in the operations figures and kept every
-- cancelled test game.
--
-- WHAT THIS CHANGES:
--   1. Switches: hg_group_gates refuses a new group while 'new_groups' is
--      paused; hg_join_guard refuses a join request while 'joins' is paused
--      (FEATURE_PAUSED, DETAIL names the switch). Games and seats are untouched.
--   2. Verified hosts: a group becomes public (insert or is_private false)
--      or listed (hg_listing) only when its owner has profiles.phone_verified
--      (HOST_VERIFICATION_REQUIRED). hg_night_directory and hg_hosts_verified
--      return host_verified for the badge. Existing public groups stay public.
--   3. Address views: hg_planner records each admitted reader of the arrival
--      details once per day; routes record theirs through the service-role
--      hg_note_address_view; hosts read hg_address_view_log.
--   4. Reputation: hg_rate between the host and players who attended a
--      finished game within seven days; hg_reputation for the player, hosts of
--      groups they belong to, or staff.
--   5. Safety: hg_safety_alert pages staff at once (source home-games-safety,
--      critical); hg_resolve_safety_alert records the resolved twin.
--   6. Age flags: hg_flag_underage by the owner or a co-host; while a flag is
--      open hg_join_guard refuses joins (AGE_REVIEW_PENDING), after a
--      confirmed review always (UNDERAGE_ACCOUNT); hg_review_age_flag is staff only.
--   7. Ownership: hg_transfer_group to an approved co-host; hg_account_leaves
--      now passes active groups to the longest-standing co-host and moves
--      their open games to that host before closing anything.
--   8. Export: hg_my_data_export (the caller's own memberships, replies,
--      seats, posts, comments, messages, ratings given, safety reports and
--      terms; nothing written about them) and hg_host_roster_export.
--   9. Sweep: hg_expire_old_rows also removes address views after 400 days
--      and the release check's cancelled games and notices after three days;
--      probe.smarter.poker never receives an alert or rakeback email.
--  10. The operations and daily figures leave out the release check's group
--      (settings.qualification_fixture set by the service-marked fixture owner).
-- New refusal codes (P0001, whole message, with a HINT): FEATURE_PAUSED,
-- HOST_VERIFICATION_REQUIRED, AGE_REVIEW_PENDING, UNDERAGE_ACCOUNT,
-- RATING_CLOSED, RATING_NOT_ALLOWED, INVALID_RATING, NOT_GAME_DAY,
-- MEMBERS_ONLY, INVALID_REPORT, NOT_ALLOWED, NOT_A_MEMBER, OWNER_REQUIRED,
-- TARGET_NOT_COHOST, GROUP_UNAVAILABLE, GAME_UNAVAILABLE, ALERT_UNAVAILABLE,
-- FLAG_UNAVAILABLE, AUTH_REQUIRED, INVALID_REQUEST; RATE_LIMITED gains the
-- kinds safety, feedback and age_flag.
-- periodic-work: none added (the sweep rides hg_ops_watch).
-- @probe-exempt: smarter_private.hg_join_guard is a trigger function and cannot be called directly; World Hub's PostgreSQL test fires it.
--
-- UNDO: reinstall the twelve pre-images (md5s in the pre-flight below),
-- drop trigger a_hg_group_gates and the new functions.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_age_flags') IS NULL OR to_regprocedure('smarter_private.hg_feature_on(text)') IS NULL
     OR to_regprocedure('smarter_private.hg_expire_old_rows()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218041000 and 20261218020023 first';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_join_guard()'::regprocedure)) IS DISTINCT FROM '61ef5788d426a3578e1115cb943d2a8b' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_join_guard()';
  END IF;
  IF md5(pg_get_functiondef('public.hg_listing(uuid,jsonb)'::regprocedure)) IS DISTINCT FROM '9c9d5309d15ffa5c8e3b6a3dc5854d6f' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_listing(uuid,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.hg_night_directory(uuid[])'::regprocedure)) IS DISTINCT FROM 'b52fd8aa67b76111c30041b089bdff51' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_night_directory(uuid[])';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_account_leaves(uuid,boolean)'::regprocedure)) IS DISTINCT FROM 'ad2c062ba74e47b8ee5188e426797021' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_account_leaves(uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '636c338e51d36d8205286f0c957e3d6a' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_planner(uuid,uuid,text,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)'::regprocedure)) IS DISTINCT FROM 'a57bbb265eeb85e1ffcd001637102931' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_trust_limit(text)'::regprocedure)) IS DISTINCT FROM '0e72e7c68cb1e2edbcca05cc7ba251e6' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_trust_limit(text)';
  END IF;
  IF md5(pg_get_functiondef('public.hg_plan_ops()'::regprocedure)) IS DISTINCT FROM '0bc48677583e906449b7308910d77cca' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_plan_ops()';
  END IF;
  IF md5(pg_get_functiondef('public.hg_desk_ops()'::regprocedure)) IS DISTINCT FROM '199a4556ec9f0b3e8c54ccfacf50d3dd' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_desk_ops()';
  END IF;
  IF md5(pg_get_functiondef('public.hg_journey_ops(integer)'::regprocedure)) IS DISTINCT FROM '17d84801b1fb4ba8c1d17725d18a9a5a' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_journey_ops(integer)';
  END IF;
  IF md5(pg_get_functiondef('public.hg_daily_summary(date)'::regprocedure)) IS DISTINCT FROM 'cfbce8ad989457f79b92ac956d3e93fb' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_daily_summary(date)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_expire_old_rows()'::regprocedure)) IS DISTINCT FROM 'c42e421eb1e20a536992c406b175afba' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_expire_old_rows()';
  END IF;
END $pre$;

-- ── Helpers ─────────────────────────────────────────────────────────────────
CREATE FUNCTION smarter_private.hg_host_verified(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT coalesce((SELECT p.phone_verified IS TRUE FROM public.profiles p WHERE p.id = p_user), false)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_host_verified(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.hg_is_fixture_group(p_group uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT EXISTS (SELECT 1 FROM public.commander_home_groups g JOIN auth.users u ON u.id = g.owner_id
  WHERE g.id = p_group AND g.settings->>'qualification_fixture' = 'true'
    AND u.raw_app_meta_data->>'home_games_qualification_fixture' = 'true')
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_is_fixture_group(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.hg_log_address_view(p_game uuid, p_viewer uuid, p_source text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF p_game IS NULL OR p_viewer IS NULL THEN RETURN; END IF;
 INSERT INTO public.hg_address_views(game_id, viewer, source) VALUES (p_game, p_viewer, p_source)
 ON CONFLICT (game_id, viewer, day) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_log_address_view(uuid,uuid,text) FROM PUBLIC, anon, authenticated;

-- New groups can be paused; a public group needs a host with a verified phone.
CREATE FUNCTION smarter_private.hg_group_gates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF TG_OP = 'INSERT' AND NOT smarter_private.hg_feature_on('new_groups') THEN
   RAISE EXCEPTION 'FEATURE_PAUSED' USING ERRCODE='P0001', DETAIL = 'new_groups',
     HINT = 'New Home Game Groups Are Paused For A Moment. Try Again Later';
 END IF;
 IF NEW.is_private IS FALSE AND (TG_OP = 'INSERT' OR OLD.is_private IS NOT FALSE)
    AND NEW.owner_id IS NOT NULL AND NOT smarter_private.hg_host_verified(NEW.owner_id) THEN
   RAISE EXCEPTION 'HOST_VERIFICATION_REQUIRED' USING ERRCODE='P0001',
     HINT = 'Verify Your Phone Number Before Making Your Home Game Public';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_group_gates() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER a_hg_group_gates BEFORE INSERT OR UPDATE OF is_private ON public.commander_home_groups
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_group_gates();

-- Ownership moves with the same steps as transfer_home_group_ownership.
CREATE FUNCTION smarter_private.hg_move_ownership(p_group uuid, p_to uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE old_owner uuid; group_name text;
BEGIN
 SELECT owner_id, name INTO old_owner, group_name FROM public.commander_home_groups WHERE id = p_group FOR UPDATE;
 IF old_owner IS NULL OR old_owner = p_to THEN RETURN; END IF;
 UPDATE public.commander_home_groups SET owner_id = p_to, updated_at = now() WHERE id = p_group;
 UPDATE public.commander_home_members SET role = 'admin' WHERE group_id = p_group AND user_id = old_owner;
 UPDATE public.commander_home_members SET role = 'owner' WHERE group_id = p_group AND user_id = p_to;
 INSERT INTO public.commander_home_audit_log(group_id, actor_id, target_type, target_id, action, metadata)
 VALUES (p_group, p_actor, 'group', p_group, 'ownership_transferred',
         jsonb_build_object('from_user', old_owner, 'to_user', p_to));
 BEGIN
   PERFORM public.fn_emit_home_notification(p_to, 'home_group_ownership_transferred', 'You''re The New Owner',
     'Ownership Of ' || coalesce(group_name, 'A Home Game') || ' Was Passed To You.',
     '/hub/home-games/group/' || p_group::text, jsonb_build_object('group_id', p_group, 'previous_owner', old_owner), NULL);
 EXCEPTION WHEN OTHERS THEN
   RAISE WARNING 'ownership notice failed: %', SQLERRM;
 END;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_move_ownership(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

-- A departing owner's active groups pass to the longest-standing co-host.
CREATE FUNCTION smarter_private.hg_pass_groups_on(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE g record; heir uuid; moved integer := 0;
BEGIN
 FOR g IN SELECT id FROM public.commander_home_groups WHERE owner_id = p_user AND is_active ORDER BY id FOR UPDATE LOOP
   SELECT m.user_id INTO heir FROM public.commander_home_members m
    WHERE m.group_id = g.id AND m.user_id IS NOT NULL AND m.user_id <> p_user AND m.status = 'approved'
      AND m.banned_at IS NULL AND (m.role = 'admin' OR m.can_host IS TRUE)
    ORDER BY coalesce(m.joined_at, m.created_at), m.id LIMIT 1;
   CONTINUE WHEN heir IS NULL;
   PERFORM smarter_private.hg_move_ownership(g.id, heir, NULL);
   UPDATE public.commander_home_games SET host_id = heir
    WHERE group_id = g.id AND host_id = p_user AND status IN ('draft','scheduled','confirmed','in_progress');
   moved := moved + 1;
 END LOOP;
 RETURN moved;
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_pass_groups_on(uuid) FROM PUBLIC, anon, authenticated;

-- Attended a game: checked in, or seated or arrived at a numbered seat.
CREATE FUNCTION smarter_private.hg_attended(p_game uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT EXISTS (SELECT 1 FROM public.commander_home_rsvps r WHERE r.game_id = p_game AND r.user_id = p_user AND r.checked_in_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.commander_home_seat_reservations s WHERE s.seat_event_id = p_game AND s.user_id = p_user
       AND (s.seated_at IS NOT NULL OR s.arrival_at IS NOT NULL OR s.status = 'seated'))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_attended(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- ── Public calls ────────────────────────────────────────────────────────────
-- Which listed groups have a host with a verified phone (the directory badge).
CREATE FUNCTION public.hg_hosts_verified(p_groups uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT coalesce(jsonb_object_agg(g.id, smarter_private.hg_host_verified(g.owner_id)), '{}'::jsonb)
 FROM public.commander_home_groups g
 WHERE cardinality(p_groups) <= 200 AND g.id = ANY (p_groups) AND g.is_active AND g.is_private IS FALSE
$$;
REVOKE ALL ON FUNCTION public.hg_hosts_verified(uuid[]) FROM PUBLIC, anon;

-- Who saw a game's address: the group's owner and co-hosts, or staff.
CREATE FUNCTION public.hg_address_view_log(p_game uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); grp uuid;
BEGIN
 SELECT group_id INTO grp FROM public.commander_home_games WHERE id = p_game;
 IF grp IS NULL THEN RAISE EXCEPTION 'GAME_UNAVAILABLE' USING ERRCODE='P0001', HINT = 'This Game Is No Longer Available'; END IF;
 IF coalesce(auth.role(), '') <> 'service_role' AND (caller IS NULL OR NOT smarter_private.hg_alert_staff(grp, caller)) THEN
   RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE='P0001', HINT = 'Only The Host And Co-Hosts Can See Who Viewed The Address';
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('viewer', v.viewer, 'name', public.fn_hg_caller_display_name(v.viewer),
   'source', v.source, 'viewedAt', v.viewed_at) ORDER BY v.viewed_at DESC), '[]'::jsonb)
   FROM (SELECT * FROM public.hg_address_views WHERE game_id = p_game ORDER BY viewed_at DESC LIMIT 500) v);
END $$;
REVOKE ALL ON FUNCTION public.hg_address_view_log(uuid) FROM PUBLIC, anon;

-- Routes that show an address with the service role record it here.
CREATE FUNCTION public.hg_note_address_view(p_game uuid, p_viewer uuid, p_source text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF p_source NOT IN ('event','calendar','route') THEN
   RAISE EXCEPTION 'INVALID_SOURCE' USING ERRCODE='22023';
 END IF;
 PERFORM smarter_private.hg_log_address_view(p_game, p_viewer, p_source);
END $$;
REVOKE ALL ON FUNCTION public.hg_note_address_view(uuid,uuid,text) FROM PUBLIC, anon, authenticated;

-- A thumbs up or down between the host and a player who attended a finished game.
CREATE FUNCTION public.hg_rate(p_game uuid, p_user uuid, p_up boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); e public.commander_home_games; host uuid; allowed boolean;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Rate A Game'; END IF;
 IF p_game IS NULL OR p_user IS NULL OR p_up IS NULL OR p_user = caller THEN
   RAISE EXCEPTION 'INVALID_RATING' USING ERRCODE='P0001', HINT = 'Choose Someone From The Game To Rate';
 END IF;
 SELECT * INTO e FROM public.commander_home_games WHERE id = p_game;
 IF NOT FOUND OR e.status <> 'completed' OR e.scheduled_date < current_date - 7 THEN
   RAISE EXCEPTION 'RATING_CLOSED' USING ERRCODE='P0001', HINT = 'Ratings Open When A Game Finishes And Close After Seven Days';
 END IF;
 host := coalesce(e.host_id, (SELECT owner_id FROM public.commander_home_groups WHERE id = e.group_id));
 allowed := (caller = host AND smarter_private.hg_attended(p_game, p_user))
         OR (p_user = host AND smarter_private.hg_attended(p_game, caller));
 IF NOT allowed THEN
   RAISE EXCEPTION 'RATING_NOT_ALLOWED' USING ERRCODE='P0001', HINT = 'Only The Host And Players Who Attended Can Rate Each Other';
 END IF;
 PERFORM smarter_private.hg_trust_take('feedback', caller);
 INSERT INTO public.hg_game_feedback(game_id, from_user, to_user, up) VALUES (p_game, caller, p_user, p_up)
 ON CONFLICT (game_id, from_user, to_user) DO UPDATE SET up = EXCLUDED.up, created_at = now();
 RETURN jsonb_build_object('game', p_game, 'user', p_user, 'up', p_up);
END $$;
REVOKE ALL ON FUNCTION public.hg_rate(uuid,uuid,boolean) FROM PUBLIC, anon;

-- Ratings, games attended and no-shows: for the player, a host they asked, or staff.
CREATE FUNCTION public.hg_reputation(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='22023'; END IF;
 IF coalesce(auth.role(), '') <> 'service_role' AND (caller IS NULL OR (caller <> p_user AND NOT EXISTS (
     SELECT 1 FROM public.commander_home_members m WHERE m.user_id = p_user
       AND smarter_private.hg_alert_staff(m.group_id, caller)))) THEN
   RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE='P0001', HINT = 'Only Hosts Of This Player''s Groups Can See Their Record';
 END IF;
 RETURN jsonb_build_object(
   'up', (SELECT count(*) FROM public.hg_game_feedback WHERE to_user = p_user AND up),
   'down', (SELECT count(*) FROM public.hg_game_feedback WHERE to_user = p_user AND NOT up),
   'games', (SELECT count(DISTINCT game_id) FROM public.commander_home_rsvps WHERE user_id = p_user AND checked_in_at IS NOT NULL),
   'no_shows', (SELECT count(*) FROM public.commander_home_seat_reservations WHERE user_id = p_user AND status = 'no_show')
             + (SELECT count(*) FROM public.commander_home_rsvps WHERE user_id = p_user AND flaked IS TRUE));
END $$;
REVOKE ALL ON FUNCTION public.hg_reputation(uuid) FROM PUBLIC, anon;

-- A player's urgent report on game day: staff are paged at once.
CREATE FUNCTION public.hg_safety_alert(p_game uuid, p_kind text, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); e public.commander_home_games; g public.commander_home_groups; today date; row_ public.hg_safety_alerts; evt bigint;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Report A Problem'; END IF;
 IF p_kind IS NULL OR p_kind NOT IN ('unsafe','emergency','other') OR length(coalesce(p_note, '')) > 500 THEN
   RAISE EXCEPTION 'INVALID_REPORT' USING ERRCODE='P0001', HINT = 'Choose A Reason And Keep The Note Under 500 Characters';
 END IF;
 SELECT * INTO e FROM public.commander_home_games WHERE id = p_game;
 SELECT * INTO g FROM public.commander_home_groups WHERE id = e.group_id;
 IF e.id IS NULL OR g.id IS NULL OR NOT (g.owner_id = caller OR EXISTS (SELECT 1 FROM public.commander_home_members m
     WHERE m.group_id = g.id AND m.user_id = caller AND m.status = 'approved' AND m.banned_at IS NULL)) THEN
   RAISE EXCEPTION 'MEMBERS_ONLY' USING ERRCODE='P0001', HINT = 'Only Members Of This Home Game Can Report A Problem';
 END IF;
 today := (now() AT TIME ZONE coalesce(nullif(e.timezone, ''), nullif(g.timezone, ''), 'America/Chicago'))::date;
 IF e.status = 'cancelled' OR e.scheduled_date NOT BETWEEN today - 1 AND today THEN
   RAISE EXCEPTION 'NOT_GAME_DAY' USING ERRCODE='P0001', HINT = 'Safety Reports Open On The Day Of The Game. For Anything Else Use Report Listing';
 END IF;
 PERFORM smarter_private.hg_trust_take('safety', caller);
 INSERT INTO public.hg_safety_alerts(game_id, user_id, kind, note) VALUES (p_game, caller, p_kind, nullif(trim(p_note), ''))
 RETURNING * INTO row_;
 evt := public.fn_record_operational_alert('home-games-safety', 'safety:' || row_.id, 'HomeGameSafetyAlert', 'firing', 'critical',
   jsonb_build_object('alert', row_.id, 'game', p_game, 'group', g.id, 'kind', p_kind, 'note', row_.note,
     'summary', 'A player reported a ' || p_kind || ' problem at a Home Game', 'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
 UPDATE public.hg_safety_alerts SET alert_event_id = evt WHERE id = row_.id;
 RETURN jsonb_build_object('id', row_.id, 'createdAt', row_.created_at);
END $$;
REVOKE ALL ON FUNCTION public.hg_safety_alert(uuid,text,text) FROM PUBLIC, anon;

-- Staff close a safety report or an age flag's page: the resolved twin clears it.
CREATE FUNCTION smarter_private.hg_resolve_page(p_source text, p_name text, p_event bigint, p_staff uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE key_ text;
BEGIN
 SELECT event_key INTO key_ FROM public.operational_alert_events WHERE id = p_event AND source = p_source AND status = 'firing';
 IF key_ IS NULL THEN RETURN; END IF;
 PERFORM public.fn_record_operational_alert(p_source, key_ || ':resolved', p_name, 'resolved', 'warning',
   jsonb_build_object('resolves', p_event, 'resolved_by', p_staff, 'summary', p_name || ' reviewed by staff',
     'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
 UPDATE public.operational_alert_events SET status = 'resolved',
   payload = payload || jsonb_build_object('resolved_at', now(), 'resolved_by', 'home-games staff review')
  WHERE id = p_event AND status = 'firing';
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_resolve_page(text,text,bigint,uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.hg_resolve_safety_alert(p_alert uuid, p_staff uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE row_ public.hg_safety_alerts;
BEGIN
 IF p_alert IS NULL OR p_staff IS NULL THEN RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='22023'; END IF;
 UPDATE public.hg_safety_alerts SET resolved_at = now(), resolved_by = p_staff
  WHERE id = p_alert AND resolved_at IS NULL RETURNING * INTO row_;
 IF NOT FOUND THEN RAISE EXCEPTION 'ALERT_UNAVAILABLE' USING ERRCODE='P0001', HINT = 'This Report Was Already Resolved'; END IF;
 PERFORM smarter_private.hg_resolve_page('home-games-safety', 'HomeGameSafetyAlert', row_.alert_event_id, p_staff);
 RETURN to_jsonb(row_);
END $$;
REVOKE ALL ON FUNCTION public.hg_resolve_safety_alert(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- A host or co-host flags a player who looked underage; joins stop until staff review.
CREATE FUNCTION public.hg_flag_underage(p_group uuid, p_user uuid, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); flag_id uuid; evt bigint;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Flag A Player'; END IF;
 IF p_user IS NULL OR p_user = caller OR length(coalesce(p_note, '')) > 500 THEN
   RAISE EXCEPTION 'INVALID_REPORT' USING ERRCODE='P0001', HINT = 'Choose A Player And Keep The Note Under 500 Characters';
 END IF;
 IF NOT smarter_private.hg_alert_staff(p_group, caller) THEN
   RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE='P0001', HINT = 'Only The Host And Co-Hosts Can Flag A Player';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.commander_home_members WHERE group_id = p_group AND user_id = p_user) THEN
   RAISE EXCEPTION 'NOT_A_MEMBER' USING ERRCODE='P0001', HINT = 'This Player Has Not Asked To Join Your Home Game';
 END IF;
 SELECT id INTO flag_id FROM public.hg_age_flags WHERE user_id = p_user AND group_id = p_group AND reviewed_at IS NULL;
 IF flag_id IS NOT NULL THEN RETURN jsonb_build_object('id', flag_id, 'existing', true); END IF;
 PERFORM smarter_private.hg_trust_take('age_flag', caller);
 INSERT INTO public.hg_age_flags(user_id, group_id, flagged_by, note) VALUES (p_user, p_group, caller, nullif(trim(p_note), ''))
 RETURNING id INTO flag_id;
 evt := public.fn_record_operational_alert('home-games-safety', 'age-flag:' || flag_id, 'HomeGameAgeFlag', 'firing', 'warning',
   jsonb_build_object('flag', flag_id, 'group', p_group, 'user', p_user,
     'summary', 'A host flagged a player who may be underage; joins are held until review',
     'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
 UPDATE public.hg_age_flags SET alert_event_id = evt WHERE id = flag_id;
 RETURN jsonb_build_object('id', flag_id, 'existing', false);
END $$;
REVOKE ALL ON FUNCTION public.hg_flag_underage(uuid,uuid,text) FROM PUBLIC, anon;

CREATE FUNCTION public.hg_review_age_flag(p_flag uuid, p_outcome text, p_staff uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE row_ public.hg_age_flags;
BEGIN
 IF p_flag IS NULL OR p_staff IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('cleared','confirmed') THEN
   RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='22023';
 END IF;
 UPDATE public.hg_age_flags SET reviewed_at = now(), reviewed_by = p_staff, outcome = p_outcome
  WHERE id = p_flag AND reviewed_at IS NULL RETURNING * INTO row_;
 IF NOT FOUND THEN RAISE EXCEPTION 'FLAG_UNAVAILABLE' USING ERRCODE='P0001', HINT = 'This Flag Was Already Reviewed'; END IF;
 PERFORM smarter_private.hg_resolve_page('home-games-safety', 'HomeGameAgeFlag', row_.alert_event_id, p_staff);
 RETURN to_jsonb(row_);
END $$;
REVOKE ALL ON FUNCTION public.hg_review_age_flag(uuid,text,uuid) FROM PUBLIC, anon, authenticated;

-- The owner, or staff, hands the group to an approved co-host.
CREATE FUNCTION public.hg_transfer_group(p_group uuid, p_to_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); own uuid; staff boolean := coalesce(auth.role(), '') = 'service_role';
BEGIN
 SELECT owner_id INTO own FROM public.commander_home_groups WHERE id = p_group AND is_active;
 IF own IS NULL THEN RAISE EXCEPTION 'GROUP_UNAVAILABLE' USING ERRCODE='P0001', HINT = 'This Home Game Is No Longer Active'; END IF;
 IF NOT staff AND (caller IS NULL OR caller <> own) THEN
   RAISE EXCEPTION 'OWNER_REQUIRED' USING ERRCODE='P0001', HINT = 'Only The Owner Can Hand Over This Home Game';
 END IF;
 IF p_to_user IS NULL OR p_to_user = own THEN
   RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='P0001', HINT = 'Choose A Co-Host To Hand The Home Game To';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.commander_home_members m WHERE m.group_id = p_group AND m.user_id = p_to_user
     AND m.status = 'approved' AND m.banned_at IS NULL AND (m.role = 'admin' OR m.can_host IS TRUE)) THEN
   RAISE EXCEPTION 'TARGET_NOT_COHOST' USING ERRCODE='P0001', HINT = 'Make This Member A Co-Host First, Then Hand Over The Game';
 END IF;
 PERFORM smarter_private.hg_move_ownership(p_group, p_to_user, coalesce(caller, own));
 RETURN jsonb_build_object('group', p_group, 'previousOwner', own, 'owner', p_to_user);
END $$;
REVOKE ALL ON FUNCTION public.hg_transfer_group(uuid,uuid) FROM PUBLIC, anon;

-- Everything a player put into Home Games, for them to download.
CREATE FUNCTION public.hg_my_data_export() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Download Your Data'; END IF;
 RETURN jsonb_build_object('generatedAt', now(), 'user', caller,
  'memberships', (SELECT coalesce(jsonb_agg(jsonb_build_object('groupId', g.id, 'group', g.name, 'role', m.role, 'status', m.status,
      'joinedAt', coalesce(m.joined_at, m.created_at), 'gamesAttended', m.games_attended) ORDER BY m.created_at), '[]'::jsonb)
     FROM public.commander_home_members m JOIN public.commander_home_groups g ON g.id = m.group_id WHERE m.user_id = caller),
  'rsvps', (SELECT coalesce(jsonb_agg(jsonb_build_object('gameId', e.id, 'groupId', e.group_id, 'title', e.title, 'date', e.scheduled_date,
      'response', r.response, 'respondedAt', r.responded_at, 'checkedInAt', r.checked_in_at) ORDER BY e.scheduled_date), '[]'::jsonb)
     FROM public.commander_home_rsvps r JOIN public.commander_home_games e ON e.id = r.game_id WHERE r.user_id = caller),
  'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object('gameId', s.seat_event_id, 'seat', s.seat_number, 'status', s.status,
      'claimedAt', s.claimed_at, 'seatedAt', s.seated_at, 'releasedAt', s.released_at) ORDER BY s.created_at), '[]'::jsonb)
     FROM public.commander_home_seat_reservations s WHERE s.user_id = caller AND NOT s.is_guest),
  'posts', (SELECT coalesce(jsonb_agg(jsonb_build_object('groupId', p.group_id, 'content', p.content, 'createdAt', p.created_at) ORDER BY p.created_at), '[]'::jsonb)
     FROM public.commander_home_posts p WHERE p.author_id = caller),
  'comments', (SELECT coalesce(jsonb_agg(jsonb_build_object('postId', c.post_id, 'content', c.content, 'createdAt', c.created_at) ORDER BY c.created_at), '[]'::jsonb)
     FROM public.commander_home_post_comments c WHERE c.author_id = caller),
  'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object('groupId', d.group_id, 'gameId', d.game_id, 'channel', d.channel, 'body', d.body,
      'createdAt', d.created_at) ORDER BY d.created_at), '[]'::jsonb)
     FROM public.hg_discussion d JOIN public.commander_home_members m ON m.id = d.author WHERE m.user_id = caller),
  'ratingsGiven', (SELECT coalesce(jsonb_agg(jsonb_build_object('gameId', f.game_id, 'up', f.up, 'createdAt', f.created_at) ORDER BY f.created_at), '[]'::jsonb)
     FROM public.hg_game_feedback f WHERE f.from_user = caller),
  'safetyReports', (SELECT coalesce(jsonb_agg(jsonb_build_object('gameId', a.game_id, 'kind', a.kind, 'note', a.note, 'createdAt', a.created_at,
      'resolvedAt', a.resolved_at) ORDER BY a.created_at), '[]'::jsonb)
     FROM public.hg_safety_alerts a WHERE a.user_id = caller),
  'terms', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'version', t.version, 'acceptedAt', t.accepted_at)), '[]'::jsonb)
     FROM public.hg_terms_acceptance t WHERE t.user_id = caller));
END $$;
REVOKE ALL ON FUNCTION public.hg_my_data_export() FROM PUBLIC, anon;

-- The group's roster for its owner and co-hosts: no emails, no phones, no notes.
CREATE FUNCTION public.hg_host_roster_export(p_group uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF caller IS NULL OR NOT smarter_private.hg_alert_staff(p_group, caller) THEN
   RAISE EXCEPTION 'NOT_ALLOWED' USING ERRCODE='P0001', HINT = 'Only The Host And Co-Hosts Can Download The Roster';
 END IF;
 RETURN jsonb_build_object('generatedAt', now(), 'group', p_group, 'members', (SELECT coalesce(jsonb_agg(jsonb_build_object(
   'name', coalesce(nullif(trim(m.display_name), ''), public.fn_hg_caller_display_name(m.user_id)),
   'role', m.role, 'status', m.status, 'rosterOnly', m.is_roster_only, 'joinedAt', coalesce(m.joined_at, m.created_at),
   'gamesAttended', (SELECT count(*) FROM public.commander_home_rsvps r JOIN public.commander_home_games e ON e.id = r.game_id
       WHERE e.group_id = p_group AND r.user_id = m.user_id AND r.checked_in_at IS NOT NULL),
   'noShows', (SELECT count(*) FROM public.commander_home_seat_reservations s JOIN public.commander_home_games e ON e.id = s.seat_event_id
       WHERE e.group_id = p_group AND s.user_id = m.user_id AND s.status = 'no_show')) ORDER BY m.created_at), '[]'::jsonb)
   FROM public.commander_home_members m WHERE m.group_id = p_group AND m.status IN ('approved','pending')));
END $$;
REVOKE ALL ON FUNCTION public.hg_host_roster_export(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.hg_hosts_verified(uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hg_address_view_log(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hg_note_address_view(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hg_rate(uuid,uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hg_reputation(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hg_safety_alert(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hg_resolve_safety_alert(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hg_flag_underage(uuid,uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hg_review_age_flag(uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hg_transfer_group(uuid,uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hg_my_data_export() TO authenticated;
GRANT EXECUTE ON FUNCTION public.hg_host_roster_export(uuid) TO authenticated;

-- ── Edits in place ──────────────────────────────────────────────────────────
DO $edit1$
DECLARE s text := pg_get_functiondef('smarter_private.hg_join_guard()'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$ IF NOT smarter_private.hg_has_terms(NEW.user_id, 'player_age') THEN
$a$, ''))) / length($a$ IF NOT smarter_private.hg_has_terms(NEW.user_id, 'player_age') THEN
$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_join_guard() insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$ IF NOT smarter_private.hg_has_terms(NEW.user_id, 'player_age') THEN
$a$, $r$ IF NOT smarter_private.hg_feature_on('joins') THEN
   RAISE EXCEPTION 'FEATURE_PAUSED' USING ERRCODE='P0001', DETAIL = 'joins',
     HINT = 'New Home Game Join Requests Are Paused For A Moment. Try Again Later';
 END IF;
 IF EXISTS (SELECT 1 FROM public.hg_age_flags f WHERE f.user_id = NEW.user_id AND f.outcome = 'confirmed') THEN
   RAISE EXCEPTION 'UNDERAGE_ACCOUNT' USING ERRCODE='P0001',
     HINT = 'This Account Cannot Join Home Games';
 END IF;
 IF EXISTS (SELECT 1 FROM public.hg_age_flags f WHERE f.user_id = NEW.user_id AND f.reviewed_at IS NULL) THEN
   RAISE EXCEPTION 'AGE_REVIEW_PENDING' USING ERRCODE='P0001',
     HINT = 'Your Account Is Being Reviewed. You Cannot Join New Home Games Until The Review Is Done';
 END IF;
 IF NOT smarter_private.hg_has_terms(NEW.user_id, 'player_age') THEN
$r$);
  EXECUTE s;
END $edit1$;

DO $edit2$
DECLARE s text := pg_get_functiondef('public.hg_listing(uuid,jsonb)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$   IF wants_listing AND g.is_private IS NOT FALSE THEN RAISE EXCEPTION 'PRIVATE_GROUP'; END IF;
$a$, ''))) / length($a$   IF wants_listing AND g.is_private IS NOT FALSE THEN RAISE EXCEPTION 'PRIVATE_GROUP'; END IF;
$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_listing(uuid,jsonb) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$   IF wants_listing AND g.is_private IS NOT FALSE THEN RAISE EXCEPTION 'PRIVATE_GROUP'; END IF;
$a$, $r$   IF wants_listing AND g.is_private IS NOT FALSE THEN RAISE EXCEPTION 'PRIVATE_GROUP'; END IF;
   IF wants_listing AND NOT smarter_private.hg_host_verified(caller) THEN
     RAISE EXCEPTION 'HOST_VERIFICATION_REQUIRED' USING ERRCODE='P0001',
       HINT = 'Verify Your Phone Number Before Listing Your Home Game';
   END IF;
$r$);
  EXECUTE s;
END $edit2$;

DO $edit3$
DECLARE s text := pg_get_functiondef('public.hg_night_directory(uuid[])'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$jsonb_object_agg(g.id,jsonb_build_object(
   'member',$a$, ''))) / length($a$jsonb_object_agg(g.id,jsonb_build_object(
   'member',$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_night_directory(uuid[]) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$jsonb_object_agg(g.id,jsonb_build_object(
   'member',$a$, $r$jsonb_object_agg(g.id,jsonb_build_object(
   'host_verified',smarter_private.hg_host_verified(g.owner_id),
   'member',$r$);
  EXECUTE s;
END $edit3$;

DO $edit4$
DECLARE s text := pg_get_functiondef('smarter_private.hg_account_leaves(uuid,boolean)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$ UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'The Host Is No Longer Available'$a$, ''))) / length($a$ UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'The Host Is No Longer Available'$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_account_leaves(uuid,boolean) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$ UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'The Host Is No Longer Available'$a$, $r$ -- 2026-12-18: an owner's active groups pass to their longest-standing co-host first.
 PERFORM smarter_private.hg_pass_groups_on(p_user);
 UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'The Host Is No Longer Available'$r$);
  EXECUTE s;
END $edit4$;

DO $edit5$
DECLARE s text := pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$   RETURN jsonb_build_object('staff',staff,'owner',viewer=own,'helper',helper,$a$, ''))) / length($a$   RETURN jsonb_build_object('staff',staff,'owner',viewer=own,'helper',helper,$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_planner(uuid,uuid,text,jsonb) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$   RETURN jsonb_build_object('staff',staff,'owner',viewer=own,'helper',helper,$a$, $r$   IF admitted AND plan.game_id IS NOT NULL AND plan.address IS NOT NULL THEN
     PERFORM smarter_private.hg_log_address_view(p_game, viewer, 'planner');
   END IF;
   RETURN jsonb_build_object('staff',staff,'owner',viewer=own,'helper',helper,$r$);
  EXECUTE s;
END $edit5$;

DO $edit6$
DECLARE s text := pg_get_functiondef('smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$'bot.smarter.poker','hydra.bot')$a$, ''))) / length($a$'bot.smarter.poker','hydra.bot')$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.weekly_rakeback_email_destination(uuid,uuid,text) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$'bot.smarter.poker','hydra.bot')$a$, $r$'bot.smarter.poker','hydra.bot','probe.smarter.poker')$r$);
  EXECUTE s;
END $edit6$;

DO $edit7$
DECLARE s text := pg_get_functiondef('smarter_private.hg_trust_limit(text)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$WHEN 'report' THEN 5 END$a$, ''))) / length($a$WHEN 'report' THEN 5 END$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_trust_limit(text) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$WHEN 'report' THEN 5 END$a$, $r$WHEN 'report' THEN 5 WHEN 'safety' THEN 5 WHEN 'feedback' THEN 200 WHEN 'age_flag' THEN 10 END$r$);
  EXECUTE s;
END $edit7$;

DO $edit8$
DECLARE s text := pg_get_functiondef('public.hg_plan_ops()'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$FROM public.commander_home_groups WHERE is_active),$a$, ''))) / length($a$FROM public.commander_home_groups WHERE is_active),$a$) <> 2 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_plan_ops() insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.commander_home_groups WHERE is_active),$a$, $r$FROM public.commander_home_groups WHERE is_active AND NOT smarter_private.hg_is_fixture_group(id)),$r$);
  IF (length(s) - length(replace(s, $a$FROM public.commander_home_members WHERE status='approved'),$a$, ''))) / length($a$FROM public.commander_home_members WHERE status='approved'),$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_plan_ops() insertion point 2 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.commander_home_members WHERE status='approved'),$a$, $r$FROM public.commander_home_members WHERE status='approved' AND NOT smarter_private.hg_is_fixture_group(group_id)),$r$);
  IF (length(s) - length(replace(s, $a$FROM public.commander_home_members WHERE status='pending'),$a$, ''))) / length($a$FROM public.commander_home_members WHERE status='pending'),$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_plan_ops() insertion point 3 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.commander_home_members WHERE status='pending'),$a$, $r$FROM public.commander_home_members WHERE status='pending' AND NOT smarter_private.hg_is_fixture_group(group_id)),$r$);
  EXECUTE s;
END $edit8$;

DO $edit9$
DECLARE s text := pg_get_functiondef('public.hg_desk_ops()'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$FROM public.commander_home_groups WHERE created_at>=now()-interval '30 days'),$a$, ''))) / length($a$FROM public.commander_home_groups WHERE created_at>=now()-interval '30 days'),$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_desk_ops() insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.commander_home_groups WHERE created_at>=now()-interval '30 days'),$a$, $r$FROM public.commander_home_groups WHERE created_at>=now()-interval '30 days' AND NOT smarter_private.hg_is_fixture_group(id)),$r$);
  IF (length(s) - length(replace(s, $a$WHERE g.is_active AND EXISTS(SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id)$a$, ''))) / length($a$WHERE g.is_active AND EXISTS(SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id)$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_desk_ops() insertion point 2 is not where it was reviewed';
  END IF;
  s := replace(s, $a$WHERE g.is_active AND EXISTS(SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id)$a$, $r$WHERE g.is_active AND NOT smarter_private.hg_is_fixture_group(g.id) AND EXISTS(SELECT 1 FROM public.commander_home_games e WHERE e.group_id=g.id)$r$);
  EXECUTE s;
END $edit9$;

DO $edit10$
DECLARE s text := pg_get_functiondef('public.hg_journey_ops(integer)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$WHERE m.created_at>=w.since AND m.user_id IS NOT NULL$a$, ''))) / length($a$WHERE m.created_at>=w.since AND m.user_id IS NOT NULL$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_journey_ops(integer) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$WHERE m.created_at>=w.since AND m.user_id IS NOT NULL$a$, $r$WHERE m.created_at>=w.since AND NOT smarter_private.hg_is_fixture_group(g.id) AND m.user_id IS NOT NULL$r$);
  IF (length(s) - length(replace(s, $a$WHERE m.status='approved' AND coalesce(m.joined_at,m.created_at)>=w.since$a$, ''))) / length($a$WHERE m.status='approved' AND coalesce(m.joined_at,m.created_at)>=w.since$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_journey_ops(integer) insertion point 2 is not where it was reviewed';
  END IF;
  s := replace(s, $a$WHERE m.status='approved' AND coalesce(m.joined_at,m.created_at)>=w.since$a$, $r$WHERE m.status='approved' AND NOT smarter_private.hg_is_fixture_group(g.id) AND coalesce(m.joined_at,m.created_at)>=w.since$r$);
  EXECUTE s;
END $edit10$;

DO $edit11$
DECLARE s text := pg_get_functiondef('public.hg_daily_summary(date)'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$FROM public.commander_home_groups g WHERE g.created_at>=w.lo AND g.created_at<w.hi)$a$, ''))) / length($a$FROM public.commander_home_groups g WHERE g.created_at>=w.lo AND g.created_at<w.hi)$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_daily_summary(date) insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.commander_home_groups g WHERE g.created_at>=w.lo AND g.created_at<w.hi)$a$, $r$FROM public.commander_home_groups g WHERE g.created_at>=w.lo AND g.created_at<w.hi AND NOT smarter_private.hg_is_fixture_group(g.id))$r$);
  IF (length(s) - length(replace(s, $a$FROM public.hg_alert_log l WHERE l.created_at>=w.lo AND l.created_at<w.hi)$a$, ''))) / length($a$FROM public.hg_alert_log l WHERE l.created_at>=w.lo AND l.created_at<w.hi)$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: public.hg_daily_summary(date) insertion point 2 is not where it was reviewed';
  END IF;
  s := replace(s, $a$FROM public.hg_alert_log l WHERE l.created_at>=w.lo AND l.created_at<w.hi)$a$, $r$FROM public.hg_alert_log l WHERE l.created_at>=w.lo AND l.created_at<w.hi AND NOT smarter_private.hg_is_fixture_group(l.group_id))$r$);
  EXECUTE s;
END $edit11$;

DO $edit12$
DECLARE s text := pg_get_functiondef('smarter_private.hg_expire_old_rows()'::regprocedure);
BEGIN
  IF (length(s) - length(replace(s, $a$  n_invites int; n_offers int; n_receipts int;$a$, ''))) / length($a$  n_invites int; n_offers int; n_receipts int;$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_expire_old_rows() insertion point 1 is not where it was reviewed';
  END IF;
  s := replace(s, $a$  n_invites int; n_offers int; n_receipts int;$a$, $r$  n_invites int; n_offers int; n_receipts int; n_fixture_games int := 0; n_fixture_notices int := 0; n_address_views int;$r$);
  IF (length(s) - length(replace(s, $a$ RETURN jsonb_build_object('ran', true,$a$, ''))) / length($a$ RETURN jsonb_build_object('ran', true,$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_expire_old_rows() insertion point 2 is not where it was reviewed';
  END IF;
  s := replace(s, $a$ RETURN jsonb_build_object('ran', true,$a$, $r$ -- Address views after 400 days.
 DELETE FROM public.hg_address_views WHERE ctid IN (SELECT ctid FROM public.hg_address_views
   WHERE viewed_at < now() - interval '400 days' LIMIT 5000);
 GET DIAGNOSTICS n_address_views = ROW_COUNT;
 -- The release check's cancelled games and their notices after three days.
 BEGIN
   DELETE FROM public.notifications WHERE id IN (SELECT l.notification_id FROM public.hg_alert_log l
     WHERE l.created_at < now() - interval '3 days' AND smarter_private.hg_is_fixture_group(l.group_id) LIMIT 2000);
   GET DIAGNOSTICS n_fixture_notices = ROW_COUNT;
   DELETE FROM public.commander_home_games WHERE id IN (SELECT e.id FROM public.commander_home_games e
     WHERE e.status = 'cancelled' AND e.cancelled_at < now() - interval '3 days' AND smarter_private.hg_is_fixture_group(e.group_id) LIMIT 200);
   GET DIAGNOSTICS n_fixture_games = ROW_COUNT;
 EXCEPTION WHEN OTHERS THEN
   -- Never stops the watch; -1 in the result shows the fixture sweep was refused.
   n_fixture_games := -1;
 END;
 RETURN jsonb_build_object('ran', true,$r$);
  IF (length(s) - length(replace(s, $a$'invitations', n_invites, 'seat_offers', n_offers, 'message_receipts', n_receipts);$a$, ''))) / length($a$'invitations', n_invites, 'seat_offers', n_offers, 'message_receipts', n_receipts);$a$) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.hg_expire_old_rows() insertion point 3 is not where it was reviewed';
  END IF;
  s := replace(s, $a$'invitations', n_invites, 'seat_offers', n_offers, 'message_receipts', n_receipts);$a$, $r$'invitations', n_invites, 'seat_offers', n_offers, 'message_receipts', n_receipts,
   'address_views', n_address_views, 'fixture_games', n_fixture_games, 'fixture_notices', n_fixture_notices);$r$);
  EXECUTE s;
END $edit12$;

-- The grants production already holds, named so no replace can reopen one.
REVOKE ALL ON FUNCTION smarter_private.hg_join_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hg_listing(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_listing(uuid,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.hg_night_directory(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_night_directory(uuid[]) TO authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.hg_account_leaves(uuid,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hg_planner(uuid,uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_planner(uuid,uuid,text,jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.weekly_rakeback_email_destination(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_trust_limit(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hg_plan_ops() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_plan_ops() TO service_role;
REVOKE ALL ON FUNCTION public.hg_desk_ops() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_desk_ops() TO service_role;
REVOKE ALL ON FUNCTION public.hg_journey_ops(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_journey_ops(integer) TO service_role;
REVOKE ALL ON FUNCTION public.hg_daily_summary(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_daily_summary(date) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.hg_expire_old_rows() FROM PUBLIC, anon, authenticated;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.hg_join_guard()'::regprocedure)) IS DISTINCT FROM 'fb9add9386c695000e378b7fde68c8a0' THEN
    RAISE EXCEPTION 'post-apply assertion failed: smarter_private.hg_join_guard() is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_listing(uuid,jsonb)'::regprocedure)) IS DISTINCT FROM '0d790218e958da19be8dbe901e2a3ed8' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_listing(uuid,jsonb) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_night_directory(uuid[])'::regprocedure)) IS DISTINCT FROM '2a92ada1c957f3eac9c98b3e8438f777' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_night_directory(uuid[]) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_account_leaves(uuid,boolean)'::regprocedure)) IS DISTINCT FROM 'c5cf2786f2170d577b3d7dc5d56dc278' THEN
    RAISE EXCEPTION 'post-apply assertion failed: smarter_private.hg_account_leaves(uuid,boolean) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_planner(uuid,uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '2febe1c174d03c70e50b5e7c5ee6c484' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_planner(uuid,uuid,text,jsonb) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.weekly_rakeback_email_destination(uuid,uuid,text)'::regprocedure)) IS DISTINCT FROM '10e5bd986155a907d98320824f359c2f' THEN
    RAISE EXCEPTION 'post-apply assertion failed: smarter_private.weekly_rakeback_email_destination(uuid,uuid,text) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_trust_limit(text)'::regprocedure)) IS DISTINCT FROM 'b7b4fd56205b2902fa9942c370b2bf19' THEN
    RAISE EXCEPTION 'post-apply assertion failed: smarter_private.hg_trust_limit(text) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_plan_ops()'::regprocedure)) IS DISTINCT FROM '8295aa618e695f8072bab7817dbad0cd' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_plan_ops() is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_desk_ops()'::regprocedure)) IS DISTINCT FROM '25a894039a87ca050ffda5b6c59e3db2' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_desk_ops() is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_journey_ops(integer)'::regprocedure)) IS DISTINCT FROM '510a27452873c23a649da0bc82c3de59' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_journey_ops(integer) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('public.hg_daily_summary(date)'::regprocedure)) IS DISTINCT FROM '9741c045c73afdf3b82566035ac199c9' THEN
    RAISE EXCEPTION 'post-apply assertion failed: public.hg_daily_summary(date) is not the reviewed body';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.hg_expire_old_rows()'::regprocedure)) IS DISTINCT FROM 'aebb8b774f5c20b896aede44effda0ae' THEN
    RAISE EXCEPTION 'post-apply assertion failed: smarter_private.hg_expire_old_rows() is not the reviewed body';
  END IF;
END $post$;

-- Function probes (law a-migration-proves-its-functions-before-commit): every
-- new and edited function runs once as an unknown signed-in account. Always undone.
-- @probe-for: public.hg_hosts_verified
-- @probe-for: public.hg_address_view_log
-- @probe-for: public.hg_note_address_view
-- @probe-for: public.hg_rate
-- @probe-for: public.hg_reputation
-- @probe-for: public.hg_safety_alert
-- @probe-for: public.hg_resolve_safety_alert
-- @probe-for: public.hg_flag_underage
-- @probe-for: public.hg_review_age_flag
-- @probe-for: public.hg_transfer_group
-- @probe-for: public.hg_my_data_export
-- @probe-for: public.hg_host_roster_export
-- @probe-for: smarter_private.hg_log_address_view
-- @probe-for: smarter_private.hg_move_ownership
-- @probe-for: smarter_private.hg_pass_groups_on
-- @probe-for: smarter_private.hg_resolve_page
-- @probe-for: smarter_private.hg_attended
-- @probe-for: smarter_private.hg_host_verified
-- @probe-for: smarter_private.hg_is_fixture_group
-- @probe-for: public.hg_listing
-- @probe-for: public.hg_night_directory
-- @probe-for: smarter_private.hg_account_leaves
-- @probe-for: public.hg_planner
-- @probe-for: smarter_private.weekly_rakeback_email_destination
-- @probe-for: smarter_private.hg_trust_limit
-- @probe-for: public.hg_plan_ops
-- @probe-for: public.hg_desk_ops
-- @probe-for: public.hg_journey_ops
-- @probe-for: public.hg_daily_summary
-- @probe-for: smarter_private.hg_expire_old_rows
DO $probe$
DECLARE who uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.sub', who::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.hg_hosts_verified(ARRAY[gen_random_uuid()]);
  BEGIN PERFORM public.hg_address_view_log(gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_note_address_view(gen_random_uuid(), who, 'route'); EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN PERFORM public.hg_rate(gen_random_uuid(), gen_random_uuid(), true); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_reputation(gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_safety_alert(gen_random_uuid(), 'other', 'probe'); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_resolve_safety_alert(gen_random_uuid(), who); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_flag_underage(gen_random_uuid(), gen_random_uuid(), 'probe'); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_review_age_flag(gen_random_uuid(), 'cleared', who); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_transfer_group(gen_random_uuid(), gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  PERFORM public.hg_my_data_export();
  BEGIN PERFORM public.hg_host_roster_export(gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM smarter_private.hg_log_address_view(gen_random_uuid(), who, 'planner'); EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  PERFORM smarter_private.hg_move_ownership(gen_random_uuid(), who, NULL);
  PERFORM smarter_private.hg_pass_groups_on(who);
  PERFORM smarter_private.hg_resolve_page('home-games-safety', 'HomeGameSafetyAlert', -1, who);
  PERFORM smarter_private.hg_attended(gen_random_uuid(), who);
  PERFORM smarter_private.hg_host_verified(who);
  PERFORM smarter_private.hg_is_fixture_group(gen_random_uuid());
  BEGIN PERFORM public.hg_listing(gen_random_uuid(), NULL); EXCEPTION WHEN raise_exception THEN NULL; END;
  PERFORM public.hg_night_directory(ARRAY[gen_random_uuid()]);
  PERFORM smarter_private.hg_account_leaves(who, false);
  BEGIN PERFORM public.hg_planner(gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  PERFORM smarter_private.weekly_rakeback_email_destination(who, NULL, 'player');
  IF smarter_private.hg_trust_limit('safety') IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'probe failed: safety allowance'; END IF;
  PERFORM public.hg_plan_ops();
  PERFORM public.hg_desk_ops();
  PERFORM public.hg_journey_ops(30);
  PERFORM public.hg_daily_summary(current_date);
  PERFORM smarter_private.hg_expire_old_rows();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
