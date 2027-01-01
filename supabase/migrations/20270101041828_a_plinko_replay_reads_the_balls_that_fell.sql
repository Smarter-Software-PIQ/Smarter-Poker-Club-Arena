-- 20270101041828_a_plinko_replay_reads_the_balls_that_fell.sql
--
-- A PLINKO REPLAY READS THE BALLS THAT FELL (2026-12-31)
--
-- Since 2026-11-10 a Plinko game won on the wheel drops its balls one by one
-- after the entry is written. diamond_bonus_entries.result is therefore the
-- board before the first ball (no drops, 0 chips), and nothing rewrites it. The
-- two replay readers went on reading it. Measured on production: 324 Plinko
-- games, all complete, every one listed in the player's Replays as paying 0
-- chips, and every one answering "This Plinko Replay Could Not Be Read" when
-- opened (the last 6 of each game were run through the app's own reader: Crash,
-- Donkey Cross and Diamond Mines opened, Plinko never did).
--
-- Both readers now take the sealed session, which holds every ball and what was
-- paid, and the older games that have no session keep their entry. A game whose
-- balls are still falling is neither listed nor told, so a seed or a ball is
-- never shown early. The replay also says what the guarantee added (164 of the
-- 324), so the balls and the prize add up.
--
-- No row changes. No payment changes: the chips were paid in full at the time.
--
-- Regression: tests/unit/aPlinkoReplayReadsTheBallsThatFell.pg.test.ts.
--
-- @replaces-md5: public.fn_diamond_bonus_replay(uuid)=6cde67a02f6ec5e0574b8202d835d772
-- @replaces-md5: public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid)=3067dfd936a1e38e2f0c56e658975363
-- @live-proof: position('wheel_plinko_sessions' in pg_get_functiondef('public.fn_diamond_bonus_replay(uuid)'::regprocedure)) > 0 AND position('wheel_plinko_sessions' in pg_get_functiondef('public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_diamond_bonus_replay(uuid)'::regprocedure)) <> '6cde67a02f6ec5e0574b8202d835d772'
     OR md5(pg_get_functiondef('public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid)'::regprocedure)) <> '3067dfd936a1e38e2f0c56e658975363' THEN
    RAISE EXCEPTION 'the replay readers are not the reviewed definitions';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_diamond_bonus_replay(p_bonus_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE e public.diamond_bonus_entries; c public.crash_rounds; d public.diamond_choice_rounds;
 v_session public.wheel_plinko_sessions; v_plinko jsonb; v_data jsonb; v_payout numeric; v_completed timestamptz; v_road_end integer; v_coins boolean[];
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To See Your Replays'); END IF;
 SELECT * INTO e FROM public.diamond_bonus_entries WHERE id=p_bonus_id AND user_id=auth.uid();
 IF e.id IS NULL OR e.result IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Replay Not Found'); END IF;
 IF e.game='plinko' THEN
  -- A game won on the wheel drops its balls after the entry is written, so the
  -- entry holds none of them: the sealed session does, once every ball has fallen.
  v_plinko:=e.result;
  SELECT * INTO v_session FROM public.wheel_plinko_sessions WHERE commit_id=e.commit_id AND user_id=e.user_id;
  IF v_session.award_id IS NOT NULL THEN
   IF NOT v_session.complete THEN RETURN jsonb_build_object('ok',false,'error','Finish This Bonus Before Replaying It'); END IF;
   v_plinko:=v_session.sealed_result;
  END IF;
  v_data:=jsonb_build_object('multipliers_cents',v_plinko->'multipliers_cents','drops',v_plinko->'drops',
   'diamonds_per_drop',v_plinko->'diamonds_per_drop','table_name',v_plinko->'table_name',
   -- What the guarantee added to the balls, so the replay adds up to what was paid.
   'guarantee_top_up_chips',(v_plinko->>'payout_chips')::numeric
     -coalesce((SELECT sum((b->>'payout_chips')::numeric) FROM jsonb_array_elements(v_plinko->'drops') b),0));
  v_payout:=(v_plinko->>'payout_chips')::numeric; v_completed:=e.created_at;
 ELSIF e.game='crash' THEN
  SELECT * INTO c FROM public.crash_rounds WHERE commit_id=e.commit_id AND user_id=e.user_id;
  IF c.id IS NULL OR c.status='open' THEN RETURN jsonb_build_object('ok',false,'error','Finish This Bonus Before Replaying It'); END IF;
  v_data:=jsonb_build_object('status',c.status,'growth_k',c.growth_k,'cap_cents',c.cap_cents,
   'elapsed_ms',c.elapsed_ms,'cashout_cents',c.cashout_cents,'crash_cents',c.crash_cents,
   'auto_cashout_cents',c.auto_cashout_cents);
  v_payout:=c.payout_chips; v_completed:=c.settled_at;
 ELSIF e.game IN ('crossing','mines') THEN
  SELECT * INTO d FROM public.diamond_choice_rounds WHERE commit_id=e.commit_id AND user_id=e.user_id;
  IF d.id IS NULL OR d.status='open' THEN RETURN jsonb_build_object('ok',false,'error','Finish This Bonus Before Replaying It'); END IF;
  IF e.game='crossing' AND d.payout_version IN (6,7,8) THEN
   v_coins:=public.fn_choice_road_coins_vn(d.payout_version,d.server_seed,d.client_seed,d.nonce,d.max_steps);
   v_road_end:=public.fn_choice_road_end_v6(v_coins);
  ELSIF e.game='crossing' AND d.payout_version=5 THEN
   SELECT count(*) INTO v_road_end FROM generate_series(1,cardinality(d.prizes)) n
    WHERE (d.road_roll::numeric+1)<=public.fn_choice_road_probability_v5(d.prizes,n,d.minimum_payout_chips)*281474976710656;
  ELSIF e.game='crossing' THEN
   SELECT count(*) INTO v_road_end FROM unnest(d.prizes) p
    WHERE (d.road_roll::numeric+1)*(p-d.minimum_payout_chips)<=(d.bet_chips*.8-d.minimum_payout_chips)*281474976710656;
  END IF;
  v_data:=jsonb_build_object('status',d.status,'mode',d.mode,'picked',to_jsonb(d.picked),
   'prizes',to_jsonb(d.prizes),'mine_cells',to_jsonb(d.mine_cells),'road_end',v_road_end);
  IF v_coins IS NOT NULL THEN
   v_data:=v_data||jsonb_build_object('payout_version',d.payout_version,'coins',to_jsonb(v_coins),
    'street_multipliers',(SELECT jsonb_agg(round(p/d.bet_chips,4) ORDER BY o) FROM unnest(d.prizes) WITH ORDINALITY u(p,o)));
  END IF;
  v_payout:=d.payout_chips; v_completed:=d.settled_at;
 ELSE RETURN jsonb_build_object('ok',false,'error','Replay Not Found'); END IF;
 RETURN jsonb_build_object('ok',true,'replay',jsonb_build_object('version',1,'game',e.game,
  'diamonds',e.total_diamonds,'boost',coalesce((e.result#>>'{bonus,boost_multiplier}')::integer,1),
  'completed_at',v_completed,'payout_chips',v_payout,'data',v_data));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_bonus_replays(p_club_id uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_rows jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To See Your Replays'); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb) INTO v_rows FROM (
  SELECT e.id,e.game,e.created_at,e.total_diamonds AS diamonds,
   coalesce((e.result#>>'{bonus,boost_multiplier}')::integer,1) AS boost,
   CASE WHEN e.game='plinko' THEN (coalesce(s.sealed_result,e.result)->>'payout_chips')::numeric
        WHEN e.game='crash' THEN c.payout_chips ELSE d.payout_chips END AS payout_chips
  FROM public.diamond_bonus_entries e
  LEFT JOIN public.wheel_plinko_sessions s ON e.game='plinko' AND s.commit_id=e.commit_id AND s.user_id=e.user_id
  LEFT JOIN public.crash_rounds c ON e.game='crash' AND c.commit_id=e.commit_id AND c.user_id=e.user_id
  LEFT JOIN public.diamond_choice_rounds d ON e.game IN ('mines','crossing') AND d.commit_id=e.commit_id AND d.user_id=e.user_id
  WHERE e.user_id=auth.uid() AND e.club_id=p_club_id AND e.result IS NOT NULL
   AND ((e.game='plinko' AND s.complete IS NOT FALSE) OR c.status IN ('cashed','crashed') OR d.status IN ('cashed','lost'))
   AND (p_before IS NULL OR (e.created_at,e.id)<(p_before,coalesce(p_before_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  ORDER BY e.created_at DESC,e.id DESC LIMIT 25
 ) r;
 RETURN jsonb_build_object('ok',true,'replays',v_rows);
END $function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_diamond_bonus_replay(uuid)'::regprocedure)) <> 'e0ffd322cce2718397205041d0f03cb7'
     OR md5(pg_get_functiondef('public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid)'::regprocedure)) <> '265829b162fb885c96e6504381297530' THEN
    RAISE EXCEPTION 'installed: % %', md5(pg_get_functiondef('public.fn_diamond_bonus_replay(uuid)'::regprocedure)), md5(pg_get_functiondef('public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid)'::regprocedure));
  END IF;
END $post$;

REVOKE ALL ON FUNCTION public.fn_diamond_bonus_replay(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_bonus_replay(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_bonus_replays(uuid,timestamp with time zone,uuid) TO authenticated, service_role;

-- Reads only: a player with no games.
-- @probe-for: public.fn_diamond_bonus_replay
-- @probe-for: public.fn_diamond_bonus_replays
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF public.fn_diamond_bonus_replay(gen_random_uuid()) ->> 'error' IS DISTINCT FROM 'Replay Not Found'
     OR public.fn_diamond_bonus_replays(gen_random_uuid()) IS DISTINCT FROM '{"ok": true, "replays": []}'::jsonb THEN
    RAISE EXCEPTION 'a player with no games is answered wrongly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
