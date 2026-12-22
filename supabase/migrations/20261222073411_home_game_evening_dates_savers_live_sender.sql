-- TIER:         2
-- AUTHOR:       Home Games (audit of 2026-12-22).
-- AFFECTS:      six existing Home Games functions (bodies only) plus
--               hg_live_alert (one optional argument) and new hg_group_savers.
-- IRREVERSIBLE: no.
-- @live-proof: (SELECT bool_and(prosrc !~ 'CURRENT_DATE') AND count(*) = 6 FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_hg_validate_game_scheduled_date','rpc_hg_create_tournament','rpc_hg_update_tournament','rpc_hg_list_tournaments','rpc_hg_list_public_tournaments','get_user_home_games_calendar'))
-- @live-proof: to_regprocedure('public.hg_group_savers(uuid)') IS NOT NULL AND to_regprocedure('public.hg_live_alert(uuid,uuid,uuid)') IS NOT NULL
--
-- WHY
--  1. The database runs in UTC, so CURRENT_DATE becomes tomorrow at 6 PM
--     Central (7 PM in summer). From then until midnight a host adding a game
--     for tonight was told the date is in the past, tonight's tournament could
--     not be created or edited, and it vanished from members' lists.
--  2. The public tournament list held only status 'scheduled', so a confirmed
--     or running tournament disappeared for members.
--  3. Both lists added 'Z' to the host's wall clock. The screen then showed a
--     12:30 AM tournament on the previous day to every viewer in America.
--  4. A host could clear a starting stack on screen but NULL meant "unchanged",
--     so it was kept while the screen said Saved. Zero now means none.
--  5. The Audience tab read poker_near_me_favorites from the browser, where a
--     row is readable only by the player who saved it, so it always said No
--     Saves Yet. hg_group_savers counts everyone and names only players the
--     host can already see: approved members and followers of that group.
--  6. When a co-host went live the alert was sent as if the owner had: the
--     owner was not told and the co-host was alerted to their own stream.
--
-- HOW: "today" is today in the game's own zone, else the group's, the same
-- order hg_board and hg_due_offers use. Existing bodies are edited in place and
-- every replacement must match exactly the expected number of times, so a body
-- that moved refuses the whole file. Signatures, owners and grants are kept.
-- hg_live_alert's new argument has a default, so the deployed caller still works.
--
-- ROLLBACK: a new migration that replaces the bodies. Do not restore
-- CURRENT_DATE or the 'Z'.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $migration$
DECLARE
 zone_ constant text := '(now() AT TIME ZONE coalesce(nullif(@.timezone,''''),(SELECT nullif(home.timezone,'''') FROM public.commander_home_groups home WHERE home.id=@.group_id),''America/Chicago''))::date';
 group_ constant text := '(now() AT TIME ZONE coalesce((SELECT nullif(home.timezone,'''') FROM public.commander_home_groups home WHERE home.id=p_group_id),''America/Chicago''))::date';
 r record; f oid; body text; acl_ aclitem[]; hits int;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  (1,'fn_hg_validate_game_scheduled_date','CURRENT_DATE',replace(zone_,'@','NEW'),1),
  (2,'rpc_hg_create_tournament','CURRENT_DATE',group_,1),
  (3,'rpc_hg_update_tournament','CURRENT_DATE',replace(zone_,'@','v_game'),1),
  (4,'rpc_hg_update_tournament','COALESCE(p_starting_stack,      starting_stack)','NULLIF(COALESCE(p_starting_stack, starting_stack), 0)',1),
  (5,'rpc_hg_list_tournaments','(p_include_past OR g.scheduled_date >= CURRENT_DATE)',
     '(p_include_past OR g.status=''in_progress'' OR g.scheduled_date >= '||replace(zone_,'@','g')||')',1),
  (6,'rpc_hg_list_tournaments',' || ''Z'')',')',1),
  (7,'rpc_hg_list_public_tournaments','g.status = ''scheduled''','g.status IN (''scheduled'',''confirmed'',''in_progress'')',1),
  (8,'rpc_hg_list_public_tournaments','g.scheduled_date >= CURRENT_DATE',
     '(g.status=''in_progress'' OR g.scheduled_date >= '||replace(zone_,'@','g')||')',1),
  (9,'rpc_hg_list_public_tournaments',' || ''Z'')',')',1),
  -- A game still being played after midnight stays on the calendar that night.
  (10,'get_user_home_games_calendar','g.scheduled_date BETWEEN CURRENT_DATE AND',
     'g.scheduled_date BETWEEN '||replace(zone_,'@','g')||' - (g.status=''in_progress'')::int AND',1),
  (11,'get_user_home_games_calendar','CURRENT_DATE',replace(zone_,'@','g'),1)
 ) v(n,name,old_,new_,times) ORDER BY n LOOP
  SELECT p.oid,p.proacl INTO STRICT f,acl_ FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname=r.name;
  body := pg_get_functiondef(f);
  hits := (length(body)-length(replace(body,r.old_,'')))/length(r.old_);
  IF hits <> r.times THEN RAISE EXCEPTION 'HOME_GAMES_PREIMAGE_CHANGED: % holds % of the expected % for edit %',r.name,hits,r.times,r.n USING ERRCODE='55000'; END IF;
  EXECUTE replace(body,r.old_,r.new_);
  IF (SELECT proacl FROM pg_proc WHERE oid=f) IS DISTINCT FROM acl_
   OR pg_get_functiondef(f) IS DISTINCT FROM replace(body,r.old_,r.new_) THEN
   RAISE EXCEPTION 'post-check failed: %',r.name; END IF;
 END LOOP;
END $migration$;

CREATE FUNCTION public.hg_group_savers(p_group uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 IF auth.uid() IS NULL OR NOT public.fn_home_caller_is_group_staff(p_group) THEN
  RAISE EXCEPTION 'NOT_GROUP_STAFF' USING ERRCODE='42501'; END IF;
 RETURN (SELECT jsonb_build_object('total',count(*),'savers',coalesce(jsonb_agg(
    jsonb_build_object('user_id',f.user_id,'display_name',p.display_name,'avatar_url',p.avatar_url,'created_at',f.created_at)
    ORDER BY f.created_at DESC,f.user_id) FILTER (WHERE
      EXISTS (SELECT 1 FROM public.commander_home_members m WHERE m.group_id=p_group AND m.user_id=f.user_id AND m.status='approved')
      OR EXISTS (SELECT 1 FROM public.commander_home_group_follows w WHERE w.group_id=p_group AND w.user_id=f.user_id)),'[]'::jsonb))
   FROM public.poker_near_me_favorites f LEFT JOIN public.profiles p ON p.id=f.user_id
   WHERE f.venue_id=p_group::text);
END $function$;
REVOKE ALL ON FUNCTION public.hg_group_savers(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_group_savers(uuid) TO authenticated, service_role;

DROP FUNCTION public.hg_live_alert(uuid,uuid);
CREATE FUNCTION public.hg_live_alert(p_group_id uuid,p_session_id uuid,p_publisher uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $function$
DECLARE owner_ uuid;
BEGIN
 SELECT owner_id INTO owner_ FROM public.commander_home_groups WHERE id=p_group_id AND is_active;
 IF NOT FOUND OR p_session_id IS NULL THEN RAISE EXCEPTION 'Live session unavailable'; END IF;
 IF p_publisher IS NOT NULL AND NOT public.fn_home_is_group_staff(p_publisher,p_group_id) THEN
  RAISE EXCEPTION 'NOT_GROUP_STAFF' USING ERRCODE='42501'; END IF;
 RETURN smarter_private.hg_deliver_alert(p_group_id,NULL,'stream','members','Room Live',
   'The Room Is Streaming. Open To Watch.','stream:'||p_session_id,NULL,NULL,coalesce(p_publisher,owner_));
END $function$;
REVOKE ALL ON FUNCTION public.hg_live_alert(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_live_alert(uuid,uuid,uuid) TO service_role;
-- Function probes: each runs the new body once as the first account found (or
-- none), accepts the function's own refusal of the made-up ids, and is always
-- undone.
-- @probe-exempt: public.fn_hg_validate_game_scheduled_date a trigger function, covered by World Hub home-game-evening-dates-postgres
-- @probe-for: public.rpc_hg_create_tournament
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.rpc_hg_create_tournament('00000000-0000-4000-8000-000000000001','Probe',60,20000,'standard','2099-01-01','21:00');
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.rpc_hg_update_tournament
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.rpc_hg_update_tournament('00000000-0000-4000-8000-000000000001',p_starting_stack=>0);
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.rpc_hg_list_tournaments
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.rpc_hg_list_tournaments('00000000-0000-4000-8000-000000000001');
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.rpc_hg_list_public_tournaments
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.rpc_hg_list_public_tournaments('00000000-0000-4000-8000-000000000001');
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.get_user_home_games_calendar
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.get_user_home_games_calendar(who);
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_group_savers
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_group_savers('00000000-0000-4000-8000-000000000001');
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.hg_live_alert
DO $probe$
DECLARE who uuid;
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    EXECUTE 'SELECT id FROM auth.users ORDER BY id LIMIT 1' INTO who;
  END IF;
  PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  BEGIN
    PERFORM public.hg_live_alert('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001');
  EXCEPTION WHEN raise_exception OR insufficient_privilege THEN
    NULL; -- the function refused the made-up ids: its body ran
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
