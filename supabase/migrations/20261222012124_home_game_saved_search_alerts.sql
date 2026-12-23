-- 20261222012124_home_game_saved_search_alerts
-- @live-proof: to_regprocedure('public.hg_my_saved_searches()') IS NOT NULL AND to_regprocedure('public.hg_save_search(text,jsonb,text[])') IS NOT NULL AND to_regprocedure('public.hg_import_saved_searches(jsonb)') IS NOT NULL AND to_regprocedure('public.hg_remove_saved_search(uuid)') IS NOT NULL AND to_regprocedure('public.hg_mark_saved_search_seen(uuid,text[])') IS NOT NULL AND to_regprocedure('public.hg_set_saved_search_alerts(uuid,boolean,numeric,numeric)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_claim_saved_search_alerts(integer)') IS NOT NULL AND to_regprocedure('public.hg_finish_saved_search_alert(uuid,uuid,jsonb)') IS NOT NULL AND to_regprocedure('smarter_private.hg_pushes_today(uuid,text)') IS NOT NULL
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) = '57fea8581885b2518853aba1db9ab5d0'
--
-- TIER:         3
-- AUTHOR:       Home Games (saved search alerts).
-- AFFECTS:      new functions public.hg_my_saved_searches, hg_save_search,
--               hg_import_saved_searches, hg_remove_saved_search,
--               hg_mark_saved_search_seen, hg_set_saved_search_alerts (signed-in
--               players); public.hg_claim_saved_search_alerts and
--               hg_finish_saved_search_alert (service role, the alert sweep);
--               private helpers smarter_private.hg_saved_search_value_ok,
--               hg_saved_search_seen_ok, hg_saved_search_needs_point,
--               hg_saved_search_personal, hg_saved_search_merge,
--               hg_saved_search_list and hg_pushes_today.
--               REPLACED IN PLACE: smarter_private.hg_filter_alert (two edits
--               on its installed body, pinned below). No grant changes on it.
-- NEEDS:        20261222011757_home_game_saved_searches_schema.
-- IRREVERSIBLE: no.
--
-- WHY: see the schema file. A saved search lived on one device and never told
-- the player anything. These functions keep the searches on the account and
-- let the existing minute dispatcher tell a player, once, when a search they
-- opted in on gains a new listed game with an open seat.
--
-- DECISIONS (each one is a rule a later change must keep):
--  1. One notification type, no new preference. A saved search alert is a
--     public.notifications row of type home_game_new with
--     data.alert_kind = 'saved_search'. home_game_new already maps to the
--     player's "New Home Games" preference (home_game_new_game_posted) in the
--     bell, the feed and the push gate, and it already runs through the Home
--     Game alert gate trigger, so no type list, preference column or push
--     allow-list changes anywhere.
--  2. Not a member, so not the membership rules. The row carries NO group_id
--     and NO game_id. The alert gate's membership, follower, per-group mute and
--     quiet-hour rules are keyed on those and would drop every alert to a
--     player who has not joined. hg_filter_alert gains ONE branch for
--     alert_kind saved_search, ahead of them, that applies what does bind a
--     non-member: the staff switch, the player's own opt-in on that search,
--     the New Home Games preference, and the daily cap. The same branch runs
--     again at push time (hg_alert_dispatch re-runs the filter), so a
--     preference or switch turned off after the alert was created still stops
--     the push.
--  3. The six-a-day cap is one count. smarter_private.hg_pushes_today(user,
--     zone) is now the only place that counts a player's non-urgent Home Game
--     pushes for a local day: the group alerts it always counted (through
--     hg_alert_log) plus saved search alerts. hg_filter_alert calls it for
--     both kinds, so a saved search alert is capped by, and counts toward, the
--     same six. A capped one stays in the bell ("_push":"in_app_only",
--     "hg_capped":true). It is non-urgent by construction: it is never logged
--     under an urgent kind and never enters the email fallback, which reads
--     hg_alert_log. It writes no hg_alert_log row on purpose: that log is
--     per group and feeds each host's delivery report, and an alert a host did
--     not send must not appear in it. For the same reason the daily "You Have
--     N More Home Game Updates" summary, which reads hg_alert_log, does not
--     count a capped saved search alert.
--  4. Coarse location only, and only on opt-in. hg_set_saved_search_alerts
--     stores a point only when alerts are being turned ON for a search whose
--     radius is set, rounds it to two decimals (the column cannot hold more),
--     and never returns it to the browser (the list says hasLocation only).
--     Turning alerts off, removing the search, or changing the search to one
--     without a radius deletes it.
--  5. Idempotency is the claim. hg_claim_saved_search_alerts takes at most 20
--     due searches (alerts on, last checked over 30 minutes ago) FOR UPDATE
--     SKIP LOCKED, stamps checked_at and a random claim token in the same
--     statement, and returns them. Two overlapping dispatcher runs therefore
--     never hold the same search. hg_finish_saved_search_alert acts only for
--     the current token and clears it, so a retried or late finish is refused
--     (claim_lost) and cannot alert twice. A search whose check failed keeps
--     its fingerprints and is simply due again 30 minutes later.
--  6. What is announced. The sweep sends the group id and fingerprint of each
--     new open-seat match; the database, not the caller, decides the rest. It
--     keeps only groups that are active, not private and have a public page,
--     drops any group the player owns or has any membership row in, builds the
--     link from the page's own slug, and writes fixed Title Case text that
--     names the player's search and a count. No address, coordinate, host or
--     member name can enter the row.
--  7. Never twice, at most one per 12 hours. Fingerprints are added to seen
--     only when an alert for them was created (or, on the first check after an
--     opt-in, as the silent baseline). Inside the 12 hour window, and while a
--     preference or the switch holds alerts back, new matches are held, not
--     dropped: they are announced by the first later check that is allowed to.
--     "Mark Seen" on the screen writes the same seen list, so a game the
--     player has seen there is never announced either.
-- periodic-work: none added (pages/api/cron/push-dispatch.js calls the claim on
-- its existing minute slot; no schedule, no cron file).
-- Proved by __tests__/home-game-saved-searches-postgres.test.mjs on PostgreSQL 17.
--
-- ROLLBACK (copy into a new migration): reinstall smarter_private.hg_filter_alert
-- from 20261221123546_home_game_alert_room_clock.sql (md5
-- b2af59b5230054171f3d42932785611f), then DROP FUNCTION
-- public.hg_finish_saved_search_alert(uuid,uuid,jsonb),
-- public.hg_claim_saved_search_alerts(integer),
-- public.hg_set_saved_search_alerts(uuid,boolean,numeric,numeric),
-- public.hg_mark_saved_search_seen(uuid,text[]), public.hg_remove_saved_search(uuid),
-- public.hg_import_saved_searches(jsonb), public.hg_save_search(text,jsonb,text[]),
-- public.hg_my_saved_searches(), smarter_private.hg_saved_search_list(uuid),
-- smarter_private.hg_pushes_today(uuid,text),
-- smarter_private.hg_saved_search_merge(text[],text[]),
-- smarter_private.hg_saved_search_personal(jsonb),
-- smarter_private.hg_saved_search_needs_point(jsonb),
-- smarter_private.hg_saved_search_seen_ok(text[]),
-- smarter_private.hg_saved_search_value_ok(jsonb).

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_saved_searches') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261222011757_home_game_saved_searches_schema first';
  END IF;
  IF to_regprocedure('smarter_private.hg_feature_on(text)') IS NULL
     OR to_regprocedure('smarter_private.hg_alert_urgent(text,text)') IS NULL
     OR to_regclass('public.hg_alert_log') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: Home Game alert dependencies are missing';
  END IF;
  IF to_regprocedure('public.hg_my_saved_searches()') IS NOT NULL
     OR to_regprocedure('public.hg_save_search(text,jsonb,text[])') IS NOT NULL
     OR to_regprocedure('public.hg_claim_saved_search_alerts(integer)') IS NOT NULL
     OR to_regprocedure('smarter_private.hg_pushes_today(uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: a saved search function already exists';
  END IF;
  -- The installed alert gate, read from production on 2026-12-22: it is the
  -- body 20261221123546_home_game_alert_room_clock installed.
  IF md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) IS DISTINCT FROM 'b2af59b5230054171f3d42932785611f' THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_filter_alert(public.notifications)';
  END IF;
END $pre$;

-- The value the screen saves: strings, booleans and a radius. Nothing else.
CREATE FUNCTION smarter_private.hg_saved_search_value_ok(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN v IS NULL OR jsonb_typeof(v) <> 'object' OR octet_length(v::text) > 4000 THEN false
   WHEN jsonb_typeof(v->'filters') IS DISTINCT FROM 'object' OR jsonb_typeof(v->'prefs') IS DISTINCT FROM 'object' THEN false
   ELSE coalesce(jsonb_typeof(v->'search') = 'string' AND length(v->>'search') <= 200
     AND jsonb_typeof(v->'sortBy') = 'string' AND length(v->>'sortBy') <= 40
     AND jsonb_typeof(v->'filters'->'gameType') = 'string'
     AND jsonb_typeof(v->'filters'->'selectedState') = 'string'
     AND jsonb_typeof(v->'filters'->'format') = 'string'
     AND jsonb_typeof(v->'filters'->'radius') IN ('string', 'number')
     AND NOT EXISTS (SELECT 1 FROM jsonb_each(v->'prefs') e WHERE jsonb_typeof(e.value) NOT IN ('string', 'boolean')), false) END
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_value_ok(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.hg_saved_search_seen_ok(f text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT f IS NOT NULL AND cardinality(f) <= 500
   AND NOT EXISTS (SELECT 1 FROM unnest(f) x WHERE x IS NULL OR length(x) > 200)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_seen_ok(text[]) FROM PUBLIC, anon, authenticated, service_role;

-- A search with a radius can only be checked from a known point. The same rule
-- as searchUsesLocation in src/lib/home-games/savedSearchMatch.mjs.
CREATE FUNCTION smarter_private.hg_saved_search_needs_point(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(v->'filters'->>'radius', 'Any') NOT IN ('Any', '')
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_needs_point(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Friends Attending and Playing Now are answered only inside the player's own
-- session; no server check can evaluate them, so such a search is not alerted.
CREATE FUNCTION smarter_private.hg_saved_search_personal(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(v->'prefs'->'friends', 'false'::jsonb) NOT IN ('false'::jsonb, '""'::jsonb)
     OR coalesce(v->'prefs'->'now', 'false'::jsonb) NOT IN ('false'::jsonb, '""'::jsonb)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_personal(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Newest fingerprints first, each once, at most 500.
CREATE FUNCTION smarter_private.hg_saved_search_merge(fresh text[], known text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(array_agg(q.f ORDER BY q.o), '{}'::text[]) FROM (
   SELECT t.f, min(t.o) AS o FROM unnest(coalesce(fresh, '{}'::text[]) || coalesce(known, '{}'::text[])) WITH ORDINALITY t(f, o)
    WHERE t.f IS NOT NULL GROUP BY t.f ORDER BY min(t.o) LIMIT 500) q
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_merge(text[],text[]) FROM PUBLIC, anon, authenticated, service_role;

-- What the screen reads. The coarse point never leaves the database.
CREATE FUNCTION smarter_private.hg_saved_search_list(u uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog, public AS $$
 SELECT jsonb_build_object('limit', 8,
  'alertsPaused', NOT smarter_private.hg_feature_on('saved_search_alerts'),
  'searches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'value', s.value,
      'seen', to_jsonb(s.seen), 'alerts', s.alerts, 'hasLocation', s.near_lat IS NOT NULL, 'alertedAt', s.alerted_at)
      ORDER BY s.updated_at DESC, s.id)
    FROM public.hg_saved_searches s WHERE s.user_id = u), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_list(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The ONE count behind the six-a-day cap: a player's non-urgent Home Game
-- pushes since local midnight in the given zone. Group alerts are the rows the
-- alert log holds; a saved search alert has no log row and is counted by kind.
CREATE FUNCTION smarter_private.hg_pushes_today(u uuid, zone text) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog, public AS $$
 SELECT count(*)::integer FROM public.notifications x
  LEFT JOIN public.hg_alert_log l ON l.notification_id = x.id
  WHERE x.user_id = u
    AND x.created_at >= (date_trunc('day', now() AT TIME ZONE zone) AT TIME ZONE zone)
    AND NOT (x.data ? '_push')
    AND ((l.notification_id IS NOT NULL AND NOT smarter_private.hg_alert_urgent(l.kind, x.data->>'purpose'))
      OR (l.notification_id IS NULL AND x.type = 'home_game_new' AND x.data->>'alert_kind' = 'saved_search'))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_pushes_today(uuid,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.hg_my_saved_searches() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To See Your Saved Searches'; END IF;
 RETURN smarter_private.hg_saved_search_list(caller);
END $$;
REVOKE ALL ON FUNCTION public.hg_my_saved_searches() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_my_saved_searches() TO authenticated;

-- Save a new search or update the one with the same name. At most eight.
CREATE FUNCTION public.hg_save_search(p_name text, p_value jsonb, p_seen text[] DEFAULT '{}'::text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); name_ text := btrim(coalesce(p_name, ''));
 old_ public.hg_saved_searches%ROWTYPE; keep_ boolean;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Save A Search'; END IF;
 IF length(name_) NOT BETWEEN 1 AND 40 OR NOT smarter_private.hg_saved_search_value_ok(p_value)
    OR NOT smarter_private.hg_saved_search_seen_ok(p_seen) THEN
   RAISE EXCEPTION 'INVALID_SAVED_SEARCH' USING ERRCODE='22023';
 END IF;
 -- One writer per account, so two devices cannot both pass the limit.
 PERFORM pg_advisory_xact_lock(hashtextextended('hg_saved_searches:' || caller::text, 0));
 SELECT * INTO old_ FROM public.hg_saved_searches WHERE user_id = caller AND name = name_;
 IF FOUND THEN
   -- A changed search keeps its alerts only when it can still be checked. A
   -- point is kept only by a search that still has a radius.
   keep_ := old_.alerts AND NOT smarter_private.hg_saved_search_personal(p_value)
     AND (NOT smarter_private.hg_saved_search_needs_point(p_value) OR old_.near_lat IS NOT NULL);
   UPDATE public.hg_saved_searches SET value = p_value, seen = p_seen, updated_at = now(),
     alerts = keep_, baselined = baselined AND value = p_value, claim = NULL,
     near_lat = CASE WHEN keep_ AND smarter_private.hg_saved_search_needs_point(p_value) THEN near_lat END,
     near_lng = CASE WHEN keep_ AND smarter_private.hg_saved_search_needs_point(p_value) THEN near_lng END
    WHERE id = old_.id;
 ELSE
   IF (SELECT count(*) FROM public.hg_saved_searches WHERE user_id = caller) >= 8 THEN
     RAISE EXCEPTION 'SAVED_SEARCH_LIMIT' USING ERRCODE='P0001', HINT = 'Remove A Search Before Saving Another';
   END IF;
   INSERT INTO public.hg_saved_searches (user_id, name, value, seen) VALUES (caller, name_, p_value, p_seen);
 END IF;
 RETURN smarter_private.hg_saved_search_list(caller);
END $$;
REVOKE ALL ON FUNCTION public.hg_save_search(text,jsonb,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_save_search(text,jsonb,text[]) TO authenticated;

-- One-time move of the searches a device kept before they lived on the
-- account. A name already on the account wins; nothing passes the limit; an
-- entry this cannot read is left out. Alerts are never imported as on.
CREATE FUNCTION public.hg_import_saved_searches(p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); item jsonb; name_ text; seen_ text[]; room_ integer; added_ integer := 0;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Save A Search'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) > 8 THEN
   RAISE EXCEPTION 'INVALID_SAVED_SEARCH' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('hg_saved_searches:' || caller::text, 0));
 room_ := 8 - (SELECT count(*) FROM public.hg_saved_searches WHERE user_id = caller);
 FOR item IN SELECT e.value FROM jsonb_array_elements(p_items) WITH ORDINALITY e(value, o) ORDER BY e.o LOOP
   EXIT WHEN room_ <= 0;
   CONTINUE WHEN jsonb_typeof(item) <> 'object' OR jsonb_typeof(item->'name') IS DISTINCT FROM 'string';
   name_ := btrim(item->>'name');
   seen_ := CASE WHEN jsonb_typeof(item->'events') = 'array'
     THEN ARRAY(SELECT x FROM jsonb_array_elements_text(item->'events') WITH ORDINALITY t(x, o) ORDER BY o LIMIT 500)
     ELSE '{}'::text[] END;
   CONTINUE WHEN length(name_) NOT BETWEEN 1 AND 40 OR NOT smarter_private.hg_saved_search_value_ok(item->'value')
     OR NOT smarter_private.hg_saved_search_seen_ok(seen_);
   INSERT INTO public.hg_saved_searches (user_id, name, value, seen) VALUES (caller, name_, item->'value', seen_)
     ON CONFLICT (user_id, name) DO NOTHING;
   IF FOUND THEN room_ := room_ - 1; added_ := added_ + 1; END IF;
 END LOOP;
 RETURN smarter_private.hg_saved_search_list(caller) || jsonb_build_object('imported', added_);
END $$;
REVOKE ALL ON FUNCTION public.hg_import_saved_searches(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_import_saved_searches(jsonb) TO authenticated;

-- Removing a search removes its alert state and any coarse point with it.
CREATE FUNCTION public.hg_remove_saved_search(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Change Your Saved Searches'; END IF;
 DELETE FROM public.hg_saved_searches WHERE id = p_id AND user_id = caller;
 RETURN smarter_private.hg_saved_search_list(caller);
END $$;
REVOKE ALL ON FUNCTION public.hg_remove_saved_search(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_remove_saved_search(uuid) TO authenticated;

-- "Mark Seen": the games on the screen are known, so no alert announces them.
CREATE FUNCTION public.hg_mark_saved_search_seen(p_id uuid, p_seen text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid();
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Change Your Saved Searches'; END IF;
 IF NOT smarter_private.hg_saved_search_seen_ok(p_seen) THEN RAISE EXCEPTION 'INVALID_SAVED_SEARCH' USING ERRCODE='22023'; END IF;
 UPDATE public.hg_saved_searches SET seen = smarter_private.hg_saved_search_merge(p_seen, seen), updated_at = now()
  WHERE id = p_id AND user_id = caller;
 IF NOT FOUND THEN RAISE EXCEPTION 'SAVED_SEARCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 RETURN smarter_private.hg_saved_search_list(caller);
END $$;
REVOKE ALL ON FUNCTION public.hg_mark_saved_search_seen(uuid,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_mark_saved_search_seen(uuid,text[]) TO authenticated;

-- The player's explicit opt-in, per search. A point is stored only when alerts
-- are turned on for a search with a radius, rounded to two decimals, and it is
-- deleted when alerts are turned off.
CREATE FUNCTION public.hg_set_saved_search_alerts(p_id uuid, p_on boolean, p_lat numeric DEFAULT NULL, p_lng numeric DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE caller uuid := auth.uid(); s public.hg_saved_searches%ROWTYPE; lat_ numeric; lng_ numeric;
BEGIN
 IF caller IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='P0001', HINT = 'Sign In To Change Your Saved Searches'; END IF;
 IF p_on IS NULL THEN RAISE EXCEPTION 'INVALID_SAVED_SEARCH' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.hg_saved_searches WHERE id = p_id AND user_id = caller FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'SAVED_SEARCH_NOT_FOUND' USING ERRCODE='P0002'; END IF;
 IF NOT p_on THEN
   UPDATE public.hg_saved_searches SET alerts = false, baselined = false, near_lat = NULL, near_lng = NULL,
     claim = NULL, updated_at = now() WHERE id = s.id;
   RETURN smarter_private.hg_saved_search_list(caller);
 END IF;
 IF smarter_private.hg_saved_search_personal(s.value) THEN
   RAISE EXCEPTION 'SAVED_SEARCH_ALERT_UNAVAILABLE' USING ERRCODE='P0001',
     HINT = 'Friends Attending And Playing Now Filters Cannot Be Alerted';
 END IF;
 IF smarter_private.hg_saved_search_needs_point(s.value) THEN
   IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
     RAISE EXCEPTION 'LOCATION_REQUIRED' USING ERRCODE='P0001',
       HINT = 'A State Or City Search Can Be Alerted Without Location';
   END IF;
   lat_ := round(p_lat, 2); lng_ := round(p_lng, 2);
 END IF;
 -- A search without a radius never keeps a point, whatever the caller sent.
 UPDATE public.hg_saved_searches SET alerts = true, near_lat = lat_, near_lng = lng_,
   baselined = baselined AND alerts, checked_at = CASE WHEN alerts THEN checked_at END,
   claim = NULL, updated_at = now() WHERE id = s.id;
 RETURN smarter_private.hg_saved_search_list(caller);
END $$;
REVOKE ALL ON FUNCTION public.hg_set_saved_search_alerts(uuid,boolean,numeric,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_set_saved_search_alerts(uuid,boolean,numeric,numeric) TO authenticated;

-- The alert sweep's claim. Bounded, skip-locked, and stamped in the same
-- statement, so two overlapping runs never hold the same search.
CREATE FUNCTION public.hg_claim_saved_search_alerts(p_limit integer DEFAULT 20)
RETURNS TABLE(search_id uuid, claim_id uuid, owner_id uuid, search_name text, search_value jsonb, seen_marks text[], point_lat numeric, point_lng numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 IF NOT smarter_private.hg_feature_on('saved_search_alerts') THEN RETURN; END IF;
 RETURN QUERY
 WITH due AS (
   SELECT s.id FROM public.hg_saved_searches s
    WHERE s.alerts AND (s.checked_at IS NULL OR s.checked_at < now() - interval '30 minutes')
    ORDER BY s.checked_at NULLS FIRST, s.id
    LIMIT least(greatest(coalesce(p_limit, 20), 1), 50)
    FOR UPDATE SKIP LOCKED)
 UPDATE public.hg_saved_searches t SET checked_at = now(), claim = gen_random_uuid()
   FROM due WHERE t.id = due.id
 RETURNING t.id, t.claim, t.user_id, t.name, t.value, t.seen, t.near_lat, t.near_lng;
END $$;
REVOKE ALL ON FUNCTION public.hg_claim_saved_search_alerts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_claim_saved_search_alerts(integer) TO service_role;

-- The sweep's result for one claimed search: p_fresh is a list of
-- {"group": <uuid>, "fp": <fingerprint>} for matches that are new and have an
-- open seat. Everything a player is told is decided here.
CREATE FUNCTION public.hg_finish_saved_search_alert(p_id uuid, p_claim uuid, p_fresh jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE s public.hg_saved_searches%ROWTYPE; sent_ jsonb; marks_ text[]; n_ integer; note_ uuid;
BEGIN
 IF p_fresh IS NULL OR jsonb_typeof(p_fresh) <> 'array' OR jsonb_array_length(p_fresh) > 100 THEN
   RAISE EXCEPTION 'INVALID_SAVED_SEARCH' USING ERRCODE='22023';
 END IF;
 SELECT * INTO s FROM public.hg_saved_searches WHERE id = p_id AND claim = p_claim FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'claim_lost'); END IF;
 IF NOT s.alerts THEN
   UPDATE public.hg_saved_searches SET claim = NULL WHERE id = s.id;
   RETURN jsonb_build_object('ok', false, 'reason', 'alerts_off');
 END IF;
 -- Listed right now, with a public page, and not a group the player owns or
 -- has ever had a membership row in.
 SELECT coalesce(jsonb_agg(jsonb_build_object('group', q.id, 'slug', q.slug, 'fp', q.fp) ORDER BY q.o), '[]'::jsonb)
   INTO sent_ FROM (
   SELECT DISTINCT ON (g.id) g.id, p.slug, x.value->>'fp' AS fp, x.o
   FROM jsonb_array_elements(p_fresh) WITH ORDINALITY x(value, o)
   JOIN public.commander_home_groups g ON g.id::text = x.value->>'group'
     AND g.is_active AND g.is_private IS NOT TRUE AND g.owner_id IS DISTINCT FROM s.user_id
   JOIN public.social_pages p ON p.linked_entity_type = 'home_group' AND p.linked_entity_id = g.id::text
     AND p.is_public AND p.slug ~* '^[a-z0-9_-]+$'
   WHERE length(x.value->>'fp') BETWEEN 1 AND 200 AND NOT (x.value->>'fp' = ANY (s.seen))
     AND NOT EXISTS (SELECT 1 FROM public.commander_home_members m WHERE m.group_id = g.id AND m.user_id = s.user_id)
   ORDER BY g.id, x.o) q;
 n_ := jsonb_array_length(sent_);
 marks_ := ARRAY(SELECT e.value->>'fp' FROM jsonb_array_elements(sent_) WITH ORDINALITY e(value, o) ORDER BY e.o);
 IF n_ = 0 THEN
   UPDATE public.hg_saved_searches SET claim = NULL, baselined = true WHERE id = s.id;
   RETURN jsonb_build_object('ok', true, 'alerted', false, 'matches', 0);
 END IF;
 IF NOT s.baselined THEN
   -- The first check after an opt-in records what already matches. Nothing is announced.
   UPDATE public.hg_saved_searches SET claim = NULL, baselined = true,
     seen = smarter_private.hg_saved_search_merge(marks_, seen) WHERE id = s.id;
   RETURN jsonb_build_object('ok', true, 'alerted', false, 'matches', n_, 'reason', 'baseline');
 END IF;
 IF s.alerted_at IS NOT NULL AND s.alerted_at > now() - interval '12 hours' THEN
   -- Held, not dropped: the first check after the window announces them.
   UPDATE public.hg_saved_searches SET claim = NULL WHERE id = s.id;
   RETURN jsonb_build_object('ok', true, 'alerted', false, 'matches', n_, 'reason', 'recently_alerted');
 END IF;
 INSERT INTO public.notifications (user_id, type, title, message, link, data, read)
 VALUES (s.user_id, 'home_game_new', 'New Match For Your Saved Search',
   CASE WHEN n_ = 1 THEN '"' || s.name || '" Has 1 New Game With An Open Seat.'
     ELSE '"' || s.name || '" Has ' || n_ || ' New Games With Open Seats.' END,
   CASE WHEN n_ = 1 THEN '/hub/home-games/' || (sent_->0->>'slug') ELSE '/hub/home-games?saved=' || s.id END,
   jsonb_build_object('alert_kind', 'saved_search', 'saved_search', s.id, 'count', n_,
     'groups', (SELECT jsonb_agg(e.value->'group' ORDER BY e.o) FROM jsonb_array_elements(sent_) WITH ORDINALITY e(value, o))),
   false)
 RETURNING id INTO note_;
 IF note_ IS NULL THEN
   -- The alert gate refused it (the player's preference or the staff switch).
   -- Nothing was announced, so nothing is marked: a later check may.
   UPDATE public.hg_saved_searches SET claim = NULL WHERE id = s.id;
   RETURN jsonb_build_object('ok', true, 'alerted', false, 'matches', n_, 'reason', 'not_permitted');
 END IF;
 UPDATE public.hg_saved_searches SET claim = NULL, alerted_at = now(),
   seen = smarter_private.hg_saved_search_merge(marks_, seen) WHERE id = s.id;
 RETURN jsonb_build_object('ok', true, 'alerted', true, 'matches', n_, 'notification', note_);
END $$;
REVOKE ALL ON FUNCTION public.hg_finish_saved_search_alert(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_finish_saved_search_alert(uuid,uuid,jsonb) TO service_role;

-- The installed alert gate with two edits: the saved search branch at the top,
-- and the cap count moved into smarter_private.hg_pushes_today.
CREATE OR REPLACE FUNCTION smarter_private.hg_filter_alert(n notifications)
 RETURNS notifications
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 epoch_ text;
 gid uuid; game uuid;
 kind text; local_time time; owner_ uuid; host_ uuid; state_ text; dest text; zone_ text; pushed_ int;
 prefs public.hg_alert_settings%ROWTYPE;
 m public.commander_home_members%ROWTYPE;
 p public.user_notification_preferences%ROWTYPE;
BEGIN
 -- Saved search alerts (20261222012124): a new listed game matched a search the
 -- player saved and opted in on. The player is NOT a member of the group, so
 -- none of the membership rules below apply and the row carries no group_id or
 -- game_id. It still answers to the staff switch, the player's own opt-in, the
 -- player's New Home Games preference and the six-a-day cap. The local day is
 -- the day of the first matched group, which must still be listed.
 IF n.type='home_game_new' AND n.data->>'alert_kind'='saved_search' THEN
   IF NOT smarter_private.hg_feature_on('saved_search_alerts') THEN RETURN NULL; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.hg_saved_searches s
     WHERE s.id=(n.data->>'saved_search')::uuid AND s.user_id=n.user_id AND s.alerts) THEN RETURN NULL; END IF;
   SELECT h.timezone INTO zone_ FROM public.commander_home_groups h
    WHERE h.id=(n.data->'groups'->>0)::uuid AND h.is_active AND h.is_private IS NOT TRUE;
   IF zone_ IS NULL THEN RETURN NULL; END IF;
   SELECT * INTO p FROM public.user_notification_preferences WHERE user_id=n.user_id;
   IF p.home_game_new_game_posted IS FALSE THEN RETURN NULL; END IF;
   IF NOT (n.data ? '_push') AND NOT EXISTS(SELECT 1 FROM public.notifications e WHERE e.id=n.id)
     AND smarter_private.hg_pushes_today(n.user_id,zone_)>=6 THEN
     n.data:=n.data||'{"_push":"in_app_only","hg_capped":true}'::jsonb;
   END IF;
   RETURN n;
 END IF;
 IF NOT (coalesce(n.data,'{}') ?| ARRAY['group_id','game_id']) THEN RETURN n; END IF;
 gid:=(n.data->>'group_id')::uuid; game:=(n.data->>'game_id')::uuid;
 kind:=CASE n.type
  WHEN 'home_game_new' THEN 'new' WHEN 'home_game_new_followed' THEN 'new'
  WHEN 'home_game_cancelled' THEN 'cancelled' WHEN 'home_game_rsvp' THEN 'rsvp'
  WHEN 'home_game_rsvp_confirmed' THEN 'rsvp' WHEN 'home_game_waitlist_promoted' THEN 'promoted'
  WHEN 'home_group_announcement' THEN 'announcement' WHEN 'home_group_announcement_followed' THEN 'announcement'
  ELSE n.data->>'alert_kind' END;
 IF game IS NOT NULL THEN
   SELECT g.group_id,g.host_id,g.status INTO gid,host_,state_ FROM public.commander_home_games g
    WHERE g.id=game AND (gid IS NULL OR g.group_id=gid);
   IF gid IS NULL OR state_='draft' OR (state_ IN ('cancelled','completed') AND kind NOT IN ('cancelled','ended'))
     OR (kind IN ('24h','2h') AND (state_ NOT IN ('scheduled','confirmed') OR
       NOT EXISTS (SELECT 1 FROM public.commander_home_rsvps r WHERE r.game_id=game AND r.user_id=n.user_id AND r.response='yes')))
     OR (kind='promoted' AND n.type='home_game_seat' AND NOT EXISTS (
       SELECT 1 FROM public.hg_seat_queue q WHERE q.game_id=game AND q.user_id=n.user_id AND q.state='offered'
       AND q.offered_until=(n.data->>'expires_at')::timestamptz AND q.offered_until>now()))
    THEN RETURN NULL; END IF;
 END IF;
 IF kind='available' AND EXISTS(SELECT 1 FROM public.hg_match_replies w JOIN public.commander_home_members b ON b.id=w.member_id
    WHERE w.game_id=game AND b.user_id=n.user_id AND w.reply='pass') THEN RETURN NULL; END IF;
 IF n.data->>'purpose' IN ('location','deadline','friend','preferred','reconfirm','confirmed') AND NOT smarter_private.hg_match_eligible(game,n.user_id,n.data->>'purpose') THEN RETURN NULL; END IF;
 -- A time zone edit can change the instant without changing the wall clock.
 IF n.data->>'purpose'='deadline' THEN
   SELECT extract(epoch FROM ((e.scheduled_date+e.start_time) AT TIME ZONE coalesce(nullif(e.timezone,''),g.timezone)))||':'||d.lead_minutes INTO epoch_
   FROM public.hg_decisions d JOIN public.commander_home_games e ON e.id=d.game_id
   JOIN public.commander_home_groups g ON g.id=e.group_id WHERE e.id=game;
   IF epoch_ IS NULL OR (n.data ? 'decision_epoch' AND n.data->>'decision_epoch' IS DISTINCT FROM epoch_) THEN
     RETURN NULL;
   END IF;
   n.data:=n.data||jsonb_build_object('decision_epoch',epoch_);
 END IF;
 -- Stamp the persisted confirmation at insert. At push or email claim,
 -- refuse a queued item from a superseded confirmation. Older untagged
 -- items are valid only if created on or after the current confirmation.
 IF n.data->>'purpose'='confirmed' THEN
   SELECT extract(epoch FROM d.confirmed_at)::text INTO epoch_
   FROM public.hg_decisions d WHERE d.game_id=game AND d.confirmed_at IS NOT NULL
    AND (n.data ? 'confirmation_epoch' OR n.created_at>=d.confirmed_at);
   IF epoch_ IS NULL OR (n.data ? 'confirmation_epoch' AND n.data->>'confirmation_epoch' IS DISTINCT FROM epoch_) THEN
     RETURN NULL;
   END IF;
   n.data:=n.data||jsonb_build_object('confirmation_epoch',epoch_);
 END IF;
 IF kind='2h' AND smarter_private.hg_match_eligible(game,n.user_id,'reconfirm') THEN
    n.title:='Still Playing?'; n.message:='Reconfirm Your RSVP Or Tell The Host If You Are Late.';
    n.data:=n.data||jsonb_build_object('purpose','reconfirm');
 END IF;
 IF gid IS NULL OR kind IS NULL THEN RETURN n; END IF;
 SELECT owner_id,timezone INTO owner_,zone_ FROM public.commander_home_groups WHERE id=gid AND is_active;
 IF owner_ IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO m FROM public.commander_home_members WHERE group_id=gid AND user_id=n.user_id;
 IF m.banned_at IS NOT NULL OR m.notifications_enabled IS FALSE OR m.status IN ('removed','banned','declined')
  OR (kind='new' AND m.notify_new_games IS FALSE)
  OR (kind IN ('24h','2h','changed','started','ended') AND m.notify_game_reminders IS FALSE)
  OR (kind IN ('announcement','stream','table') AND m.notify_announcements IS FALSE)
  OR (kind IN ('rsvp','reserved','available','promoted','late') AND m.notify_rsvp_updates IS FALSE)
 THEN RETURN NULL; END IF;
 IF n.user_id IS DISTINCT FROM owner_ AND n.user_id IS DISTINCT FROM host_ AND m.status IS DISTINCT FROM 'approved'
 AND NOT (kind IN ('new','announcement') AND EXISTS (SELECT 1 FROM public.commander_home_group_follows f
   WHERE f.group_id=gid AND f.user_id=n.user_id AND CASE WHEN kind='new' THEN f.notify_new_games ELSE f.notify_announcements END))
 THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.user_notification_preferences WHERE user_id=n.user_id;
 IF (kind='new' AND p.home_game_new_game_posted IS FALSE)
 OR (kind='cancelled' AND p.home_game_cancellations IS FALSE)
 OR (kind IN ('24h','2h','changed','started','ended') AND p.home_game_reminders IS FALSE)
 OR (kind IN ('announcement','stream','table') AND p.home_game_announcements IS FALSE)
 OR (kind='stream' AND p.live_notifications IS FALSE)
 OR (kind IN ('reserved','available','promoted') AND p.home_game_rsvp_confirmations IS FALSE)
 OR (kind='late' AND p.home_game_host_requests IS FALSE)
 THEN RETURN NULL; END IF;
 IF kind<>'announcement' AND EXISTS(SELECT 1 FROM public.hg_alert_settings
   WHERE group_id=gid AND user_id=owner_ AND host AND kind=ANY(muted)) THEN RETURN NULL; END IF;
 SELECT * INTO prefs FROM public.hg_alert_settings WHERE group_id=gid AND user_id=n.user_id AND NOT host;
 IF kind=ANY(prefs.muted) OR (kind='stream' AND prefs.user_id IS NULL) THEN RETURN NULL; END IF;
 local_time:=(now() AT TIME ZONE prefs.zone)::time;
 IF prefs.frequency='off' OR (prefs.frequency='essential' AND kind NOT IN ('cancelled','changed','reserved','promoted','2h','late'))
 OR (prefs.quiet_start<prefs.quiet_end AND local_time>=prefs.quiet_start AND local_time<prefs.quiet_end)
 OR (prefs.quiet_start>prefs.quiet_end AND (local_time>=prefs.quiet_start OR local_time<prefs.quiet_end))
 THEN n.data:=n.data||'{"_push":"in_app_only"}'::jsonb; END IF;
 -- Fatigue cap (20261217183142): six non-urgent Home Game pushes per player per
 -- local day of this alert's group, across every group. Decided once, at insert.
 IF NOT (n.data ? '_push') AND NOT smarter_private.hg_alert_urgent(kind,n.data->>'purpose')
  AND NOT EXISTS(SELECT 1 FROM public.notifications e WHERE e.id=n.id) THEN
   pushed_:=smarter_private.hg_pushes_today(n.user_id,zone_);
   IF pushed_>=6 THEN n.data:=n.data||'{"_push":"in_app_only","hg_capped":true}'::jsonb; END IF;
 END IF;
 IF kind='announcement' AND NOT n.data ? 'audience' THEN
   n.data:=n.data||jsonb_build_object('audience',CASE WHEN n.type='home_group_announcement_followed' THEN 'followers' ELSE 'members' END);
 END IF;
 IF game IS NOT NULL THEN
   SELECT '/hub/home-games/'||slug INTO dest FROM public.social_pages
     WHERE linked_entity_type='home_group' AND linked_entity_id=gid::text LIMIT 1;
   dest:=coalesce(dest,'/hub/commander/home-games/'||gid);
   n.link:=CASE WHEN n.data->>'purpose'='deadline' THEN '/hub/commander/home-games/'||gid||'/manage?tab=night'
     WHEN kind='cancelled' THEN dest||'?lineupEvent='||game||'&rsvpAction=ack#lineup'
     WHEN kind='ended' THEN dest
     ELSE dest||'?lineupEvent='||game||CASE WHEN kind IN ('available','promoted') THEN '&rsvpAction=seat' ELSE '' END||'#lineup' END;
 END IF;
 IF kind='cancelled' THEN
   n.title:='Home Game Cancelled'; n.message:='Open Your Home Game For Details.';
   n.data:=n.data-'reason';
 END IF;
 n.data:=n.data||jsonb_build_object('group_id',gid,'alert_kind',kind);
 RETURN n;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.hg_filter_alert(public.notifications) FROM PUBLIC,anon,authenticated,service_role;

DO $post$
BEGIN
 IF has_function_privilege('anon', 'public.hg_my_saved_searches()', 'EXECUTE')
  OR has_function_privilege('anon', 'public.hg_save_search(text,jsonb,text[])', 'EXECUTE')
  OR has_function_privilege('anon', 'public.hg_import_saved_searches(jsonb)', 'EXECUTE')
  OR has_function_privilege('anon', 'public.hg_remove_saved_search(uuid)', 'EXECUTE')
  OR has_function_privilege('anon', 'public.hg_mark_saved_search_seen(uuid,text[])', 'EXECUTE')
  OR has_function_privilege('anon', 'public.hg_set_saved_search_alerts(uuid,boolean,numeric,numeric)', 'EXECUTE')
  OR NOT has_function_privilege('authenticated', 'public.hg_save_search(text,jsonb,text[])', 'EXECUTE')
  OR has_function_privilege('authenticated', 'public.hg_claim_saved_search_alerts(integer)', 'EXECUTE')
  OR has_function_privilege('authenticated', 'public.hg_finish_saved_search_alert(uuid,uuid,jsonb)', 'EXECUTE')
  OR NOT has_function_privilege('service_role', 'public.hg_claim_saved_search_alerts(integer)', 'EXECUTE')
  OR NOT has_function_privilege('service_role', 'public.hg_finish_saved_search_alert(uuid,uuid,jsonb)', 'EXECUTE')
  OR has_function_privilege('authenticated', 'smarter_private.hg_pushes_today(uuid,text)', 'EXECUTE')
  OR has_function_privilege('authenticated', 'smarter_private.hg_filter_alert(public.notifications)', 'EXECUTE')
  OR NOT smarter_private.hg_saved_search_value_ok('{"search":"","sortBy":"default","filters":{"radius":"Any","gameType":"all","format":"all","selectedState":"all"},"prefs":{}}'::jsonb)
  OR smarter_private.hg_saved_search_value_ok('{"search":"","sortBy":"default","filters":{"radius":"Any"},"prefs":{}}'::jsonb)
  OR smarter_private.hg_saved_search_needs_point('{"filters":{"radius":"Any"}}'::jsonb)
  OR NOT smarter_private.hg_saved_search_needs_point('{"filters":{"radius":25}}'::jsonb)
  OR NOT smarter_private.hg_saved_search_personal('{"prefs":{"friends":true}}'::jsonb)
  OR smarter_private.hg_saved_search_personal('{"prefs":{"open":true}}'::jsonb)
  OR md5(pg_get_functiondef('smarter_private.hg_filter_alert(public.notifications)'::regprocedure)) IS DISTINCT FROM '57fea8581885b2518853aba1db9ab5d0'
 THEN RAISE EXCEPTION 'post-check failed: saved search alert boundary'; END IF;
END $post$;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_my_saved_searches
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_my_saved_searches();
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_save_search
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_save_search('Probe', '{"search":"","sortBy":"default","filters":{"radius":"Any","gameType":"all","format":"all","selectedState":"all"},"prefs":{}}'::jsonb, '{}'::text[]);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_import_saved_searches
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_import_saved_searches('[]'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_remove_saved_search
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_remove_saved_search(gen_random_uuid());
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_mark_saved_search_seen
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_mark_saved_search_seen(gen_random_uuid(), '{}'::text[]);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_set_saved_search_alerts
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_set_saved_search_alerts(gen_random_uuid(), false);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_claim_saved_search_alerts
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM * FROM public.hg_claim_saved_search_alerts(1);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_finish_saved_search_alert
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_finish_saved_search_alert(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.hg_filter_alert
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_filter_alert(NULL::public.notifications);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
