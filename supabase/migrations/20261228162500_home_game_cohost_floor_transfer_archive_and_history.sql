-- Home Games: co-host & backup-host floor authority, post-completion check-in
-- reconciliation, ownership transfer open-game continuity, false-positive age
-- flag recovery, actor-attributed settings history, and soft archive/reactivate.
-- @live-proof: to_regprocedure('smarter_private.hg_floor_host(uuid,uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_set_group_active(uuid,boolean)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon','public.hg_lineup_action(uuid,text,jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.hg_lineup_action(uuid,text,jsonb)','EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.hg_floor_host(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.hg_floor_host(uuid,uuid)','EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated','public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb)','EXECUTE') AND has_function_privilege('service_role','public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.hg_set_group_active(uuid,boolean)','EXECUTE') AND has_function_privilege('authenticated','public.hg_set_group_active(uuid,boolean)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_floor_host(uuid,uuid)'::regprocedure)) = '6729ec81779f2808ca9f68f0f86d6732'
-- @live-proof: md5(pg_get_functiondef('public.hg_lineup_action(uuid,text,jsonb)'::regprocedure)) = '117a6786e8b113aec7e9abddf75cc132'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_command(uuid,text,jsonb)'::regprocedure)) = '4b58607ebc05ec6ddee44547279e5233'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_check_allocation()'::regprocedure)) = 'b7298ae0106cb0940b4edeb8a8435812'
-- @live-proof: md5(pg_get_functiondef('public.hg_access_change()'::regprocedure)) = '0a80dc866d4604b942408aaab85b376c'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_move_ownership(uuid,uuid,uuid)'::regprocedure)) = '4aee13d5da59ab7585884a548792230f'
-- @live-proof: md5(pg_get_functiondef('public.hg_transfer_group(uuid,uuid)'::regprocedure)) = 'f0accd9af0acbb04f9379fc553b8f13e'
-- @live-proof: md5(pg_get_functiondef('public.hg_review_age_flag(uuid,text,uuid)'::regprocedure)) = 'a25d58263abbdd07c8931ef2318ad7a6'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_settings_history()'::regprocedure)) = '7f9bddfc732fca4352fe6fee4b36e4f4'
-- @live-proof: md5(pg_get_functiondef('public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb)'::regprocedure)) = '3c3ba63652396ba2346b0916a34d1d0d'
-- @live-proof: md5(pg_get_functiondef('public.hg_set_group_active(uuid,boolean)'::regprocedure)) = '6464b7c941fb6182cab6a731c1bcbdf0'
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $pre$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.hg_lineup_action(uuid,text,jsonb)', '357632d2b83057c71d564a5d005734ee'),
    ('smarter_private.hg_command(uuid,text,jsonb)', '8db0f4759f71522365df1c0c17c554dc'),
    ('public.hg_access_change()', '3dabf260dfddd86a020bcf0f9e6cb141'),
    ('smarter_private.hg_move_ownership(uuid,uuid,uuid)', 'c3c34e133b8270a21c6ed2237969f589'),
    ('public.hg_transfer_group(uuid,uuid)', 'ab90f1d6071ab66ef9a35a67dcd816eb'),
    ('public.hg_review_age_flag(uuid,text,uuid)', '14b043b8b4a01ef3e4bb9cbebc0cb01b'),
    ('smarter_private.hg_settings_history()', '83d60941b952a88b993c59d3334c2cca')
  ) AS v(sig, hash) LOOP
    IF to_regprocedure(f.sig) IS NULL OR md5(pg_get_functiondef(to_regprocedure(f.sig))) IS DISTINCT FROM f.hash THEN
      RAISE EXCEPTION 'preimage drift: %', f.sig;
    END IF;
  END LOOP;
  IF to_regprocedure('smarter_private.hg_check_allocation()') IS NULL
     OR position('SEAT_OFFER_REQUIRED' IN pg_get_functiondef('smarter_private.hg_check_allocation()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'preimage drift: smarter_private.hg_check_allocation()';
  END IF;
  IF to_regprocedure('smarter_private.hg_floor_host(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb)') IS NOT NULL
     OR to_regprocedure('public.hg_set_group_active(uuid,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Home Games floor/lifecycle routines already exist';
  END IF;
END $pre$;

-- Shared floor-authority predicate: group owner, game host, approved non-banned
-- co-host (admin / can_host), or the designated game-night backup helper while
-- the event window is active.
CREATE FUNCTION smarter_private.hg_floor_host(p_game uuid, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  e record;
  starts timestamptz;
BEGIN
  IF p_game IS NULL OR p_actor IS NULL THEN RETURN false; END IF;
  SELECT g.id, g.group_id, g.host_id, g.status, g.scheduled_date, g.start_time,
         g.timezone AS game_zone, h.owner_id, h.is_active, h.timezone AS group_zone
    INTO e
    FROM public.commander_home_games g
    JOIN public.commander_home_groups h ON h.id = g.group_id
   WHERE g.id = p_game;
  IF NOT FOUND OR e.is_active IS NOT TRUE THEN RETURN false; END IF;
  IF p_actor = e.owner_id OR p_actor = e.host_id THEN RETURN true; END IF;
  IF EXISTS (
    SELECT 1 FROM public.commander_home_members m
     WHERE m.group_id = e.group_id AND m.user_id = p_actor
       AND m.status = 'approved' AND m.banned_at IS NULL
       AND (m.role = 'admin' OR m.can_host IS TRUE)
  ) THEN
    RETURN true;
  END IF;
  starts := (e.scheduled_date + coalesce(e.start_time, time '19:00'))
    AT TIME ZONE coalesce(nullif(e.game_zone, ''), nullif(e.group_zone, ''), 'America/Chicago');
  IF (e.status = 'in_progress' OR (e.status IN ('scheduled', 'confirmed') AND starts + interval '12 hours' > now()))
     AND EXISTS (
       SELECT 1 FROM public.hg_plans p
         JOIN public.commander_home_members m ON m.group_id = e.group_id AND m.user_id = p_actor
        WHERE p.game_id = e.id AND p.helper = p_actor
          AND m.status = 'approved' AND m.banned_at IS NULL
     ) THEN
    RETURN true;
  END IF;
  RETURN false;
END
$body$;
REVOKE ALL ON FUNCTION smarter_private.hg_floor_host(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.hg_check_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $body$
BEGIN
 IF NEW.status NOT IN ('reserved','seated') OR
   (TG_OP='UPDATE' AND OLD.status IN ('reserved','seated') AND OLD.seat_event_id=NEW.seat_event_id AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id)
 THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM public.hg_game_seat_rules WHERE game_id=NEW.seat_event_id AND allocation<>'fifo')
  AND NOT EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=NEW.seat_event_id AND user_id=NEW.user_id
    AND state='claiming' AND table_id=NEW.table_id AND seat_number=NEW.seat_number)
  AND NOT EXISTS(SELECT 1 FROM public.hg_exchange WHERE game_id=NEW.seat_event_id AND initiator=NEW.id AND state='moving')
  AND NOT (smarter_private.hg_floor_host(NEW.seat_event_id, auth.uid()) AND NEW.claimed_by_user_id=auth.uid() AND
      (NEW.is_guest OR NEW.user_id IS DISTINCT FROM auth.uid()))
 THEN RAISE EXCEPTION 'SEAT_OFFER_REQUIRED'; END IF;
 RETURN NEW;
END
$body$;
REVOKE ALL ON FUNCTION smarter_private.hg_check_allocation() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.hg_command(eid uuid, cmd text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 actor uuid:=auth.uid(); e record; host boolean; a record; b record; q record; t record; person record;
 x uuid; cmd_id uuid; dest uuid; n int; mins int; guest boolean; label text; title text; due timestamptz; changed int:=0;
BEGIN
 SELECT g.*,h.owner_id,coalesce(r.rolling,false) rolling,coalesce(r.transfers,true) transfers
 INTO STRICT e FROM public.commander_home_games g JOIN public.commander_home_groups h ON h.id=g.group_id
 LEFT JOIN public.hg_game_seat_rules r ON r.game_id=g.id WHERE g.id=eid FOR UPDATE OF g;
 host:=smarter_private.hg_floor_host(eid,actor);
 IF cmd IN ('policy','approve','challenge','walkin','admit') AND NOT host THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
 IF cmd='policy' THEN
   IF e.format IS DISTINCT FROM 'cash' AND p->>'rolling'='true' THEN RAISE EXCEPTION 'CASH_ONLY'; END IF;
   INSERT INTO public.hg_game_seat_rules(game_id,allocation,rolling,transfers,paused)
     VALUES(eid,p->>'allocation',(p->>'rolling')::boolean,(p->>'transfers')::boolean,(p->>'paused')::boolean)
   ON CONFLICT(game_id) DO UPDATE SET allocation=excluded.allocation,rolling=excluded.rolling,
     transfers=excluded.transfers,paused=excluded.paused;
   IF p->>'transfers'='false' THEN UPDATE public.hg_exchange SET state='closed' WHERE game_id=eid AND state='pending'; END IF;
 ELSIF cmd='approve' THEN
   UPDATE public.hg_seat_queue SET approved_at=clock_timestamp() WHERE id=(p->>'queue')::uuid
     AND game_id=eid AND state='waiting' AND joined_at=(p->>'joined')::timestamptz;
   IF NOT FOUND THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
 ELSIF cmd='challenge' THEN
   mins:=(p->>'minutes')::int;
   IF mins IS NULL OR mins NOT BETWEEN 10 AND 1440 OR e.rsvps_closed IS TRUE OR e.rsvp_closes_at<=now()+make_interval(mins=>mins)
   THEN RAISE EXCEPTION 'INVALID_WINDOW'; END IF;
   due:=now()+make_interval(mins=>mins);
   FOR a IN
     SELECT s.id,s.user_id FROM public.commander_home_seat_reservations s
      JOIN public.commander_home_rsvps v ON v.user_id=s.user_id AND v.game_id=eid
     WHERE s.seat_event_id=eid AND s.status='reserved' AND NOT s.is_guest AND v.response='yes'
       AND s.arrival_at IS NULL AND v.checked_in_at IS NULL AND s.late_until IS NULL
       AND NOT EXISTS(SELECT 1 FROM public.hg_ticket k WHERE k.reservation=s.id AND k.requested IS NOT NULL)
     FOR UPDATE OF s
   LOOP
     INSERT INTO public.hg_ticket(reservation,confirm_by,requested) VALUES(a.id,due,now())
      ON CONFLICT(reservation) DO UPDATE SET confirm_by=excluded.confirm_by,requested=excluded.requested;
     PERFORM smarter_private.hg_deliver_alert(e.group_id,eid,'reserved','direct','Confirm Your Seat',
       'Reconfirm In The Lineup Within '||mins||' Minutes To Keep Your Seat.','reconfirm:'||a.id,a.user_id,NULL,NULL,true,due);
     changed:=changed+1;
   END LOOP;
 ELSIF cmd IN ('walkin','admit') THEN
   guest:=cmd='walkin';
   IF e.format IS DISTINCT FROM 'cash' OR e.rsvps_closed OR e.rsvp_closes_at<=now() THEN RAISE EXCEPTION 'RSVPS_CLOSED'; END IF;
   IF guest THEN
     IF NOT coalesce(e.allow_guests,false) OR coalesce(e.guest_limit,0)<1 THEN RAISE EXCEPTION 'GUESTS_DISABLED'; END IF;
     SELECT m.id,m.user_id,m.display_name INTO person FROM public.commander_home_members m
       WHERE m.id=(p->>'member')::uuid AND m.group_id=e.group_id AND m.status='approved' AND m.is_roster_only
         AND m.user_id IS NULL AND m.banned_at IS NULL FOR UPDATE;
     IF NOT FOUND OR EXISTS(SELECT 1 FROM public.commander_home_seat_reservations WHERE seat_event_id=eid AND
          member_id=person.id AND status IN ('reserved','seated')) THEN RAISE EXCEPTION 'PLAYER_UNAVAILABLE'; END IF;
     IF EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=eid AND state='waiting') THEN RAISE EXCEPTION 'WAITING_FIRST'; END IF;
     dest:=(p->>'table')::uuid; n:=(p->>'seat')::int;
     label:=coalesce(nullif(trim(person.display_name),''),'Guest');
   ELSE
     SELECT * INTO q FROM public.hg_seat_queue WHERE game_id=eid AND state='offered' AND offer_id=(p->>'offer')::uuid
       AND ready_at IS NOT NULL AND offered_until>clock_timestamp() FOR UPDATE;
     IF NOT FOUND OR NOT e.rolling THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
     SELECT m.id,q.user_id AS user_id INTO person FROM public.commander_home_members m
       WHERE m.group_id=e.group_id AND m.user_id=q.user_id AND m.status='approved' AND m.banned_at IS NULL FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'PLAYER_UNAVAILABLE'; END IF;
     dest:=q.table_id; n:=q.seat_number; label:=public.fn_hg_caller_display_name(q.user_id);
     UPDATE public.hg_seat_queue SET state='claiming' WHERE id=q.id;
     UPDATE public.commander_home_rsvps SET response='yes',seat_number=n,checked_in_at=now(),checked_in_by=actor
       WHERE game_id=eid AND user_id=q.user_id RETURNING response INTO title;
     IF title IS DISTINCT FROM 'yes' THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
   END IF;
   SELECT * INTO t FROM public.commander_home_game_tables WHERE id=dest AND game_id=eid
      AND status IN ('running','open_for_rsvp') AND n BETWEEN 1 AND max_seats FOR UPDATE;
   IF NOT FOUND OR (NOT guest AND t.status<>'running') THEN RAISE EXCEPTION 'TABLE_CHANGED'; END IF;
   x:=gen_random_uuid();
   IF t.status='running' THEN
     INSERT INTO public.hg_ticket(reservation,admission) VALUES(x,pg_current_xact_id());
   END IF;
   INSERT INTO public.commander_home_seat_reservations(id,table_id,seat_number,user_id,member_id,guest_name,is_guest,
      claimed_by_user_id,status,seated_at,arrival_at)
     VALUES(x,dest,n,person.user_id,person.id,CASE WHEN guest THEN left(label,120) END,guest,
       actor,CASE WHEN t.status='running' THEN 'seated' ELSE 'reserved' END,CASE WHEN t.status='running' THEN now() END,now())
      RETURNING id INTO x;
   IF t.status='running' THEN
     INSERT INTO public.commander_home_seats(game_id,table_id,seat_number,user_id,player_name,status,seated_at,reservation_id)
       VALUES(eid,dest,n,person.user_id,left(label,120),'seated',now(),x);
   END IF;
   IF NOT guest THEN UPDATE public.hg_seat_queue SET state='claimed' WHERE id=q.id; END IF;
 ELSIF cmd IN ('accept_swap','decline_swap') THEN
   UPDATE public.hg_exchange z SET state=CASE WHEN cmd='accept_swap' THEN 'moving' ELSE 'closed' END
     FROM public.commander_home_seat_reservations src,public.commander_home_seat_reservations dst
    WHERE z.game_id=eid AND z.id=(p->>'swap')::uuid AND z.state='pending' AND z.created_at>now()-interval '10 minutes'
      AND src.id=z.initiator AND dst.id=z.recipient AND e.transfers AND
        (dst.user_id=actor OR (cmd='decline_swap' AND src.user_id=actor));
   IF NOT FOUND THEN RAISE EXCEPTION 'SWAP_CHANGED'; END IF;
 ELSE
   SELECT * INTO a FROM public.commander_home_seat_reservations s
     WHERE s.id=(p->>'reservation')::uuid AND s.seat_event_id=eid AND s.status IN ('reserved','seated')
       AND (s.user_id=actor OR (host AND cmd IN ('break','return','clear_relief'))) FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'RESERVATION_INACTIVE'; END IF;
   x:=a.id;
   INSERT INTO public.hg_ticket(reservation) VALUES(x) ON CONFLICT DO NOTHING;
   IF cmd='swap' THEN
     SELECT * INTO b FROM public.commander_home_seat_reservations
       WHERE seat_event_id=eid AND table_id=(p->>'table')::uuid AND seat_number=(p->>'seat')::integer
         AND user_id<>actor AND status='reserved' AND NOT is_guest FOR UPDATE;
     IF NOT FOUND OR NOT e.transfers OR e.rsvps_closed OR e.rsvp_closes_at<=now() OR a.status<>'reserved' OR a.is_guest OR
       EXISTS(SELECT 1 FROM public.hg_exchange WHERE game_id=eid AND
         ((initiator=x AND created_at>now()-interval '2 minutes') OR
           (state='pending' AND created_at>now()-interval '10 minutes' AND (initiator IN (x,b.id) OR recipient IN (x,b.id)))))
     THEN RAISE EXCEPTION 'SWAP_CHANGED'; END IF;
     INSERT INTO public.hg_exchange(game_id,initiator,recipient,old_table,new_table,old_seat,new_seat)
       VALUES(eid,x,b.id,a.table_id,b.table_id,a.seat_number,b.seat_number) RETURNING id INTO cmd_id;
     PERFORM smarter_private.hg_deliver_alert(e.group_id,eid,'reserved','direct','Seat Swap Request',
       'Review Your Swap Request On The Lineup.','swap:'||cmd_id,b.user_id,NULL,NULL,true,now()+interval '10 minutes');
   ELSIF cmd='eta' AND a.status='reserved' AND a.arrival_at IS NULL THEN
     mins:=(p->>'minutes')::int;
     IF mins NOT BETWEEN 0 AND 180 THEN RAISE EXCEPTION 'INVALID_WINDOW'; END IF;
     UPDATE public.hg_ticket SET eta=CASE WHEN mins IS NOT NULL THEN now()+make_interval(mins=>mins) END WHERE reservation=x;
   ELSIF cmd='access' THEN
     UPDATE public.hg_ticket SET access_request=(p->>'enabled')::boolean WHERE reservation=x;
   ELSIF cmd='confirm' THEN
     UPDATE public.hg_ticket SET confirmed=now() WHERE reservation=x AND confirmed IS NULL AND confirm_by>clock_timestamp();
     IF NOT FOUND THEN RAISE EXCEPTION 'CONFIRMATION_CLOSED'; END IF;
   ELSIF cmd IN ('break','return') AND a.status='seated' THEN
     UPDATE public.commander_home_seats SET status=CASE WHEN cmd='break' THEN 'away' ELSE 'seated' END,
       away_since=CASE WHEN cmd='break' THEN now() END
       WHERE reservation_id=x AND status=CASE WHEN cmd='break' THEN 'seated' ELSE 'away' END;
     IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
     UPDATE public.hg_ticket SET away_since=CASE WHEN cmd='break' THEN now() END WHERE reservation=x;
   ELSIF cmd IN ('relief','clear_relief') AND a.status='seated' THEN
     UPDATE public.hg_ticket SET relief=CASE WHEN cmd='relief' THEN now() END WHERE reservation=x;
   ELSE RAISE EXCEPTION 'INVALID_ACTION'; END IF;
 END IF;
 PERFORM public.hg_refresh_offers(eid);
 PERFORM smarter_private.hg_board_signal(e.group_id);
 RETURN jsonb_build_object('ok',true,'changed',changed);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.hg_command(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.hg_lineup_action(p_game uuid, p_action text, p_input jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 uid uuid:=auth.uid(); g record; host boolean; s record; q record; seat_no int;
 reply text; source uuid; dest uuid; deadline timestamptz; old_guc text; selected uuid; assigned int:=0;
BEGIN
 IF uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
 SELECT e.*,h.owner_id,coalesce(r.offer_minutes,10) mins,r.arrival_minutes
 INTO g FROM public.commander_home_games e JOIN public.commander_home_groups h ON e.group_id=h.id
 LEFT JOIN public.hg_game_seat_rules r ON r.game_id=e.id
 WHERE e.id=p_game AND h.is_active
 AND (e.status IN ('scheduled','confirmed','in_progress')
      OR (p_action='checkin' AND e.status='completed' AND e.scheduled_date>=current_date-2))
 AND (h.owner_id=uid OR EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=e.group_id
   AND m.user_id=uid AND m.status='approved'))
 AND NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=e.group_id
   AND m.user_id=uid AND m.status IN ('banned','declined'))
 FOR UPDATE OF e;
 IF NOT FOUND THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;
 host:=smarter_private.hg_floor_host(p_game,uid);
 IF g.status='completed' AND NOT host THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;
 IF left(p_action,4)='cmd_' THEN RETURN smarter_private.hg_command(p_game,substr(p_action,5),p_input); END IF;
 IF p_action IN ('rules','move','release','remove','open','promote') AND NOT host THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
 IF p_action IN ('yes','maybe','no','wait','accept','decline') AND
    (g.rsvps_closed IS TRUE OR g.rsvp_closes_at<=clock_timestamp()) THEN RAISE EXCEPTION 'RSVPS_CLOSED'; END IF;

 IF p_action IN ('yes','maybe','no','wait') THEN
   IF p_action='wait' AND EXISTS(SELECT 1 FROM public.commander_home_seat_reservations
      WHERE seat_event_id=p_game AND user_id=uid AND NOT is_guest AND status IN ('reserved','seated'))
   THEN RAISE EXCEPTION 'ALREADY_SEATED'; END IF;
   IF p_action='wait' AND NOT EXISTS(SELECT 1 FROM public.commander_home_game_tables WHERE game_id=p_game AND status IN ('open_for_rsvp','running'))
   THEN RAISE EXCEPTION 'TABLE_NOT_OPEN'; END IF;
   SELECT response INTO reply FROM public.commander_home_rsvps WHERE game_id=p_game AND user_id=uid;
   IF p_action='wait' AND reply='yes' THEN
     INSERT INTO public.hg_seat_queue(game_id,user_id) VALUES(p_game,uid)
     ON CONFLICT(game_id,user_id) DO UPDATE SET state='waiting',joined_at=clock_timestamp(),offer_id=NULL,
        offered_until=NULL,table_id=NULL,seat_number=NULL WHERE hg_seat_queue.state NOT IN ('waiting','offered');
   ELSE
     reply:=CASE WHEN p_action='wait' THEN 'waitlist' ELSE p_action END;
     INSERT INTO public.commander_home_rsvps(game_id,user_id,response) VALUES(p_game,uid,reply)
       ON CONFLICT(game_id,user_id) DO UPDATE SET response=reply
       RETURNING response INTO reply;
   END IF;
   PERFORM public.hg_refresh_offers(p_game);
   RETURN jsonb_build_object('response',reply);
 ELSIF p_action IN ('accept','decline','leave','remove') THEN
   SELECT * INTO q FROM public.hg_seat_queue WHERE game_id=p_game AND state IN ('waiting','offered')
      AND CASE WHEN p_action='remove' THEN id=(p_input->>'queue')::uuid ELSE user_id=uid END FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
   IF p_action IN ('accept','decline') AND (q.state<>'offered' OR q.offer_id IS DISTINCT FROM (p_input->>'offer')::uuid)
   THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
   IF p_action='accept' THEN
     IF q.offered_until<=clock_timestamp() THEN
       PERFORM public.hg_refresh_offers(p_game);
       RETURN jsonb_build_object('expired',true);
     END IF;
     IF EXISTS(SELECT 1 FROM public.commander_home_game_tables WHERE id=q.table_id AND game_id=p_game AND status='running') THEN
       UPDATE public.hg_seat_queue SET ready_at=coalesce(ready_at,clock_timestamp()) WHERE id=q.id;
       RETURN jsonb_build_object('ok',true,'ready',true);
     END IF;
     UPDATE public.hg_seat_queue SET state='claiming' WHERE id=q.id;
     UPDATE public.commander_home_rsvps SET response='yes' WHERE game_id=p_game AND user_id=uid RETURNING response INTO reply;
     IF reply IS DISTINCT FROM 'yes' THEN RAISE EXCEPTION 'OFFER_UNAVAILABLE'; END IF;
     PERFORM public.rpc_hg_claim_seat(q.table_id,q.seat_number,false);
     UPDATE public.hg_seat_queue SET state='claimed' WHERE id=q.id;
   ELSE
     UPDATE public.hg_seat_queue SET state='declined' WHERE id=q.id;
     UPDATE public.commander_home_rsvps SET response='no' WHERE game_id=p_game AND user_id=q.user_id AND response='waitlist';
   END IF;
 ELSIF p_action IN ('draw_seats','seat_player') THEN
   IF NOT host THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
   IF g.format IS DISTINCT FROM 'cash' OR g.rsvps_closed OR g.rsvp_closes_at<=clock_timestamp()
     OR EXISTS(SELECT 1 FROM public.hg_game_seat_rules WHERE game_id=p_game AND allocation<>'fifo')
   THEN RAISE EXCEPTION 'RSVPS_CLOSED'; END IF;
   IF EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=p_game AND state IN ('waiting','offered','claiming'))
   THEN RAISE EXCEPTION 'WAITING_FIRST'; END IF;
   FOR q IN
     SELECT v.user_id,m.id AS member,v.checked_in_at,coalesce(pref.accessible,false) accessible
       FROM public.commander_home_rsvps v JOIN public.commander_home_members m ON m.group_id=g.group_id AND m.user_id=v.user_id
       LEFT JOIN public.hg_seat_preferences pref ON pref.group_id=g.group_id AND pref.user_id=v.user_id
       WHERE v.game_id=p_game AND v.response='yes' AND m.status='approved' AND m.banned_at IS NULL
         AND (p_action='draw_seats' OR m.id=(p_input->>'member')::uuid)
         AND NOT EXISTS(SELECT 1 FROM public.commander_home_seat_reservations r
           WHERE r.seat_event_id=p_game AND r.user_id=v.user_id AND NOT r.is_guest AND r.status IN ('reserved','seated'))
       ORDER BY gen_random_uuid() FOR UPDATE OF v,m
   LOOP
     IF p_action='draw_seats' AND NOT coalesce((p_input->'members') @> to_jsonb(q.member),false)
     THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
     SELECT t.id,n,t.status INTO s FROM public.commander_home_game_tables t
       CROSS JOIN LATERAL generate_series(1,t.max_seats) n
       LEFT JOIN public.hg_game_seat_rules rule ON rule.game_id=t.game_id
       WHERE t.game_id=p_game AND (
         (p_action='draw_seats' AND t.status='open_for_rsvp')
         OR (p_action='seat_player' AND t.id=(p_input->>'table')::uuid AND n=(p_input->>'seat')::int
           AND t.status IN ('open_for_rsvp','running')))
       AND NOT EXISTS(SELECT 1 FROM public.commander_home_seat_reservations r WHERE r.table_id=t.id
         AND r.seat_number=n AND r.status IN ('reserved','seated'))
       AND NOT EXISTS(SELECT 1 FROM public.commander_home_seats physical WHERE physical.table_id=t.id
         AND physical.seat_number=n AND physical.status<>'empty')
       ORDER BY (q.accessible=coalesce((rule.layouts->(t.id::text)->'accessible') @> to_jsonb(n),false)) DESC,
         gen_random_uuid() LIMIT 1 FOR UPDATE OF t;
     IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
     source:=gen_random_uuid();
     IF s.status='running' THEN
       INSERT INTO public.hg_ticket(reservation,admission) VALUES(source,pg_current_xact_id());
     END IF;
     INSERT INTO public.commander_home_seat_reservations(id,table_id,seat_number,user_id,member_id,
       is_guest,claimed_by_user_id,status,seated_at,arrival_at)
       VALUES(source,s.id,s.n,q.user_id,q.member,false,uid,
         CASE WHEN s.status='running' THEN 'seated' ELSE 'reserved' END,
         CASE WHEN s.status='running' THEN now() END,
         CASE WHEN s.status='running' THEN coalesce(q.checked_in_at,now()) ELSE q.checked_in_at END);
     IF s.status='running' THEN
       INSERT INTO public.commander_home_seats(game_id,table_id,seat_number,user_id,player_name,status,seated_at,reservation_id)
         VALUES(p_game,s.id,s.n,q.user_id,left(public.fn_hg_caller_display_name(q.user_id),120),'seated',now(),source);
     END IF;
     UPDATE public.commander_home_rsvps SET seat_number=s.n,
       checked_in_at=CASE WHEN s.status='running' THEN coalesce(checked_in_at,now()) ELSE checked_in_at END,
       checked_in_by=CASE WHEN s.status='running' AND checked_in_at IS NULL THEN uid ELSE checked_in_by END
       WHERE game_id=p_game AND user_id=q.user_id AND response='yes';
     assigned:=assigned+1;
   END LOOP;
   IF assigned=0 OR (p_action='draw_seats' AND assigned IS DISTINCT FROM jsonb_array_length(p_input->'members'))
   THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
 ELSIF p_action='layout' THEN
   IF NOT host THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
   SELECT t.id,t.max_seats INTO s FROM public.commander_home_game_tables t WHERE t.id=(p_input->>'table')::uuid
      AND t.game_id=p_game AND t.status IN ('running','open_for_rsvp') FOR UPDATE;
   IF NOT FOUND OR coalesce(p_input->>'shape','') NOT IN ('oval','round','rectangle')
     OR coalesce((p_input->>'rotation')::int,0) NOT IN (0,90,180,270)
     OR coalesce((p_input->>'dealer')::int,0) NOT BETWEEN 0 AND s.max_seats
     OR jsonb_typeof(p_input->'accessible') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_input->'accessible')>s.max_seats
     OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'accessible') v
          WHERE jsonb_typeof(v)<>'number' OR (v::text)::int NOT BETWEEN 1 AND s.max_seats)
   THEN RAISE EXCEPTION 'INVALID_LAYOUT'; END IF;
   INSERT INTO public.hg_game_seat_rules(game_id,layouts)
     VALUES(p_game,jsonb_build_object(s.id::text,jsonb_build_object('shape',p_input->>'shape',
        'rotation',coalesce((p_input->>'rotation')::int,0),'dealer',nullif((p_input->>'dealer')::int,0),'accessible',p_input->'accessible')))
     ON CONFLICT(game_id) DO UPDATE SET layouts=hg_game_seat_rules.layouts||excluded.layouts;
 ELSIF p_action='placement' THEN
   INSERT INTO public.hg_seat_preferences(group_id,user_id,near_friends,accessible)
     VALUES(g.group_id,uid,coalesce((p_input->>'friends')::boolean,false),coalesce((p_input->>'accessible')::boolean,false))
     ON CONFLICT(group_id,user_id) DO UPDATE SET near_friends=excluded.near_friends,accessible=excluded.accessible;
 ELSIF p_action='preferred' THEN
   INSERT INTO public.hg_seat_preferences(group_id,user_id,preferred)
     VALUES(g.group_id,uid,(p_input->>'seat')::integer)
     ON CONFLICT(group_id,user_id) DO UPDATE SET preferred=excluded.preferred;
 ELSIF p_action='interest' THEN
   IF p_input->>'enabled'='true' THEN
     INSERT INTO public.hg_second_table(game_id,user_id) VALUES(p_game,uid) ON CONFLICT DO NOTHING;
   ELSE DELETE FROM public.hg_second_table WHERE game_id=p_game AND user_id=uid; END IF;
 ELSIF p_action IN ('checkin','late','move','release') THEN
   source:=(p_input->>'reservation')::uuid;
   SELECT * INTO s FROM public.commander_home_seat_reservations WHERE id=source AND seat_event_id=p_game
     AND (status IN ('reserved','seated') OR (p_action='checkin' AND g.status='completed' AND status IN ('reserved','seated','completed')))
     AND (user_id=uid OR host) FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'RESERVATION_INACTIVE'; END IF;
   IF p_action='move' THEN
     IF p_input ? 'from' AND ((p_input#>>'{from,table}')::uuid IS DISTINCT FROM s.table_id
        OR (p_input#>>'{from,seat}')::integer IS DISTINCT FROM s.seat_number) THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
     seat_no:=(p_input->>'seat')::integer;
     dest:=(p_input->>'table')::uuid;
     IF s.status='seated' THEN
       IF g.format IS DISTINCT FROM 'cash' OR NOT EXISTS(
          SELECT 1 FROM public.commander_home_game_tables t
          WHERE t.game_id=p_game AND t.id=dest AND t.status='running' AND seat_no BETWEEN 1 AND t.max_seats FOR UPDATE)
         OR EXISTS(SELECT 1 FROM public.commander_home_seats p
            WHERE p.table_id=dest AND p.seat_number=seat_no AND p.status<>'empty')
       THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
       UPDATE public.commander_home_seats SET table_id=dest, seat_number=seat_no WHERE game_id=p_game
         AND reservation_id=source AND table_id=s.table_id AND seat_number=s.seat_number AND status IN ('seated','away');
       IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_CHANGED'; END IF;
       INSERT INTO public.hg_ticket(reservation,admission) VALUES(source,pg_current_xact_id())
         ON CONFLICT(reservation) DO UPDATE SET admission=excluded.admission;
     ELSIF NOT EXISTS(SELECT 1 FROM public.commander_home_game_tables t WHERE t.game_id=p_game AND t.id=dest
        AND t.status='open_for_rsvp' AND seat_no BETWEEN 1 AND t.max_seats) OR s.status<>'reserved'
     THEN RAISE EXCEPTION 'TABLE_NOT_OPEN'; END IF;
     UPDATE public.commander_home_seat_reservations SET table_id=dest,seat_number=seat_no WHERE id=source;
     IF NOT s.is_guest THEN UPDATE public.commander_home_rsvps SET seat_number=seat_no
       WHERE game_id=p_game AND user_id=s.user_id AND response='yes'; END IF;
   ELSIF p_action='release' THEN
     UPDATE public.commander_home_seat_reservations SET status='released',released_at=now() WHERE id=source;
     DELETE FROM public.commander_home_seats WHERE reservation_id=source;
     IF NOT s.is_guest THEN UPDATE public.commander_home_rsvps SET response='no',seat_number=NULL
       WHERE game_id=p_game AND user_id=s.user_id AND response='yes'; END IF;
   ELSIF p_action='late' THEN
     IF s.user_id IS DISTINCT FROM uid OR s.is_guest OR s.arrival_at IS NOT NULL OR s.status<>'reserved'
       OR s.late_until IS NOT NULL THEN RAISE EXCEPTION 'RESERVATION_INACTIVE'; END IF;
     deadline:=greatest(now(),(g.scheduled_date+g.start_time) AT TIME ZONE coalesce(nullif(g.timezone,''),
        (SELECT nullif(home.timezone,'') FROM public.commander_home_groups home WHERE home.id=g.group_id),
        'America/Chicago'));
     UPDATE public.commander_home_seat_reservations SET late_until=deadline+make_interval(mins=>coalesce(g.arrival_minutes,0)+15)
       WHERE id=source;
   ELSE
     IF s.is_guest OR s.user_id IS NULL THEN RAISE EXCEPTION 'RESERVATION_INACTIVE'; END IF;
     old_guc:=current_setting('app.hg_self_checkin_allowed',true);
     PERFORM set_config('app.hg_self_checkin_allowed','1',true);
     UPDATE public.commander_home_rsvps SET checked_in_at=now(),checked_in_by=uid
       WHERE game_id=p_game AND user_id=s.user_id AND response='yes' AND checked_in_at IS NULL;
     PERFORM set_config('app.hg_self_checkin_allowed',coalesce(old_guc,''),true);
     UPDATE public.commander_home_seat_reservations SET arrival_at=now(),late_until=NULL
       WHERE id=source AND arrival_at IS NULL;
   END IF;
 ELSIF p_action='rules' THEN
   INSERT INTO public.hg_game_seat_rules(game_id,offer_minutes,arrival_minutes,paused)
   VALUES(p_game,(p_input->>'minutes')::int,(p_input->>'arrival')::int,(p_input->>'paused')::boolean)
   ON CONFLICT(game_id) DO UPDATE SET offer_minutes=excluded.offer_minutes,
     arrival_minutes=excluded.arrival_minutes,paused=excluded.paused;
 ELSIF p_action='open' THEN
   seat_no:=(p_input->>'capacity')::int;
   IF (p_input->>'number')::int IS DISTINCT FROM (SELECT coalesce(max(table_number),0)+1
      FROM public.commander_home_game_tables WHERE game_id=p_game) THEN RAISE EXCEPTION 'TABLE_CHANGED'; END IF;
   IF (SELECT coalesce(sum(max_seats),0) FROM public.commander_home_game_tables
       WHERE game_id=p_game AND status IN ('open_for_rsvp','running'))+seat_no>100
   THEN RAISE EXCEPTION 'SEAT_LIMIT'; END IF;
   selected:=public.rpc_hg_create_table(p_game,g.game_type,g.stakes,g.format,g.buyin_min,g.buyin_max,seat_no,NULL);
   UPDATE public.commander_home_games SET max_players=greatest(max_players,
     (SELECT sum(max_seats) FROM public.commander_home_game_tables
       WHERE game_id=p_game AND status IN ('open_for_rsvp','running'))) WHERE id=p_game;
 ELSIF p_action='promote' THEN
   UPDATE public.hg_game_seat_rules SET paused=false WHERE game_id=p_game AND paused;
 ELSE RAISE EXCEPTION 'UNKNOWN_ACTION'; END IF;
 IF g.status IN ('scheduled','confirmed','in_progress') THEN
   PERFORM public.hg_refresh_offers(p_game);
 END IF;
 RETURN jsonb_build_object('ok',true,'assigned',assigned);
END $function$;
REVOKE ALL ON FUNCTION public.hg_lineup_action(uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_lineup_action(uuid,text,jsonb) TO authenticated;

-- Clear game-night backup helper assignments whenever a member leaves, is
-- removed, loses approved status or is banned.
CREATE OR REPLACE FUNCTION public.hg_access_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (NEW.status,NEW.role,NEW.banned_at) IS DISTINCT FROM (OLD.status,OLD.role,OLD.banned_at)) THEN
  PERFORM smarter_private.hg_board_signal(OLD.group_id);
 END IF;
 IF OLD.user_id IS NOT NULL AND (TG_OP='DELETE' OR NEW.status IS DISTINCT FROM 'approved' OR NEW.banned_at IS NOT NULL) THEN
  UPDATE public.hg_plans p
     SET helper = NULL, updated_at = now()
    FROM public.commander_home_games e
   WHERE p.game_id = e.id AND e.group_id = OLD.group_id AND p.helper = OLD.user_id
     AND e.status IN ('draft','scheduled','confirmed','in_progress');
 END IF;
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM public.commander_home_groups WHERE id=OLD.group_id) THEN
   INSERT INTO public.hg_member_changes(group_id,member_id,state) VALUES(OLD.group_id,OLD.id,'left');
  END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.role IS DISTINCT FROM NEW.role THEN
  INSERT INTO public.hg_member_changes(group_id,member_id,state) VALUES(NEW.group_id,NEW.id,NEW.status||' · '||NEW.role);
 END IF;
 RETURN NEW;
END $function$;
REVOKE EXECUTE ON FUNCTION public.hg_access_change() FROM PUBLIC, anon, authenticated;

-- Ownership transfer also moves open scheduled/running games' host_id to the
-- new owner so address boundaries and floor actions keep working, and links
-- notifications to the valid Commander Home Game group route.
CREATE OR REPLACE FUNCTION smarter_private.hg_move_ownership(p_group uuid, p_to uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE old_owner uuid; group_name text;
BEGIN
 SELECT owner_id, name INTO old_owner, group_name FROM public.commander_home_groups WHERE id = p_group FOR UPDATE;
 IF old_owner IS NULL OR old_owner = p_to THEN RETURN; END IF;
 UPDATE public.commander_home_groups SET owner_id = p_to, updated_at = now() WHERE id = p_group;
 UPDATE public.commander_home_members SET role = 'admin' WHERE group_id = p_group AND user_id = old_owner;
 UPDATE public.commander_home_members SET role = 'owner', status = 'approved', banned_at = NULL WHERE group_id = p_group AND user_id = p_to;
 UPDATE public.commander_home_games SET host_id = p_to
  WHERE group_id = p_group AND host_id = old_owner AND status IN ('draft','scheduled','confirmed','in_progress');
 INSERT INTO public.commander_home_audit_log(group_id, actor_id, target_type, target_id, action, metadata)
 VALUES (p_group, p_actor, 'group', p_group, 'ownership_transferred',
         jsonb_build_object('from_user', old_owner, 'to_user', p_to));
 BEGIN
   PERFORM public.fn_emit_home_notification(p_to, 'home_group_ownership_transferred', 'You''re The New Owner',
     'Ownership Of ' || coalesce(group_name, 'A Home Game') || ' Was Passed To You.',
     '/hub/commander/home-games/' || p_group::text,
     jsonb_build_object('group_id', p_group, 'previous_owner', old_owner), NULL);
 EXCEPTION WHEN OTHERS THEN
   RAISE WARNING 'ownership notice failed: %', SQLERRM;
 END;
END
$body$;
REVOKE ALL ON FUNCTION smarter_private.hg_move_ownership(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

-- Owners transfer to an approved co-host; platform staff (service_role) may
-- also recover an inaccessible owner's solo group to any approved non-banned member.
CREATE OR REPLACE FUNCTION public.hg_transfer_group(p_group uuid, p_to_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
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
 IF NOT EXISTS (
   SELECT 1 FROM public.commander_home_members m
    WHERE m.group_id = p_group AND m.user_id = p_to_user
      AND m.status = 'approved' AND m.banned_at IS NULL
      AND (staff OR m.role = 'admin' OR m.can_host IS TRUE)
 ) THEN
   RAISE EXCEPTION 'TARGET_NOT_COHOST' USING ERRCODE='P0001', HINT = 'Make This Member A Co-Host First, Then Hand Over The Game';
 END IF;
 PERFORM smarter_private.hg_move_ownership(p_group, p_to_user, coalesce(caller, own));
 RETURN jsonb_build_object('group', p_group, 'previousOwner', own, 'owner', p_to_user);
END
$body$;
REVOKE ALL ON FUNCTION public.hg_transfer_group(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_transfer_group(uuid,uuid) TO authenticated, service_role;

-- Staff age-flag review: also permits clearing an erroneous prior 'confirmed'
-- flag (false-positive recovery) with an immutable audit record.
CREATE OR REPLACE FUNCTION public.hg_review_age_flag(p_flag uuid, p_outcome text, p_staff uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  row_ public.hg_age_flags;
  prior_outcome text;
BEGIN
 IF p_flag IS NULL OR p_staff IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('cleared','confirmed') THEN
   RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE='22023';
 END IF;
 SELECT outcome INTO prior_outcome FROM public.hg_age_flags WHERE id = p_flag FOR UPDATE;
 UPDATE public.hg_age_flags
    SET reviewed_at = now(), reviewed_by = p_staff, outcome = p_outcome
  WHERE id = p_flag
    AND (reviewed_at IS NULL OR (outcome = 'confirmed' AND p_outcome = 'cleared'))
  RETURNING * INTO row_;
 IF NOT FOUND THEN RAISE EXCEPTION 'FLAG_UNAVAILABLE' USING ERRCODE='P0001', HINT = 'This Flag Was Already Reviewed'; END IF;
 PERFORM smarter_private.hg_resolve_page('home-games-safety', 'HomeGameAgeFlag', row_.alert_event_id, p_staff);
 IF prior_outcome = 'confirmed' AND p_outcome = 'cleared' THEN
   INSERT INTO public.commander_home_audit_log(group_id, actor_id, target_type, target_id, action, metadata)
   VALUES (row_.group_id, p_staff, 'user', row_.user_id, 'age_flag.false_positive_cleared',
           jsonb_build_object('flag_id', row_.id));
 END IF;
 RETURN to_jsonb(row_);
END
$body$;
REVOKE ALL ON FUNCTION public.hg_review_age_flag(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_review_age_flag(uuid,text,uuid) TO service_role;

-- Settings history trigger: preserves NULL actor on anonymous service writes
-- while honoring a verified transaction-local actor set by hg_apply_group_patch.
CREATE OR REPLACE FUNCTION smarter_private.hg_settings_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
DECLARE
  changed text[] := ARRAY[]::text[];
  before_values jsonb := '{}'::jsonb;
  after_values jsonb := '{}'::jsonb;
  key text;
  previous jsonb := to_jsonb(OLD);
  current_row jsonb := to_jsonb(NEW);
  explicit_actor uuid := nullif(current_setting('app.hg_actor_id', true), '')::uuid;
BEGIN
  FOREACH key IN ARRAY ARRAY[
    'max_players','is_private','requires_approval','auto_generate_games',
    'timezone','default_game_type','default_stakes','typical_buyin_min','typical_buyin_max',
    'name','description','contact_phone','website_url','city','state',
    'typical_day','typical_time','frequency','auto_generate_weeks_ahead',
    'tagline','tags','settings','is_21_plus','is_charity','smoking_policy',
    'charity_beneficiary','cover_photo_url','profile_photo_url'
  ] LOOP
    IF previous->key IS DISTINCT FROM current_row->key THEN
      changed := array_append(changed,key);
      IF key IN ('max_players','is_private','requires_approval','auto_generate_games') THEN
        before_values := before_values || jsonb_build_object(key,previous->key);
        after_values := after_values || jsonb_build_object(key,current_row->key);
      END IF;
    END IF;
  END LOOP;
  IF cardinality(changed)>0 THEN
    INSERT INTO public.commander_home_audit_log(group_id,actor_id,target_type,target_id,action,metadata)
    VALUES(NEW.id,
           CASE WHEN auth.role()='authenticated' THEN auth.uid() ELSE explicit_actor END,
           'group',NEW.id,'group.settings_changed',
           jsonb_build_object('fields',changed,'before',before_values,'after',after_values));
  END IF;
  RETURN NULL;
END
$body$;
REVOKE ALL ON FUNCTION smarter_private.hg_settings_history() FROM PUBLIC, anon, authenticated, service_role;

-- Atomic service-role group settings update with optimistic concurrency and
-- verified actor attribution in the same transaction as hg_settings_history.
CREATE FUNCTION public.hg_apply_group_patch(
  p_group uuid,
  p_owner uuid,
  p_expected_updated_at timestamptz,
  p_actor uuid,
  p_updates jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  cur public.commander_home_groups;
  nxt public.commander_home_groups;
  prior_actor text;
  out_row public.commander_home_groups;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_group IS NULL OR p_owner IS NULL OR p_updates IS NULL OR jsonb_typeof(p_updates) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO cur FROM public.commander_home_groups WHERE id = p_group AND owner_id = p_owner FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF cur.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN NULL; END IF;

  nxt := jsonb_populate_record(
    null::public.commander_home_groups,
    to_jsonb(cur) || (p_updates - 'id' - 'owner_id' - 'created_at' - 'is_active')
  );
  prior_actor := current_setting('app.hg_actor_id', true);
  PERFORM set_config('app.hg_actor_id', coalesce(p_actor::text, ''), true);

  UPDATE public.commander_home_groups
     SET name = nxt.name,
         description = nxt.description,
         tagline = nxt.tagline,
         is_private = nxt.is_private,
         requires_approval = nxt.requires_approval,
         city = nxt.city,
         state = nxt.state,
         zip_code = nxt.zip_code,
         latitude = nxt.latitude,
         longitude = nxt.longitude,
         timezone = nxt.timezone,
         default_game_type = nxt.default_game_type,
         default_stakes = nxt.default_stakes,
         typical_buyin_min = nxt.typical_buyin_min,
         typical_buyin_max = nxt.typical_buyin_max,
         max_players = nxt.max_players,
         typical_day = nxt.typical_day,
         typical_time = nxt.typical_time,
         frequency = nxt.frequency,
         cover_photo_url = nxt.cover_photo_url,
         profile_photo_url = nxt.profile_photo_url,
         tags = nxt.tags,
         auto_generate_games = nxt.auto_generate_games,
         auto_generate_weeks_ahead = nxt.auto_generate_weeks_ahead,
         auto_ban_after_flakes = nxt.auto_ban_after_flakes,
         is_21_plus = nxt.is_21_plus,
         is_charity = nxt.is_charity,
         charity_beneficiary = nxt.charity_beneficiary,
         smoking_policy = nxt.smoking_policy,
         messenger_conversation_id = nxt.messenger_conversation_id,
         settings = nxt.settings,
         contact_phone = nxt.contact_phone,
         website_url = nxt.website_url,
         updated_at = nxt.updated_at
   WHERE id = p_group AND owner_id = p_owner
   RETURNING * INTO out_row;

  PERFORM set_config('app.hg_actor_id', coalesce(prior_actor, ''), true);
  RETURN to_jsonb(out_row);
END
$body$;
REVOKE ALL ON FUNCTION public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_apply_group_patch(uuid,uuid,timestamptz,uuid,jsonb) TO service_role;

-- Owner or platform staff soft-archive / reactivate a Home Game group.
-- Setting is_active = false invokes trigger a_hg_close_group (cancelling open
-- games, notifying players, purging arrival plans and revoking invite links)
-- while retaining historical records for reactivation.
CREATE FUNCTION public.hg_set_group_active(p_group uuid, p_active boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $body$
DECLARE
  caller uuid := auth.uid();
  staff boolean := coalesce(auth.role(), '') = 'service_role';
  cur public.commander_home_groups;
BEGIN
  IF NOT staff AND caller IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE = 'P0001', HINT = 'Sign In To Manage This Home Game';
  END IF;
  IF p_group IS NULL OR p_active IS NULL THEN
    RAISE EXCEPTION 'INVALID_REQUEST' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO cur FROM public.commander_home_groups WHERE id = p_group FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND' USING ERRCODE = 'P0001', HINT = 'Home Game Group Not Found';
  END IF;
  IF NOT staff AND cur.owner_id IS DISTINCT FROM caller THEN
    RAISE EXCEPTION 'OWNER_REQUIRED' USING ERRCODE = 'P0001', HINT = 'Only The Owner Can Archive Or Reactivate This Home Game';
  END IF;
  IF cur.is_active IS NOT DISTINCT FROM p_active THEN
    RETURN jsonb_build_object('id', cur.id, 'is_active', cur.is_active, 'changed', false);
  END IF;
  UPDATE public.commander_home_groups
     SET is_active = p_active,
         last_activity_at = CASE WHEN p_active THEN now() ELSE last_activity_at END,
         updated_at = now()
   WHERE id = p_group;
  INSERT INTO public.commander_home_audit_log(group_id, actor_id, target_type, target_id, action, metadata)
  VALUES (p_group, caller, 'group', p_group,
          CASE WHEN p_active THEN 'group.reactivated' ELSE 'group.archived' END,
          jsonb_build_object('is_active', p_active));
  RETURN jsonb_build_object('id', cur.id, 'is_active', p_active, 'changed', true);
END
$body$;
REVOKE ALL ON FUNCTION public.hg_set_group_active(uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_set_group_active(uuid,boolean) TO authenticated, service_role;

-- @probe-for: smarter_private.hg_floor_host
-- @probe-for: public.hg_lineup_action
-- @probe-for: smarter_private.hg_command
-- @probe-for: smarter_private.hg_move_ownership
-- @probe-for: public.hg_transfer_group
-- @probe-for: public.hg_review_age_flag
-- @probe-for: public.hg_apply_group_patch
-- @probe-for: public.hg_set_group_active
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  PERFORM smarter_private.hg_floor_host(gen_random_uuid(), who);
  PERFORM smarter_private.hg_move_ownership(gen_random_uuid(), who, NULL);
  BEGIN PERFORM public.hg_lineup_action(gen_random_uuid(), 'rules', '{}'::jsonb); EXCEPTION WHEN raise_exception OR insufficient_privilege THEN NULL; END;
  BEGIN PERFORM smarter_private.hg_command(gen_random_uuid(), 'policy', '{}'::jsonb); EXCEPTION WHEN raise_exception OR no_data_found THEN NULL; END;
  BEGIN PERFORM public.hg_transfer_group(gen_random_uuid(), gen_random_uuid()); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_review_age_flag(gen_random_uuid(), 'cleared', coalesce(who, gen_random_uuid())); EXCEPTION WHEN raise_exception THEN NULL; END;
  BEGIN PERFORM public.hg_apply_group_patch(gen_random_uuid(), gen_random_uuid(), NULL, who, '{}'::jsonb); EXCEPTION WHEN raise_exception OR insufficient_privilege THEN NULL; END;
  BEGIN PERFORM public.hg_set_group_active(gen_random_uuid(), false); EXCEPTION WHEN raise_exception THEN NULL; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;