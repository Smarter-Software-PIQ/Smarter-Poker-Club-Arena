-- 20261218020023_home_game_feature_switches
-- @live-proof: to_regprocedure('smarter_private.hg_feature_on(text)') IS NOT NULL AND to_regprocedure('public.hg_set_feature_switch(text,boolean,text,uuid)') IS NOT NULL AND to_regprocedure('smarter_private.hg_expire_old_rows()') IS NOT NULL
-- @live-proof: md5(pg_get_functiondef('public.hg_smart_fill(uuid,text,jsonb)'::regprocedure)) = '1b314ec24828025b075b3711ce5398bb'
-- @live-proof: md5(pg_get_functiondef('public.hg_ops_watch(boolean)'::regprocedure)) = '2ea0a11526857edf8f0fbb7b5d840ddd'
--
-- TIER:    3
-- AFFECTS: new functions smarter_private.hg_feature_on,
--          public.hg_set_feature_switch, smarter_private.hg_expire_old_rows;
--          public.hg_smart_fill and public.hg_ops_watch edited in place.
-- NEEDS:   20261218015901_home_game_feature_switches_schema.
--
-- WHAT WAS WRONG: see 20261218015901. A misbehaving Home Games feature could
-- only be stopped by a release, and short-lived rows were never removed.
--
-- WHAT THIS CHANGES:
--   1. hg_feature_on(key): true unless the switch row says false. A missing
--      row reads as on, so a switch can only ever pause what it names.
--   2. hg_set_feature_switch: service role only, called by the staff
--      operations page after its admin check; records who and why.
--   3. hg_smart_fill refuses 'send' with FEATURE_PAUSED while fill_my_game is
--      off. Reading, previewing and member preferences still work. The edit
--      is one statement inserted at the top of the installed body: the body
--      must match its fingerprint and the anchor must occur exactly once.
--   4. hg_expire_old_rows, run by hg_ops_watch at most once a day, removes in
--      bounded batches: finished alert emails after 30 days, fatigue counters
--      after 14 days, hourly claim failure counts after 45 days, trust
--      counters after 2 days, setup drafts untouched for 90 days, and listing
--      view days after 400 days, invitation links a day past expiry, settled
--      (expired, declined, cancelled) seat offers of games over 30 days old,
--      and push receipts after 30 days. Every figure a report reads stays
--      inside its window (the journey and daily summary read at most 30 days).
--      Commander's legacy invite tokens are not swept here: their audit
--      trigger would copy each token into the permanent audit log.
--      Arrival details and links are already cleared when a game ends or a
--      group closes (20261217183046); no camera health is stored.
-- The other two switches (open_seats_nearby, stream_the_room) and
-- alert_email_fallback are read by World Hub's routes and screens.
-- periodic-work: none added (rides hg_ops_watch).
--
-- UNDO: reinstall hg_smart_fill (md5 6c44103a799cdbfed2284e9190c245f1) and
-- hg_ops_watch (md5 635e8f87c1b976936d80d54d059f1f78) by removing the inserted statement, then
-- drop the three functions.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_feature_switches') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218015901_home_game_feature_switches_schema first';
  END IF;
  IF to_regprocedure('smarter_private.hg_feature_on(text)') IS NOT NULL
     OR to_regprocedure('public.hg_set_feature_switch(text,boolean,text,uuid)') IS NOT NULL
     OR to_regprocedure('smarter_private.hg_expire_old_rows()') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: a feature switch function already exists';
  END IF;
  IF md5(pg_get_functiondef('public.hg_smart_fill(uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '6c44103a799cdbfed2284e9190c245f1' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_smart_fill(uuid,text,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.hg_ops_watch(boolean)'::regprocedure)) IS DISTINCT FROM '635e8f87c1b976936d80d54d059f1f78' THEN
    RAISE EXCEPTION 'preimage drift: public.hg_ops_watch(boolean)';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.hg_feature_on(p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, public AS $$
 SELECT coalesce((SELECT s.enabled FROM public.hg_feature_switches s WHERE s.key = p_key), true)
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_feature_on(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.hg_set_feature_switch(p_key text, p_enabled boolean, p_reason text, p_admin uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE r public.hg_feature_switches;
BEGIN
 IF p_key IS NULL OR p_enabled IS NULL OR p_admin IS NULL THEN RAISE EXCEPTION 'INVALID_SWITCH' USING ERRCODE='22023'; END IF;
 IF NOT p_enabled AND length(trim(coalesce(p_reason, ''))) < 3 THEN RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE='22023'; END IF;
 UPDATE public.hg_feature_switches SET enabled = p_enabled, reason = left(nullif(trim(p_reason), ''), 200),
   updated_at = now(), updated_by = p_admin
  WHERE key = p_key RETURNING * INTO r;
 IF NOT FOUND THEN RAISE EXCEPTION 'UNKNOWN_SWITCH' USING ERRCODE='22023'; END IF;
 RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.hg_set_feature_switch(text,boolean,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_set_feature_switch(text,boolean,text,uuid) TO service_role;

CREATE FUNCTION smarter_private.hg_expire_old_rows() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE n_emails int; n_fatigue int; n_claims int; n_trust int; n_drafts int; n_views int;
  n_invites int; n_offers int; n_receipts int;
BEGIN
 UPDATE public.hg_ops_watch_state SET last_expiry = current_date
  WHERE id AND (last_expiry IS NULL OR last_expiry < current_date);
 IF NOT FOUND THEN RETURN jsonb_build_object('ran', false); END IF;
 DELETE FROM public.hg_alert_emails WHERE ctid IN (SELECT ctid FROM public.hg_alert_emails
   WHERE status IN ('sent','failed','skipped') AND created_at < now() - interval '30 days' LIMIT 5000);
 GET DIAGNOSTICS n_emails = ROW_COUNT;
 DELETE FROM public.hg_alert_fatigue WHERE ctid IN (SELECT ctid FROM public.hg_alert_fatigue
   WHERE day < current_date - 14 LIMIT 5000);
 GET DIAGNOSTICS n_fatigue = ROW_COUNT;
 DELETE FROM public.hg_claim_failures_hourly WHERE ctid IN (SELECT ctid FROM public.hg_claim_failures_hourly
   WHERE hour < now() - interval '45 days' LIMIT 5000);
 GET DIAGNOSTICS n_claims = ROW_COUNT;
 DELETE FROM public.hg_trust_events WHERE ctid IN (SELECT ctid FROM public.hg_trust_events
   WHERE at < now() - interval '2 days' LIMIT 5000);
 GET DIAGNOSTICS n_trust = ROW_COUNT;
 DELETE FROM public.hg_setup_drafts WHERE ctid IN (SELECT ctid FROM public.hg_setup_drafts
   WHERE updated_at < now() - interval '90 days' LIMIT 5000);
 GET DIAGNOSTICS n_drafts = ROW_COUNT;
 DELETE FROM public.hg_listing_views WHERE ctid IN (SELECT ctid FROM public.hg_listing_views
   WHERE day < current_date - 400 LIMIT 5000);
 GET DIAGNOSTICS n_views = ROW_COUNT;
 -- An invitation link past its expiry can never be redeemed again.
 DELETE FROM public.hg_invitations WHERE ctid IN (SELECT ctid FROM public.hg_invitations
   WHERE expires_at < now() - interval '1 day' LIMIT 5000);
 GET DIAGNOSTICS n_invites = ROW_COUNT;
 -- Settled seat offers for a game more than 30 days gone. A claimed place is
 -- attendance history and stays. Small batches: each delete signals its board.
 DELETE FROM public.hg_seat_queue WHERE ctid IN (SELECT q.ctid FROM public.hg_seat_queue q
   JOIN public.commander_home_games g ON g.id = q.game_id
   WHERE q.state IN ('expired','declined','cancelled') AND g.scheduled_date < current_date - 30 LIMIT 1000);
 GET DIAGNOSTICS n_offers = ROW_COUNT;
 -- Per-device push receipts; the delivery figures read at most 30 days.
 DELETE FROM public.hg_message_receipts WHERE ctid IN (SELECT ctid FROM public.hg_message_receipts
   WHERE issued < now() - interval '30 days' LIMIT 5000);
 GET DIAGNOSTICS n_receipts = ROW_COUNT;
 RETURN jsonb_build_object('ran', true, 'alert_emails', n_emails, 'fatigue', n_fatigue, 'claim_failures', n_claims,
   'trust_events', n_trust, 'setup_drafts', n_drafts, 'listing_views', n_views,
   'invitations', n_invites, 'seat_offers', n_offers, 'message_receipts', n_receipts);
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_expire_old_rows() FROM PUBLIC, anon, authenticated;

-- Insert one statement into each installed body, in place.
DO $edit$
DECLARE
  smart text := pg_get_functiondef('public.hg_smart_fill(uuid,text,jsonb)'::regprocedure);
  watch text := pg_get_functiondef('public.hg_ops_watch(boolean)'::regprocedure);
  smart_at constant text := E'BEGIN\n SELECT * INTO h FROM public.commander_home_groups WHERE id=g AND is_active;\n';
  watch_at constant text := E' IF NOT FOUND THEN RETURN jsonb_build_object(''ran'',false); END IF;\n';
BEGIN
  IF (length(smart) - length(replace(smart, smart_at, ''))) / length(smart_at) <> 1
     OR (length(watch) - length(replace(watch, watch_at, ''))) / length(watch_at) <> 1 THEN
    RAISE EXCEPTION 'pre-flight failed: insertion points are not unique';
  END IF;
  EXECUTE replace(smart, smart_at, E'BEGIN\n IF p_action=''send'' AND NOT smarter_private.hg_feature_on(''fill_my_game'') THEN\n   RAISE EXCEPTION ''FEATURE_PAUSED'' USING ERRCODE=''P0001''; END IF;\n SELECT * INTO h FROM public.commander_home_groups WHERE id=g AND is_active;\n');
  EXECUTE replace(watch, watch_at, watch_at || E' PERFORM smarter_private.hg_expire_old_rows();\n');
END $edit$;

-- The grants production already holds, named so neither replace can reopen one.
REVOKE ALL ON FUNCTION public.hg_smart_fill(uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_smart_fill(uuid,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.hg_ops_watch(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_ops_watch(boolean) TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.hg_smart_fill(uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '1b314ec24828025b075b3711ce5398bb'
     OR md5(pg_get_functiondef('public.hg_ops_watch(boolean)'::regprocedure)) IS DISTINCT FROM '2ea0a11526857edf8f0fbb7b5d840ddd' THEN
    RAISE EXCEPTION 'post-apply assertion failed: an edited body is not the reviewed one';
  END IF;
END $post$;

-- Function probes (law a-migration-proves-its-functions-before-commit). Always undone.
-- @probe-for: public.hg_smart_fill
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_smart_fill(gen_random_uuid(), 'preview', '{}'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up group: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_ops_watch
DO $probe$
BEGIN
  PERFORM public.hg_ops_watch(true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_set_feature_switch
-- @probe-for: smarter_private.hg_expire_old_rows
-- @probe-for: smarter_private.hg_feature_on
DO $probe$
BEGIN
  PERFORM smarter_private.hg_feature_on('fill_my_game');
  PERFORM public.hg_set_feature_switch('fill_my_game', false, 'probe', gen_random_uuid());
  IF smarter_private.hg_feature_on('fill_my_game') THEN RAISE EXCEPTION 'probe failed: switch did not pause'; END IF;
  PERFORM smarter_private.hg_expire_old_rows();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
