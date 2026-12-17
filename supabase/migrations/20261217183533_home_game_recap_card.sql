-- ═══════════════════════════════════════════════════════════════════════
-- 20261217183533_home_game_recap_card.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        2 (replaces one RPC; no table, no data change)
-- AUTHOR:      Home Games UI lane
-- AFFECTS:     public.hg_game_desk(uuid,uuid,text,jsonb)
-- IRREVERSIBLE: no
--
-- WHY:
--   Hosts and members want to share a finished night. The community page had
--   no recap card, and building one in the browser from the full desk read
--   would risk printing names of players who never agreed to be listed.
--
-- HOW:
--   hg_game_desk returns 'card' for a completed game whose recap is published:
--   group name, title, date, checked-in players, tables started, hours played
--   (first table start to last table end, to the half hour) and a champion,
--   the single highest host award of that night, named only when that player
--   opted into standings (hg_badges.listed). A tie names no one. Everything
--   else is the production definition verbatim (preimage checked below).
-- ═══════════════════════════════════════════════════════════════════════
--
-- ROLLBACK: re-apply the hg_game_desk definition from 20261217021201_home_game_desk_api.sql
-- (production preimage md5 2d71ec72df0fdc326c8a8bb0bba5f149).
-- @live-proof: position('''card''' IN pg_get_functiondef('public.hg_game_desk(uuid,uuid,text,jsonb)'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.hg_game_desk(uuid,uuid,text,jsonb)'::regprocedure)) = 'a9499fe4ee9a6257c535ce55870aed94'
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.hg_game_desk(uuid,uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '2d71ec72df0fdc326c8a8bb0bba5f149'
 THEN RAISE EXCEPTION 'hg_game_desk preimage drift'; END IF;
END $pre$;
CREATE OR REPLACE FUNCTION public.hg_game_desk(p_group uuid, p_game uuid DEFAULT NULL::uuid, p_action text DEFAULT 'read'::text, p_data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 viewer uuid:=auth.uid(); mid uuid; own uuid; staff boolean; zone text; ev public.commander_home_games;
 cfg public.hg_decisions; start_at timestamptz; active boolean:=false; target uuid:=nullif(p_data->>'id','')::uuid;
 label_ text:=btrim(p_data->>'item'); kind text:=p_data->>'category'; attended int; needed integer; playing int;
 stats jsonb; rec jsonb; totals jsonb; message text; posted jsonb; people jsonb; bday text:=coalesce(p_data->>'birthday','');
 nights jsonb; items jsonb; chapter public.hg_chapters; pending jsonb; metrics jsonb; recent jsonb;
BEGIN
 IF viewer IS NULL OR p_action IS NULL OR p_data IS NULL OR octet_length(p_data::text)>4000 THEN RAISE EXCEPTION 'INVALID_REQUEST'; END IF;
 IF p_action='referral_code' THEN
   SELECT m.id INTO mid FROM public.commander_home_members m JOIN public.commander_home_groups g ON g.id=m.group_id AND g.is_active
    WHERE m.group_id=p_group AND m.user_id=viewer AND m.status='pending' AND m.banned_at IS NULL;
   IF mid IS NULL THEN RAISE EXCEPTION 'REQUEST_UNAVAILABLE'; END IF;
   RETURN jsonb_build_object('ok',true,'code',mid);
 END IF;
 IF p_action<>'read' THEN PERFORM pg_advisory_xact_lock(hashtextextended('game-desk:'||p_group,0)); END IF;
 SELECT g.owner_id,coalesce(nullif(g.timezone,''),'America/Chicago'),m.id,(m.role='admin' OR g.owner_id=viewer)
 INTO own,zone,mid,staff FROM public.commander_home_groups g JOIN public.commander_home_members m ON m.group_id=g.id
 WHERE g.id=p_group AND g.is_active AND m.user_id=viewer AND m.status='approved' AND m.banned_at IS NULL;
 IF NOT FOUND OR mid IS NULL THEN RAISE EXCEPTION 'MEMBERS_ONLY'; END IF;
 staff:=coalesce(staff,false);
 IF p_game IS NOT NULL THEN
   IF p_action<>'read' THEN PERFORM 1 FROM public.commander_home_games WHERE id=p_game AND group_id=p_group FOR UPDATE; END IF;
   SELECT * INTO ev FROM public.commander_home_games WHERE id=p_game AND group_id=p_group AND status IN ('scheduled','confirmed','in_progress','completed');
   IF NOT FOUND THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;
   active:=ev.status<>'completed';
   start_at:=(ev.scheduled_date+coalesce(ev.start_time,time '19:00')) AT TIME ZONE coalesce(nullif(ev.timezone,''),zone);
   SELECT * INTO cfg FROM public.hg_decisions WHERE game_id=p_game;
   needed:=greatest(2,coalesce(ev.min_players,2));
   SELECT coalesce(sum(1+greatest(0,bringing_guests)),0) INTO playing FROM public.commander_home_rsvps
     WHERE game_id=p_game AND response='yes' AND is_confirmed;
 END IF;
 IF p_action='help' THEN
   IF (SELECT count(*) FROM public.hg_help WHERE member_id=mid AND created_at>now()-interval '1 day')>=8 THEN RAISE EXCEPTION 'LIMIT_REACHED'; END IF;
   INSERT INTO public.hg_help(member_id,topic) VALUES(mid,kind) ON CONFLICT DO NOTHING;
 ELSIF p_action='profile' THEN
   IF bday<>'' AND (bday !~ '^[0-9]{2}-[0-9]{2}$' OR to_char(('2000-'||bday)::date,'MM-DD')<>bday) THEN RAISE EXCEPTION 'INVALID_BIRTHDAY'; END IF;
   INSERT INTO public.hg_badges(member_id,listed,introduction,birthday) VALUES(mid,coalesce((p_data->>'listed')::boolean,false),coalesce(btrim(p_data->>'intro'),''),bday)
   ON CONFLICT(member_id) DO UPDATE SET listed=excluded.listed,introduction=excluded.introduction,birthday=excluded.birthday;
 ELSIF p_action='refer' THEN
   IF target IS NULL OR NOT EXISTS(SELECT 1 FROM public.commander_home_members WHERE id=target AND group_id=p_group AND status='pending' AND user_id IS NOT NULL AND user_id<>viewer)
   THEN RAISE EXCEPTION 'CANDIDATE_UNAVAILABLE'; END IF;
   INSERT INTO public.hg_badges(member_id,referred_by) VALUES(target,mid)
   ON CONFLICT(member_id) DO UPDATE SET referred_by=mid WHERE public.hg_badges.referred_by IS NULL;
   IF NOT FOUND THEN RAISE EXCEPTION 'ALREADY_REFERRED'; END IF;
 ELSIF p_action='add' AND active THEN
   IF kind IN ('Supplies','Dealer') AND NOT staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
   IF (SELECT count(*) FROM public.hg_tools WHERE game_id=p_game)>=80 OR
      (NOT staff AND (SELECT count(*) FROM public.hg_tools WHERE game_id=p_game AND member_id=mid)>=10)
     THEN RAISE EXCEPTION 'LIMIT_REACHED'; END IF;
   INSERT INTO public.hg_tools(game_id,category,item,member_id) VALUES(p_game,kind,label_,CASE WHEN NOT staff OR coalesce((p_data->>'mine')::boolean,false) THEN mid END);
 ELSIF p_action='claim' AND active THEN
   UPDATE public.hg_tools SET member_id=mid WHERE id=target AND game_id=p_game AND NOT done AND
     (member_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.commander_home_members m WHERE m.id=member_id AND m.status='approved' AND m.banned_at IS NULL));
   IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
 ELSIF p_action IN ('release','done') AND active THEN
   UPDATE public.hg_tools SET member_id=CASE WHEN p_action='release' THEN NULL ELSE member_id END,
     done=CASE WHEN p_action='release' THEN false ELSE (p_data->>'done')::boolean END
     WHERE id=target AND game_id=p_game AND (staff OR member_id=mid);
   IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
 ELSIF p_action<>'read' AND NOT staff THEN RAISE EXCEPTION 'HOST_ONLY';
 ELSIF p_action='remove' AND active THEN
   DELETE FROM public.hg_tools WHERE game_id=p_game AND id=target;
   IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE'; END IF;
 ELSIF p_action='award' AND ev.status='completed' THEN
   IF NOT EXISTS(SELECT 1 FROM public.commander_home_members m JOIN public.commander_home_rsvps r ON r.user_id=m.user_id
      WHERE m.id=target AND m.group_id=p_group AND m.status='approved' AND m.banned_at IS NULL AND r.game_id=p_game AND r.checked_in_at IS NOT NULL)
      THEN RAISE EXCEPTION 'NO_ATTENDANCE'; END IF;
   INSERT INTO public.hg_results VALUES(p_game,target,(p_data->>'bonus')::int) ON CONFLICT(game_id,member_id) DO UPDATE SET bonus=excluded.bonus;
 ELSIF p_action='season' THEN
   INSERT INTO public.hg_chapters VALUES(p_group,label_,(p_data->>'first')::date,(p_data->>'last')::date,(p_data->>'points')::integer,(p_data->>'qualify')::integer)
   ON CONFLICT(group_id) DO UPDATE SET name=excluded.name,first_day=excluded.first_day,last_day=excluded.last_day,points=excluded.points,qualify=excluded.qualify;
 ELSIF p_action='deadline' AND active THEN
   INSERT INTO public.hg_decisions(game_id,lead_minutes) VALUES(p_game,(p_data->>'minutes')::integer)
   ON CONFLICT(game_id) DO UPDATE SET lead_minutes=excluded.lead_minutes,changed_at=now();
 ELSIF p_action='commit' AND ev.status IN ('scheduled','confirmed') THEN
   IF playing<needed THEN RAISE EXCEPTION 'BELOW_MINIMUM'; END IF;
   INSERT INTO public.hg_decisions(game_id,confirmed_at) VALUES(p_game,now())
   ON CONFLICT(game_id) DO UPDATE SET confirmed_at=coalesce(public.hg_decisions.confirmed_at,now()),changed_at=now();
 ELSIF p_action NOT IN ('read','publish') THEN RAISE EXCEPTION 'INVALID_ACTION';
 END IF;
 IF p_action NOT IN ('read','publish') THEN RETURN jsonb_build_object('ok',true); END IF;
 IF p_game IS NOT NULL THEN
   SELECT count(DISTINCT r.user_id) INTO attended FROM public.commander_home_rsvps r WHERE r.game_id=p_game AND checked_in_at IS NOT NULL;
   IF ev.status='completed' THEN
     SELECT jsonb_build_object('attended',attended,'tables',count(*) FILTER(WHERE started_at IS NOT NULL),
       'minutes',CASE WHEN min(started_at) IS NOT NULL AND bool_and(ended_at IS NOT NULL) FILTER (WHERE started_at IS NOT NULL)
         THEN greatest(0,floor(extract(epoch FROM max(ended_at)-min(started_at))/60)) END,
       'promotions',(SELECT count(*) FROM public.hg_seat_queue WHERE game_id=p_game AND state='claimed'),
       'firstTimers',(SELECT count(DISTINCT r.user_id) FROM public.commander_home_rsvps r WHERE r.game_id=p_game AND r.checked_in_at IS NOT NULL
         AND NOT EXISTS(SELECT 1 FROM public.commander_home_rsvps r2 JOIN public.commander_home_games e2 ON e2.id=r2.game_id
         WHERE e2.group_id=p_group AND r2.user_id=r.user_id AND r2.checked_in_at IS NOT NULL AND r2.checked_in_at<r.checked_in_at)))
     INTO rec FROM public.commander_home_game_tables WHERE game_id=p_game;
     message:=ev.scheduled_date||' · '||coalesce(ev.title,'Game Night')||' · '||attended||' Checked In · '||(rec->>'tables')||' Tables Started · '||
       (rec->>'firstTimers')||' First Visits · '||(rec->>'promotions')||' Waitlist Acceptances'||coalesce(' · '||(rec->>'minutes')||' Minutes','');
   END IF;
 END IF;
 IF p_action='publish' THEN
   IF NOT staff OR message IS NULL OR cfg.recap_at IS NOT NULL THEN RAISE EXCEPTION 'RECAP_UNAVAILABLE'; END IF;
   posted:=public.hg_night(p_group,'post',jsonb_build_object('body',message));
   IF (posted->>'success') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'POST_UNCONFIRMED'; END IF;
   INSERT INTO public.hg_decisions(game_id,recap_at) VALUES(p_game,now()) ON CONFLICT(game_id) DO UPDATE SET recap_at=now();
   RETURN jsonb_build_object('ok',true);
 END IF;
 SELECT coalesce(jsonb_agg(x),'[]') INTO nights FROM (SELECT e.id,e.title,e.scheduled_date,e.status,e.start_time,e.game_type,e.stakes
   FROM public.commander_home_games e WHERE e.group_id=p_group AND (e.status IN ('completed','in_progress') OR
    (e.status IN ('scheduled','confirmed') AND e.scheduled_date>=(now() AT TIME ZONE zone)::date-1))
   ORDER BY CASE e.status WHEN 'in_progress' THEN 0 WHEN 'completed' THEN 2 ELSE 1 END,
    CASE WHEN e.status='completed' THEN e.scheduled_date END DESC,e.scheduled_date,e.start_time LIMIT 100) x;
 SELECT coalesce(jsonb_agg(x),'[]') INTO items FROM (SELECT i.id,i.category,i.item,i.done,(i.member_id=mid) mine,
   m.id IS NOT NULL claimed,CASE WHEN m.id IS NOT NULL THEN public.fn_hg_caller_display_name(m.user_id) END person
   FROM public.hg_tools i LEFT JOIN public.commander_home_members m ON i.member_id=m.id AND m.status='approved' AND m.banned_at IS NULL
   WHERE i.game_id=p_game ORDER BY i.created_at) x;
 SELECT * INTO chapter FROM public.hg_chapters WHERE group_id=p_group;
 SELECT coalesce(jsonb_agg(x),'[]') INTO people FROM (SELECT public.fn_hg_caller_display_name(m.user_id) person,b.introduction,b.birthday,
   CASE WHEN b.listed AND chapter.group_id IS NOT NULL THEN
     (SELECT count(DISTINCT g.id)*chapter.points+coalesce(sum((SELECT z.bonus FROM public.hg_results z WHERE z.game_id=g.id AND z.member_id=m.id)),0) FROM public.commander_home_rsvps r JOIN public.commander_home_games g ON r.game_id=g.id
      WHERE g.group_id=p_group AND g.status='completed' AND g.scheduled_date BETWEEN chapter.first_day AND chapter.last_day
        AND r.user_id=m.user_id AND r.checked_in_at IS NOT NULL) END score
   FROM public.hg_badges b JOIN public.commander_home_members m ON m.id=b.member_id
   WHERE m.group_id=p_group AND m.status='approved' AND m.banned_at IS NULL AND (b.listed OR b.introduction<>'' OR b.birthday<>'')
   ORDER BY score DESC NULLS LAST,m.id LIMIT 200) x;
 IF staff THEN
  SELECT coalesce(jsonb_agg(x),'[]') INTO pending FROM (SELECT m.id,public.fn_hg_caller_display_name(m.user_id) person,
    CASE WHEN k.id IS NOT NULL THEN public.fn_hg_caller_display_name(k.user_id) END referrer FROM public.commander_home_members m
    LEFT JOIN public.hg_badges b ON b.member_id=m.id LEFT JOIN public.commander_home_members k ON k.id=b.referred_by AND k.status='approved' AND k.group_id=p_group
    WHERE m.group_id=p_group AND m.status='pending' AND m.user_id IS NOT NULL LIMIT 100) x;
  IF p_game IS NOT NULL THEN
   SELECT jsonb_build_object('yes',playing,'minimum',needed,'max',ev.max_players,'checked',attended,
    'waiting',count(*) FILTER(WHERE response='waitlist'),'reply',count(*) FILTER(WHERE response IN ('yes','no','maybe','waitlist')),
    'unanswered',(SELECT count(*) FROM public.commander_home_members m WHERE m.group_id=p_group AND m.status='approved' AND m.user_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.commander_home_rsvps r WHERE r.game_id=p_game AND r.user_id=m.user_id AND r.response IN ('yes','no','maybe','waitlist'))),
    'late',(SELECT count(*) FROM public.commander_home_seat_reservations WHERE seat_event_id=p_game AND status='reserved' AND arrival_at IS NULL AND late_until>now()),
    'tables',(SELECT count(*) FROM public.commander_home_game_tables WHERE game_id=p_game AND status='running'),
    'started',(SELECT min(started_at) FROM public.commander_home_game_tables WHERE game_id=p_game),
    'playing',(SELECT count(*) FROM public.commander_home_seat_reservations WHERE seat_event_id=p_game AND status='seated'))
   INTO stats FROM public.commander_home_rsvps WHERE game_id=p_game;
  END IF;
  WITH past AS (
    SELECT e.id,e.scheduled_date,e.start_time,e.game_type,e.max_players,e.status,
     (SELECT count(DISTINCT r.user_id) FROM public.commander_home_rsvps r WHERE r.game_id=e.id AND r.checked_in_at IS NOT NULL) n
    FROM public.commander_home_games e WHERE e.group_id=p_group AND e.status IN ('completed','cancelled') AND e.scheduled_date>=current_date-90)
  SELECT jsonb_build_object('completed',count(*) FILTER(WHERE status='completed'),'cancelled',count(*) FILTER(WHERE status='cancelled'),
   'queue',(SELECT count(*) FROM public.hg_seat_queue q JOIN past e ON e.id=q.game_id),
   'promoted',(SELECT count(*) FROM public.hg_seat_queue q JOIN past e ON e.id=q.game_id WHERE q.state='claimed'),
   'average',round(avg(n) FILTER(WHERE status='completed'),1),
   'attendanceByCapacity',round(100*sum(n) FILTER(WHERE status='completed')/nullif(sum(max_players) FILTER(WHERE status='completed'),0),1),
   'formats',(SELECT jsonb_agg(t) FROM (SELECT game_type, count(*) games,round(avg(n),1) players FROM past WHERE status='completed' GROUP BY game_type ORDER BY count(*) DESC LIMIT 5) t),
   'times',(SELECT jsonb_agg(t) FROM (SELECT start_time, count(*) games,round(avg(n),1) players FROM past WHERE status='completed' GROUP BY start_time ORDER BY count(*) DESC LIMIT 5) t))
   INTO metrics FROM past;
  SELECT jsonb_build_object('members',count(*),'new',count(*) FILTER(WHERE joined_at>=now()-interval '30 days'),
    'inactive30',count(*) FILTER(WHERE coalesce(last_attended,joined_at)<now()-interval '30 days'),
    'inactive60',count(*) FILTER(WHERE coalesce(last_attended,joined_at)<now()-interval '60 days'),
    'inactive90',count(*) FILTER(WHERE coalesce(last_attended,joined_at)<now()-interval '90 days'),
    'returning',count(*) FILTER(WHERE games_attended>1)) INTO recent FROM public.commander_home_members
     WHERE group_id=p_group AND status='approved' AND user_id IS NOT NULL;
 END IF;
 RETURN jsonb_build_object('ok',true,'staff',staff,'owner',viewer=own,'games',nights,'game',p_game,'people',people,'pending',pending,
   'profile',(SELECT jsonb_build_object('intro',introduction,'birthday',birthday,'listed',listed) FROM public.hg_badges WHERE member_id=mid),
   'help',(SELECT coalesce(jsonb_agg(topic),'[]') FROM public.hg_help WHERE member_id=mid AND resolved_at IS NULL),
   'awards',CASE WHEN staff AND ev.status='completed' THEN
   (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',public.fn_hg_caller_display_name(m.user_id),'bonus',coalesce(z.bonus,0))),'[]')
    FROM public.commander_home_members m JOIN public.commander_home_rsvps r ON r.user_id=m.user_id AND r.game_id=p_game AND r.checked_in_at IS NOT NULL
    LEFT JOIN public.hg_results z ON z.member_id=m.id AND z.game_id=p_game
    WHERE m.group_id=p_group AND m.status='approved' AND m.banned_at IS NULL) END,
   'items',items,'season',to_jsonb(chapter),'counts',stats,'start',start_at,'metrics',metrics,'recent',recent,'zone',zone,
   'decision',start_at-make_interval(mins=>coalesce(cfg.lead_minutes,180)),'minutes',coalesce(cfg.lead_minutes,180),
   'confirmed',cfg.confirmed_at,'published',cfg.recap_at,'recap',CASE WHEN staff OR cfg.recap_at IS NOT NULL THEN message END,
   -- Shareable recap card (2026-12-17): only once the recap is published, and
   -- only figures. The champion is named only when that player opted into the
   -- standings (hg_badges.listed); no address and no other name is returned.
   'card',CASE WHEN ev.status='completed' AND cfg.recap_at IS NOT NULL THEN jsonb_build_object(
     'group',(SELECT g.name FROM public.commander_home_groups g WHERE g.id=p_group),
     'title',ev.title,'date',ev.scheduled_date,
     'players',(SELECT count(DISTINCT r.user_id) FROM public.commander_home_rsvps r WHERE r.game_id=p_game AND r.checked_in_at IS NOT NULL),
     'tables',(SELECT count(*) FROM public.commander_home_game_tables t WHERE t.game_id=p_game AND t.started_at IS NOT NULL),
     'hours',(SELECT round((extract(epoch FROM max(t.ended_at)-min(t.started_at))/3600.0*2)::numeric)/2
       FROM public.commander_home_game_tables t WHERE t.game_id=p_game AND t.started_at IS NOT NULL
       HAVING max(t.ended_at)>min(t.started_at)),
     'champion',(SELECT CASE WHEN w.listed THEN public.fn_hg_caller_display_name(w.user_id) END FROM (
       SELECT m.user_id,b.listed,z.bonus,rank() OVER (ORDER BY z.bonus DESC) pos,count(*) OVER (PARTITION BY z.bonus) tie
       FROM public.hg_results z JOIN public.commander_home_members m ON m.id=z.member_id AND m.group_id=p_group
       LEFT JOIN public.hg_badges b ON b.member_id=m.id
       WHERE z.game_id=p_game AND z.bonus>0) w WHERE w.pos=1 AND w.tie=1)
   ) END);
END $function$;
REVOKE ALL ON FUNCTION public.hg_game_desk(uuid,uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.hg_game_desk(uuid,uuid,text,jsonb) TO authenticated;
-- Function probes (Club Arena law a-migration-proves-its-functions-before-commit):
-- each runs the new body once as the first account found (or none), accepts the
-- function's own refusals for the made-up ids it is given, and is always undone.
-- @probe-for: public.hg_game_desk
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_game_desk(gen_random_uuid());
  EXCEPTION WHEN raise_exception OR insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
