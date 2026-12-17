-- Tier 3. AUTHOR: Home Games (reliability lane). AFFECTS: hg_lineup_action 'move' only.
-- No table, row, grant or index change.
--
-- WHY. A host often runs the night from two devices (a phone at the table and
-- a laptop or TV, or a co-host). Every other host write already refuses a
-- stale screen: open checks the expected table number (TABLE_CHANGED),
-- seat_player and draw_seats check the member is still unseated
-- (SEAT_CHANGED), rpc_hg_start_table checks the table is still open,
-- cmd_approve checks the queue join time, reschedule checks the prior start.
-- 'move' did not: a second device still showing a player at their old seat
-- could move them again and silently overwrite the seat the first device had
-- just chosen. Proven on PostgreSQL 17 in
-- __tests__/home-game-reliability-postgres.test.mjs.
--
-- FIX. 'move' accepts the seat the screen showed as from:{table,seat} and
-- refuses with SEAT_CHANGED when the reservation is no longer there. The
-- lineup host controls always send it. A request without 'from' (an older
-- cached client) keeps its previous behaviour so no host is locked out mid
-- game. The body is the production definition (md5 below) with only the
-- marked block added.
--
-- Rollback: reinstall the preimage (md5 e73a5ad95a9411a71659fe3688fb9549), which is this
-- definition without the from check.
-- @live-proof: position('{from,seat}' IN pg_get_functiondef('public.hg_lineup_action(uuid,text,jsonb)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('anon', 'public.hg_lineup_action(uuid,text,jsonb)', 'EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.hg_lineup_action(uuid,text,jsonb)'::regprocedure)) = '357632d2b83057c71d564a5d005734ee'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.hg_lineup_action(uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM 'e73a5ad95a9411a71659fe3688fb9549'
 THEN RAISE EXCEPTION 'preimage drift: hg_lineup_action(uuid,text,jsonb)'; END IF;
END $pre$;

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
 WHERE e.id=p_game AND h.is_active AND e.status IN ('scheduled','confirmed','in_progress')
 AND (h.owner_id=uid OR EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=e.group_id
   AND m.user_id=uid AND m.status='approved'))
 AND NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.group_id=e.group_id
   AND m.user_id=uid AND m.status IN ('banned','declined'))
 FOR UPDATE OF e;
 IF NOT FOUND THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;
 host:=coalesce(uid=g.owner_id OR uid=g.host_id,false);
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
   -- Only unassigned affirmative RSVPs. Preserve every active reservation
   -- and guest seat, and never pass a pending waitlist or an exclusive hold.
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
     AND status IN ('reserved','seated') AND (user_id=uid OR host) FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'RESERVATION_INACTIVE'; END IF;
   IF p_action='move' THEN
     -- A host screen names the seat it saw. If another device (the same host
     -- on a second phone, or a co-host) already moved this player, the stale
     -- request is refused instead of silently overwriting the newer seat.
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
 PERFORM public.hg_refresh_offers(p_game);
 RETURN jsonb_build_object('ok',true,'assigned',assigned);
END $function$;

DO $post$
BEGIN
 IF has_function_privilege('anon','public.hg_lineup_action(uuid,text,jsonb)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.hg_lineup_action(uuid,text,jsonb)','EXECUTE')
 THEN RAISE EXCEPTION 'lineup action boundary'; END IF;
END $post$;
-- The grants production already holds, named here so the function cannot be
-- left open to a signed-out caller by a replace (Club Arena definer law).
REVOKE ALL ON FUNCTION public.hg_lineup_action(uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hg_lineup_action(uuid,text,jsonb) TO authenticated;

-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_lineup_action
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_lineup_action(gen_random_uuid(), 'rules', '{}'::jsonb);
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
