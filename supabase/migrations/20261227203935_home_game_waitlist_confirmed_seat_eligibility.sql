-- @live-proof: md5(pg_get_functiondef('public.promote_home_game_waitlist(uuid,uuid)'::regprocedure)) = 'e14a3c512ff9dc989311340fa28d15f3'
-- @live-proof: md5(pg_get_functiondef('public.fn_auto_promote_waitlist()'::regprocedure)) = 'e9e17569c2ea3cb94e8ba6a6897c0f10'
-- @live-proof: NOT has_function_privilege('anon','public.promote_home_game_waitlist(uuid,uuid)','EXECUTE') AND has_function_privilege('authenticated','public.promote_home_game_waitlist(uuid,uuid)','EXECUTE')
-- @live-proof: EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.commander_home_rsvps'::regclass AND tgfoid='public.fn_auto_promote_waitlist()'::regprocedure AND tgenabled IN ('O','A'))
-- Home Games: the final row after the RSVP guards, not the attempted
-- transition, owns the capacity debit, notification and audit receipt.
BEGIN;
SET LOCAL lock_timeout = '2s';

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.promote_home_game_waitlist(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'd822182cff511afd8c2b208ced76ba9d'
     OR md5(pg_get_functiondef('public.fn_auto_promote_waitlist()'::regprocedure))
       IS DISTINCT FROM '8b766658463b82b1e45e7d34ab13c0a5' THEN
    RAISE EXCEPTION 'Home Game waitlist functions changed, requalify before install';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION public.promote_home_game_waitlist(
    p_game_id uuid, p_caller_user_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  automatic boolean := pg_trigger_depth() > 0 AND p_caller_user_id IS NULL
    AND coalesce(current_setting('app.hg_waitlist_auto_promote',true),'') = '1';
  service boolean := auth.role() IS NOT DISTINCT FROM 'service_role';
  actor uuid := auth.uid();
  g record;
  candidate record;
  saved record;
  rules record;
  free integer;
  confirmed boolean;
  until_at timestamptz;
  promoted uuid[] := ARRAY[]::uuid[];
  empty_result jsonb := jsonb_build_object('success',true,'promoted_count',0,'promoted_user_ids','[]'::jsonb);
BEGIN
  IF NOT automatic AND NOT service AND
    (auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL OR actor IS DISTINCT FROM p_caller_user_id)
  THEN RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE='42501'; END IF;

  -- Serialize against capacity edits, other promotions and the numbered queue.
  SELECT e.*,h.owner_id,h.is_active AS group_active,h.requires_approval,h.timezone AS group_zone
    INTO g FROM public.commander_home_games e JOIN public.commander_home_groups h ON h.id=e.group_id
   WHERE e.id=p_game_id FOR UPDATE OF e FOR SHARE OF h;
  IF NOT FOUND THEN
    IF automatic THEN RETURN empty_result; END IF;
    RAISE EXCEPTION 'GAME_NOT_FOUND';
  END IF;
  IF NOT automatic AND NOT service AND actor IS DISTINCT FROM g.host_id AND actor IS DISTINCT FROM g.owner_id THEN
    PERFORM 1 FROM public.commander_home_members
      WHERE group_id=g.group_id AND user_id=actor AND role='admin' AND status='approved' AND banned_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AUTHORIZED' USING ERRCODE='42501'; END IF;
  END IF;
  IF g.status IS NULL OR g.status NOT IN ('scheduled','confirmed') OR g.group_active IS NOT TRUE THEN
    IF automatic THEN RETURN empty_result; END IF;
    RAISE EXCEPTION 'GAME_NOT_OPEN';
  END IF;
  until_at := (g.scheduled_date + coalesce(g.start_time,time '19:00'))
     AT TIME ZONE coalesce(nullif(g.timezone,''), nullif(g.group_zone,''), 'America/Chicago');
  IF g.rsvps_closed IS TRUE OR until_at IS NULL OR least(until_at,g.rsvp_closes_at)<=clock_timestamp() THEN
    RETURN empty_result || '{"closed":true}'::jsonb;
  END IF;
  IF EXISTS (SELECT 1 FROM public.hg_exchange WHERE game_id=p_game_id AND state='moving') THEN
    RETURN empty_result;
  END IF;
  IF EXISTS (SELECT 1 FROM public.hg_seat_queue WHERE game_id=p_game_id AND state IN ('waiting','offered','claiming')) THEN
    PERFORM public.hg_refresh_offers(p_game_id);
    RETURN empty_result || jsonb_build_object('offered_count',
      (SELECT count(*) FROM public.hg_seat_queue WHERE game_id=p_game_id AND state='offered'));
  END IF;
  SELECT allocation,paused INTO rules FROM public.hg_game_seat_rules WHERE game_id=p_game_id FOR SHARE;
  IF rules.paused OR coalesce(rules.allocation,'fifo')<>'fifo' THEN RETURN empty_result; END IF;

  -- Unconfirmed yes replies still hold seats. Do not use cached RSVP counts.
  SELECT coalesce(g.max_players,9)-coalesce(sum(1+greatest(bringing_guests,0)),0)
    INTO free FROM public.commander_home_rsvps WHERE game_id=p_game_id AND response='yes';
  IF free<=0 THEN RETURN empty_result || '{"seats_full":true}'::jsonb; END IF;
  confirmed := NOT (coalesce(g.address_visible_to,'approved')='approved'
    OR coalesce(g.settings->>'require_host_approval','false')='true'
    OR coalesce(g.requires_approval,true));

  FOR candidate IN
    SELECT r.id,r.user_id,coalesce(r.bringing_guests,0) AS guests
      FROM public.commander_home_rsvps r
     WHERE r.game_id=p_game_id AND r.response='waitlist'
     ORDER BY r.responded_at,r.id FOR UPDATE OF r SKIP LOCKED
  LOOP
    EXIT WHEN free<=0;
    CONTINUE WHEN candidate.guests<0 OR candidate.guests+1>free
      OR (candidate.guests>0 AND (g.allow_guests IS NOT TRUE OR candidate.guests>coalesce(g.guest_limit,0)));
    IF candidate.user_id IS DISTINCT FROM g.host_id AND candidate.user_id IS DISTINCT FROM g.owner_id THEN
      PERFORM 1 FROM public.commander_home_members WHERE group_id=g.group_id
        AND user_id=candidate.user_id AND status='approved' AND banned_at IS NULL FOR SHARE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
    END IF;
    EXIT WHEN least(until_at,g.rsvp_closes_at)<=clock_timestamp();
    UPDATE public.commander_home_rsvps
       SET response='yes',is_confirmed=confirmed
     WHERE id=candidate.id AND game_id=p_game_id AND user_id=candidate.user_id AND response='waitlist'
     RETURNING response,is_confirmed,bringing_guests INTO saved;
    CONTINUE WHEN NOT FOUND OR saved.response IS DISTINCT FROM 'yes';
    free := free - 1 - greatest(saved.bringing_guests,0);
    promoted := array_append(promoted,candidate.user_id);
    PERFORM public.fn_emit_home_notification(
      candidate.user_id,'home_game_waitlist_promoted',
      CASE WHEN saved.is_confirmed THEN 'Your Seat Is Confirmed' ELSE 'A Seat Opened Up' END,
      CASE WHEN saved.is_confirmed THEN 'You Are Off The Waitlist. Contact The Host For The Address.'
           ELSE 'Your RSVP Is Awaiting Host Approval. Your Seat Is Not Yet Confirmed.' END,
      '/hub/commander/home-games/'||g.group_id::text,
      jsonb_build_object('game_id',p_game_id,'group_id',g.group_id,'is_confirmed',saved.is_confirmed),
      'home_game_rsvp_confirmations');
  END LOOP;
  IF cardinality(promoted)>0 THEN
    INSERT INTO public.commander_home_audit_log(group_id,actor_id,target_type,target_id,action,metadata)
    VALUES(g.group_id,CASE WHEN automatic OR service THEN NULL ELSE actor END,'game',p_game_id,
           CASE WHEN automatic THEN 'waitlist.auto_promoted' ELSE 'waitlist.promoted' END,
           jsonb_build_object('promoted_count',cardinality(promoted),'promoted_user_ids',promoted));
  END IF;
  RETURN jsonb_build_object('success',true,'promoted_count',cardinality(promoted),'promoted_user_ids',promoted);
END
$body$;

REVOKE ALL ON FUNCTION public.promote_home_game_waitlist(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.promote_home_game_waitlist(uuid,uuid) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.fn_auto_promote_waitlist()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE prior text;
BEGIN
  IF OLD.response IS DISTINCT FROM 'yes' OR OLD.is_confirmed IS NOT TRUE
     OR (TG_OP='UPDATE' AND NEW.response IS NOT DISTINCT FROM 'yes') THEN RETURN NULL; END IF;
  prior := current_setting('app.hg_waitlist_auto_promote',true);
  PERFORM set_config('app.hg_waitlist_auto_promote','1',true);
  BEGIN
    PERFORM public.promote_home_game_waitlist(OLD.game_id,NULL);
  EXCEPTION WHEN OTHERS THEN
    -- Do not trap a player in a seat when a dependent promotion fails.
    RAISE WARNING 'Home Game waitlist promotion rolled back (%)', SQLSTATE;
  END;
  PERFORM set_config('app.hg_waitlist_auto_promote',coalesce(prior,''),true);
  RETURN NULL;
END
$body$;

-- A null target cannot match even a real game. Both the service and
-- unprivileged routes must refuse it without touching a roster.
-- @probe-for: public.promote_home_game_waitlist
DO $probe$
BEGIN
  BEGIN
    PERFORM public.promote_home_game_waitlist(NULL,NULL);
    RAISE EXCEPTION 'Empty waitlist promotion unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      IF SQLERRM <> 'UNAUTHORIZED' OR auth.role() = 'service_role' THEN RAISE; END IF;
    WHEN raise_exception THEN
      IF SQLERRM <> 'GAME_NOT_FOUND' OR auth.role() IS DISTINCT FROM 'service_role' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
