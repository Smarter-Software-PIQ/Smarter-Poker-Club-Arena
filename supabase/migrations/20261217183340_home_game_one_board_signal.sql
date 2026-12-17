-- Tier 3. AUTHOR: Home Games (reliability lane). AFFECTS: the realtime invalidation
-- signal on topic hg-board-<group>. No table, row, grant or payload change.
--
-- WHY. Every lineup action must reach other screens with exactly one
-- invalidation broadcast. Seven functions each called realtime.send for the
-- board topic from ROW-level triggers, so one action sent one signal per row it
-- touched: a seat claim sent 2 (reservation + RSVP), a release 3, accepting a
-- seat offer 5, completing a game 4, and starting a table 1 + 1 per seated
-- player. Every send is a Realtime message fanned out to every subscribed
-- screen and counted against the project's message quota; screens collapse
-- them with a 200 ms debounce, but the server cost grew with table size.
-- Measured on PostgreSQL 17 against the exact production preimages (md5s
-- below) in __tests__/home-game-reliability-postgres.test.mjs.
--
-- FIX. One sender, smarter_private.hg_board_signal(group), remembers the
-- groups it already signalled in a transaction-local setting and sends at most
-- once per group per transaction. A rolled-back savepoint reverts the setting
-- together with its send, so a signal is never lost. The payload stays '{}':
-- the broadcast carries no names, seats, addresses or contact fields, and every
-- screen re-reads hg_board, which rechecks access.
--
-- Each replaced definition below is its production text with only the
-- hg-board realtime.send line changed to the helper call.
--
-- Rollback: restore the seven preimages from 20261216182800, 20261216211200,
-- 20261217000600, 20261217031110, 20261217031301 and 20261217031302 in one
-- transaction, then DROP FUNCTION smarter_private.hg_board_signal(uuid).
-- @live-proof: to_regprocedure('smarter_private.hg_board_signal(uuid)') IS NOT NULL
-- @live-proof: md5(pg_get_functiondef('public.hg_seats_changed()'::regprocedure)) = '00c666e735610d5675d58ebbe2ecbc20'
-- @live-proof: md5(pg_get_functiondef('public.hg_queue_transition()'::regprocedure)) = '540dc7140724c47cb6df11650fa6f4ac'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_command(uuid,text,jsonb)'::regprocedure)) = '8db0f4759f71522365df1c0c17c554dc'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_album_access_changed()'::regprocedure)) = 'a879b0b6d1b85750e798cc99f6d0b7c5'
-- @live-proof: md5(pg_get_functiondef('smarter_private.hg_album_group_changed()'::regprocedure)) = '0b45028dc09a2ed91a16aacd512543e4'
-- @live-proof: md5(pg_get_functiondef('public.hg_access_change()'::regprocedure)) = '3dabf260dfddd86a020bcf0f9e6cb141'
-- @live-proof: md5(pg_get_functiondef('public.hg_invalidate_plan()'::regprocedure)) = '8d76a9004ec1d70c0cc98633e9dfeebc'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
   ('public.hg_seats_changed()','1ed7e315571687ccf25f880b34560a53'),
   ('public.hg_queue_transition()','d9d453a0da09cb98ee4c7282ee66ba21'),
   ('smarter_private.hg_command(uuid,text,jsonb)','55471de4b4a5b01358d0c94f172a607d'),
   ('smarter_private.hg_album_access_changed()','a06f713fe6cc5e6a5d3022d23c4a5fc8'),
   ('smarter_private.hg_album_group_changed()','bc54c01194b115fcd7206cbd97c32594'),
   ('public.hg_access_change()','7ed47ce27152722f3cacf5644cc565a4'),
   ('public.hg_invalidate_plan()','06b38c1c6ad229dc718dcf0406b040da')) v(sig,hash)
 LOOP
   IF to_regprocedure(f.sig) IS NULL OR md5(pg_get_functiondef(to_regprocedure(f.sig)))<>f.hash
   THEN RAISE EXCEPTION 'preimage drift: %', f.sig; END IF;
 END LOOP;
 IF to_regprocedure('smarter_private.hg_board_signal(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'hg_board_signal already exists'; END IF;
END $pre$;

-- The only sender for topic hg-board-<group>.
CREATE FUNCTION smarter_private.hg_board_signal(p_group uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE sent text:=coalesce(current_setting('hg_board.signalled',true),'');
BEGIN
 IF p_group IS NULL OR position(p_group::text IN sent)>0 THEN RETURN; END IF;
 PERFORM set_config('hg_board.signalled',sent||p_group::text||',',true);
 PERFORM realtime.send('{}'::jsonb,'changed','hg-board-'||p_group::text,false);
END $$;
REVOKE ALL ON FUNCTION smarter_private.hg_board_signal(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.hg_seats_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE gid uuid; eid uuid; n jsonb; o jsonb;
BEGIN
  -- One function serves several tables, so a column is read from the row as
  -- jsonb: NEW.<column> names a field that exists only on some of them, which
  -- plpgsql_check (Club Arena CI) rightly refuses against the first table.
  n:=CASE WHEN TG_OP<>'DELETE' THEN to_jsonb(NEW) END;
  o:=CASE WHEN TG_OP<>'INSERT' THEN to_jsonb(OLD) END;
  IF TG_TABLE_NAME='commander_home_games' THEN
    gid:=coalesce(n->>'group_id',o->>'group_id')::uuid;
  ELSIF TG_TABLE_NAME='commander_home_seat_reservations' THEN
    eid:=coalesce(n->>'seat_event_id',o->>'seat_event_id')::uuid;
  ELSE eid:=coalesce(n->>'game_id',o->>'game_id')::uuid; END IF;
  IF gid IS NULL THEN SELECT group_id INTO gid FROM public.commander_home_games WHERE id=eid; END IF;
  IF gid IS NOT NULL THEN
    PERFORM smarter_private.hg_board_signal(gid);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.hg_queue_transition()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE eid uuid; person uuid; n jsonb; o jsonb;
BEGIN
 -- Several tables share this function; columns are read as jsonb (see hg_seats_changed).
 n:=CASE WHEN TG_OP<>'DELETE' THEN to_jsonb(NEW) END;
 o:=CASE WHEN TG_OP<>'INSERT' THEN to_jsonb(OLD) END;
 IF TG_TABLE_NAME='commander_home_rsvps' THEN
   eid:=coalesce(n->>'game_id',o->>'game_id')::uuid;
   person:=coalesce(n->>'user_id',o->>'user_id')::uuid;
   IF NOT EXISTS(SELECT 1 FROM public.commander_home_game_tables t WHERE t.game_id=eid AND t.status IN ('open_for_rsvp','running')) THEN RETURN NULL; END IF;
   IF TG_OP='DELETE' OR n->>'response' IN ('no','maybe') THEN
     UPDATE public.hg_seat_queue SET state='cancelled' WHERE game_id=eid AND user_id=person AND state IN ('waiting','offered');
   ELSIF n->>'response'='waitlist' THEN
     INSERT INTO public.hg_seat_queue(game_id,user_id) VALUES(eid,person)
     ON CONFLICT(game_id,user_id) DO UPDATE SET state='waiting',joined_at=clock_timestamp(),offer_id=NULL,
        offered_until=NULL,table_id=NULL,seat_number=NULL WHERE hg_seat_queue.state NOT IN ('waiting','offered');
   END IF;
   PERFORM smarter_private.hg_board_signal((SELECT group_id FROM public.commander_home_games WHERE id=eid));
 ELSIF TG_TABLE_NAME='commander_home_seat_reservations' THEN
   eid:=coalesce(n->>'seat_event_id',o->>'seat_event_id')::uuid;
   IF TG_OP='UPDATE' AND n->>'status'=o->>'status' AND n->>'seat_number'=o->>'seat_number' AND n->>'table_id'=o->>'table_id' THEN RETURN NULL; END IF;
 ELSIF TG_TABLE_NAME='commander_home_games' THEN
   eid:=(n->>'id')::uuid;
 ELSE
   eid:=coalesce(n->>'game_id',o->>'game_id')::uuid;
 END IF;
 IF EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=eid AND state IN ('waiting','offered')) THEN
   PERFORM public.hg_refresh_offers(eid);
 END IF;
 RETURN NULL;
END $function$;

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
 host:=coalesce(actor IN (e.host_id,e.owner_id),false);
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


CREATE OR REPLACE FUNCTION smarter_private.hg_album_access_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
 IF OLD.status='approved' AND (TG_OP='DELETE' OR NEW.status IS DISTINCT FROM 'approved'
    OR NEW.banned_at IS NOT NULL OR OLD.user_id IS DISTINCT FROM NEW.user_id) THEN
   DELETE FROM public.hg_anniversary WHERE member_id=OLD.id;
   PERFORM realtime.send('{}'::jsonb,'changed','hg-album-'||OLD.group_id::text,false);
   PERFORM smarter_private.hg_board_signal(OLD.group_id);
 END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.hg_album_group_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
 PERFORM realtime.send('{}'::jsonb,'changed','hg-album-'||OLD.id::text,false);
 PERFORM smarter_private.hg_board_signal(OLD.id);
 RETURN NULL;
END $function$;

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

CREATE OR REPLACE FUNCTION public.hg_invalidate_plan()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE g uuid;
BEGIN
 SELECT group_id INTO g FROM public.commander_home_games WHERE id=coalesce(NEW.game_id,OLD.game_id);
 IF g IS NOT NULL THEN PERFORM smarter_private.hg_board_signal(g); END IF;
 RETURN NULL;
END $function$;

DO $post$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_proc p WHERE p.prokind='f' AND p.oid<>'smarter_private.hg_board_signal(uuid)'::regprocedure
    AND pg_get_functiondef(p.oid) ~ 'realtime\.send\([^;]*hg-board-')
 THEN RAISE EXCEPTION 'a hg-board sender bypasses hg_board_signal'; END IF;
 IF has_function_privilege('authenticated','smarter_private.hg_board_signal(uuid)','EXECUTE') THEN RAISE EXCEPTION 'board signal boundary'; END IF;
END $post$;
-- Trigger functions are never called by a browser role. Production already holds
-- them closed; the statements are here so a replace can never reopen one.
REVOKE EXECUTE ON FUNCTION public.hg_seats_changed() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hg_queue_transition() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hg_access_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.hg_invalidate_plan() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_command(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_album_access_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_album_group_changed() FROM PUBLIC, anon, authenticated;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: smarter_private.hg_board_signal
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM smarter_private.hg_board_signal(gen_random_uuid());
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
