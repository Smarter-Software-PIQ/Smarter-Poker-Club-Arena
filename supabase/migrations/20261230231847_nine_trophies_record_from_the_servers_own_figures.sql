-- Nine trophies waited for the browser to report them and no page ever did, so
-- no player had one step of progress on any of them: 63 tournament winners
-- without Champion on 2026-12-30. The server now counts them from its own
-- friendships, memberships, finished tournaments and cash results, and a
-- browser can no longer write them. None of the nine pays Diamonds.
-- @live-proof: has_function_privilege('authenticated','public.fn_achievement_sync_mine()','EXECUTE') AND NOT has_function_privilege('anon','public.fn_achievement_sync_mine()','EXECUTE')
-- @live-proof: (SELECT count(*)=9 AND sum(reward_diamonds)=0 FROM public.training_achievement_definitions WHERE evidence='server_record')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

ALTER TABLE public.training_achievement_definitions
 DROP CONSTRAINT training_achievement_definitions_reward_needs_evidence,
 ADD CONSTRAINT training_achievement_definitions_reward_needs_evidence CHECK (
  reward_diamonds >= 0 AND reward_diamonds <= 500 AND (reward_diamonds = 0 OR evidence IS NOT NULL)
  AND (evidence IS NULL OR evidence IN ('engine_royal_flush','engine_winning_hand','server_login_streak','server_record'))
  AND (evidence IS DISTINCT FROM 'server_record' OR reward_diamonds = 0)) NOT VALID;
ALTER TABLE public.training_achievement_definitions VALIDATE CONSTRAINT training_achievement_definitions_reward_needs_evidence;

UPDATE public.training_achievement_definitions SET evidence='server_record'
 WHERE id IN ('friends_5','friends_25','clubs_3','profit_1000','profit_10000','biggest_pot_500','tourney_win_1','tourney_top3_10','tourney_played_50');

CREATE FUNCTION public.fn_achievement_sync_mine() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 u uuid:=auth.uid(); open_ids text[]; r record; opened integer:=0; answer jsonb;
 friends numeric:=0; clubs numeric:=0; profit numeric:=0; pot numeric:=0;
 played numeric:=0; top3 numeric:=0; won numeric:=0;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 SELECT coalesce(array_agg(d.id),'{}') INTO open_ids FROM public.training_achievement_definitions d
  WHERE d.evidence='server_record' AND NOT EXISTS(SELECT FROM public.training_user_achievements a
   WHERE a.user_id=u AND a.achievement_id=d.id AND a.unlocked_at IS NOT NULL);
 IF cardinality(open_ids)=0 THEN RETURN 0; END IF;

 IF open_ids && ARRAY['friends_5','friends_25'] THEN
  SELECT count(DISTINCT CASE WHEN f.user_id=u THEN f.friend_id ELSE f.user_id END) INTO friends
   FROM public.friendships f WHERE (f.user_id=u OR f.friend_id=u) AND f.status='accepted';
 END IF;
 IF 'clubs_3'=ANY(open_ids) THEN
  SELECT count(*) INTO clubs FROM public.club_members m
   WHERE m.user_id=u AND m.status IN ('active','approved') AND m.departed_at IS NULL;
 END IF;
 IF open_ids && ARRAY['tourney_win_1','tourney_top3_10','tourney_played_50'] THEN
  SELECT count(*),count(*) FILTER(WHERE p.position<=3),count(*) FILTER(WHERE p.position=1) INTO played,top3,won
   FROM public.tournament_players p JOIN public.tournaments t ON t.id=p.tournament_id
   WHERE p.user_id=u AND p.position IS NOT NULL AND upper(t.status)='COMPLETED';
 END IF;
 -- Lifetime cash results come from the daily club ledger. The per-hand table
 -- keeps a player's latest hands only, which is enough for one large pot.
 IF open_ids && ARRAY['profit_1000','profit_10000'] THEN
  SELECT coalesce(sum(d.cash_net),0) INTO profit FROM public.club_members m
   JOIN public.clubs c ON c.id=m.club_id AND coalesce(c.asset,'chips')='chips'
   JOIN public.ca_club_player_daily d ON d.club_id=m.club_id AND d.user_id=u WHERE m.user_id=u;
 END IF;
 IF 'biggest_pot_500'=ANY(open_ids) THEN
  SELECT coalesce(max(s.won_amt),0) INTO pot FROM public.ca_hand_player_stat s
   WHERE s.user_id=u AND s.is_cash AND s.asset='chips' AND s.is_winner;
 END IF;

 FOR r IN SELECT v.id,v.figure FROM (VALUES
   ('friends_5',friends),('friends_25',friends),('clubs_3',clubs),('profit_1000',profit),('profit_10000',profit),
   ('biggest_pot_500',pot),('tourney_win_1',won),('tourney_top3_10',top3),('tourney_played_50',played)) v(id,figure)
  WHERE v.id=ANY(open_ids) AND v.figure>coalesce((SELECT a.progress FROM public.training_user_achievements a
   WHERE a.user_id=u AND a.achievement_id=v.id),0) ORDER BY v.id
 LOOP
  answer:=public.fn_achievement_unlock_server(u,r.id,floor(r.figure),jsonb_build_object('source','server_record','figure',r.figure));
  opened:=opened+(coalesce((answer->>'unlocked')::boolean,false))::integer;
 END LOOP;
 RETURN opened;
END $fn$;
REVOKE ALL ON FUNCTION public.fn_achievement_sync_mine() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_achievement_sync_mine() TO authenticated;

-- @probe-for: public.fn_achievement_sync_mine
DO $probe$
DECLARE u uuid:=gen_random_uuid();
BEGIN
 BEGIN
  PERFORM set_config('request.jwt.claims','',true),set_config('request.jwt.claim.sub','',true);
  PERFORM public.fn_achievement_sync_mine();
  RAISE EXCEPTION 'No session must not sync';
 EXCEPTION WHEN invalid_authorization_specification THEN NULL; END;
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u)::text,true),
  set_config('request.jwt.claim.sub',u::text,true);
 IF public.fn_achievement_sync_mine() IS DISTINCT FROM 0
  OR EXISTS(SELECT FROM public.training_user_achievements WHERE user_id=u) THEN
  RAISE EXCEPTION 'A player with no record must gain nothing'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
