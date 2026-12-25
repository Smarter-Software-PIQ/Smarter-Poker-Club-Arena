-- An older Mines or Donkey Cross round says what the server checked, and where its road ended.
--
-- WHY. Owner ruling 2026-12-22: the odds are "internal use only". To say "verified", and
-- to draw how far an old road ran, the page held every ladder sum and crossing chance of
-- contracts 1 to 9 itself. It can stop only once the round's own answer says both.
--
-- WHAT. fn_choice_result adds two results to a finished round's proof, and nothing priced:
--  * road_end, the streets the road held, for every Donkey Cross (versions 6 to 8 had it);
--  * checked, after the server drew the round again from its revealed seed, here, first:
--    the seed is the one sealed, the board, roll or coins are its own, every move was
--    settled by them, and the ladder and the payment are that round's contract's.
-- Sealed games (versions 10 and 11) and open rounds answer as before. No stored row changes.
-- All 1,151 finished rounds on production were recomputed read-only first: none failed.
--
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_choice_round_checked(diamond_choice_rounds)','EXECUTE')
-- @live-proof: NOT EXISTS(SELECT 1 FROM (SELECT r FROM public.diamond_choice_rounds r WHERE r.status<>'open' AND COALESCE(r.payout_version,0)<10 ORDER BY r.created_at DESC LIMIT 20) x WHERE public.fn_choice_result(x.r)#>>'{proof,checked}' IS DISTINCT FROM 'true')
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

-- The streets a road held before it ended, under the contract it was sealed under.
CREATE FUNCTION public.fn_choice_road_end(r diamond_choice_rounds) RETURNS integer
LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE WHEN r.game<>'crossing' THEN NULL
  WHEN r.payout_version IN (6,7,8) THEN public.fn_choice_road_end_v6(public.fn_choice_road_coins_vn(r.payout_version,r.server_seed,r.client_seed,r.nonce,r.max_steps))
  WHEN r.payout_version=5 THEN (SELECT count(*)::integer FROM generate_series(1,cardinality(r.prizes)) n
   WHERE (r.road_roll::numeric+1)<=public.fn_choice_road_probability_v5(r.prizes,n,r.minimum_payout_chips)*281474976710656)
  ELSE (SELECT count(*)::integer FROM unnest(r.prizes) p
   WHERE (r.road_roll::numeric+1)*(p-r.minimum_payout_chips)<=(r.bet_chips*.8-r.minimum_payout_chips)*281474976710656) END
$$;

-- One finished round, drawn and priced again from its own seed and its own contract.
CREATE FUNCTION public.fn_choice_round_checked(r diamond_choice_rounds) RETURNS boolean
LANGUAGE sql STABLE SET search_path=public AS $$
 WITH k AS (SELECT cardinality(r.picked) n,COALESCE(r.payout_version,0) v,COALESCE(public.fn_wheel_earned_prize_floor(r.commit_id),0) guarantee),
 dealt AS (SELECT k.*,
  CASE WHEN r.game='crossing' AND v=0 THEN (SELECT array_agg(r.bet_chips*x/100 ORDER BY o) FROM unnest(public.fn_choice_ladder(r.mode)) WITH ORDINALITY u(x,o))
   WHEN v=0 THEN (SELECT array_agg(r.minimum_payout_chips+(r.bet_chips*.8-r.minimum_payout_chips)*public.fn_choice_choose(25,g)/public.fn_choice_choose(25-r.mode::integer,g) ORDER BY g) FROM generate_series(1,25-r.mode::integer) g)
   WHEN v=4 THEN public.fn_choice_prizes_v4(r.game,r.mode,r.bet_chips,r.minimum_payout_chips)
   WHEN v=5 THEN public.fn_choice_prizes_v5(r.game,r.mode,r.bet_chips,r.minimum_payout_chips)
   WHEN v=6 THEN public.fn_choice_prizes_v6(r.game,r.mode,r.bet_chips,r.minimum_payout_chips)
   WHEN v=7 THEN public.fn_choice_prizes_v7(r.game,r.mode,r.bet_chips,r.minimum_payout_chips)
   WHEN v=8 THEN public.fn_choice_prizes_v8(r.game,r.mode,r.bet_chips,greatest(r.minimum_payout_chips,guarantee))
   WHEN v=9 THEN public.fn_choice_prizes_v9(r.game,r.mode,r.bet_chips,r.minimum_payout_chips,guarantee) END ladder,
  CASE WHEN r.game='mines' THEN (SELECT count(*) FROM unnest(r.picked) WITH ORDINALITY u(cell,o) WHERE NOT EXISTS(SELECT 1 FROM unnest(r.picked[1:o::integer]) hit WHERE hit=ANY(r.mine_cells)))
   ELSE public.fn_choice_road_end(r) END safe,
  r.prizes[n]*100 cents
  FROM k WHERE r.status IN ('cashed','lost') AND n BETWEEN 1 AND r.max_steps)
 SELECT COALESCE((SELECT
  -- the seed is the one whose hash was shown before the first move
  encode(extensions.digest(r.server_seed,'sha256'),'hex')=r.server_seed_hash
  -- the board or the roll is the one that seed makes (the coins are flipped from it above)
  AND CASE WHEN r.game='mines' AND v>=4 THEN r.mine_cells=public.fn_choice_board_v4(r.server_seed,r.client_seed,r.nonce,r.mode::integer,r.picked[1])
   WHEN r.game='mines' THEN r.mine_cells=public.fn_choice_board(r.server_seed,r.client_seed,r.nonce,r.mode::integer)
   WHEN v IN (6,7,8) THEN true
   ELSE r.road_roll=('x'||substr(encode(extensions.hmac(r.client_seed||':'||r.nonce||':road',r.server_seed,'sha256'),'hex'),1,12))::bit(48)::bigint END
  -- every move was a real one, and the draw settled it
  AND (SELECT count(DISTINCT c)=n FROM unnest(r.picked) c) AND (r.game='mines' OR r.picked=ARRAY(SELECT generate_series(0,n-1)))
  AND CASE r.status WHEN 'lost' THEN safe=n-1 ELSE safe>=n END
  -- the ladder it was dealt is that contract's own (older rows keep more decimals)
  AND cardinality(r.prizes)=r.max_steps AND cardinality(ladder)>=r.max_steps
  AND (SELECT bool_and(abs(a-b)<0.000000001) FROM unnest(ladder[1:r.max_steps],r.prizes) u(a,b))
  -- and it was paid what that ladder, its loss rule and its guarantee say
  AND r.payout_chips=greatest(guarantee,CASE WHEN r.status='lost' AND v>=5 THEN public.fn_choice_loss_floor_v5(r.prizes,n-1,r.minimum_payout_chips)
    WHEN r.status='lost' THEN r.minimum_payout_chips
    ELSE (floor(cents)+CASE WHEN ('x'||substr(encode(extensions.hmac(r.client_seed||':'||r.nonce||':rounding:'||n,r.server_seed,'sha256'),'hex'),1,12))::bit(48)::bigint+1<=(cents-floor(cents))*281474976710656 THEN 1 ELSE 0 END)/100 END)
  FROM dealt),false)
$$;

DO $answer$
DECLARE body text:=pg_get_functiondef('public.fn_choice_result(diamond_choice_rounds)'::regprocedure); item record;
BEGIN
 IF md5(body)<>'7b3d7e6a7558c1ff13b10defe13506b6' THEN RAISE EXCEPTION 'preimage: fn_choice_result is not the text read on 2026-12-24 (md5 %)',md5(body); END IF;
 FOR item IN SELECT * FROM (VALUES
  ($o$jsonb_build_object('coins',to_jsonb(x.c),'road_end',public.fn_choice_road_end_v6(x.c))$o$,$n$jsonb_build_object('coins',to_jsonb(x.c))$n$),
  ($o$ELSE '{}'::jsonb END END)$o$,$n$ELSE '{}'::jsonb END
 ||CASE WHEN COALESCE(r.payout_version,0)>=10 THEN '{}'::jsonb ELSE jsonb_build_object('checked',public.fn_choice_round_checked(r))||CASE WHEN r.game='crossing' THEN jsonb_build_object('road_end',public.fn_choice_road_end(r)) ELSE '{}'::jsonb END END END)$n$)) v(old,new) LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN RAISE EXCEPTION 'preimage: an edit of fn_choice_result does not match once'; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;
END $answer$;

DO $post$
DECLARE item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  -- (function, the text read on production before, the text tested)
  ('public.fn_choice_result(diamond_choice_rounds)','7b3d7e6a7558c1ff13b10defe13506b6','99bc344735d50e805f248fc47d080e17')) v(sig,before,after) LOOP
  IF md5(pg_get_functiondef(item.sig::regprocedure)) IS DISTINCT FROM item.after THEN
   RAISE EXCEPTION 'postimage: % is not the text that was tested (md5 %)',item.sig,md5(pg_get_functiondef(item.sig::regprocedure)); END IF;
 END LOOP;
END $post$;

REVOKE ALL ON FUNCTION public.fn_choice_round_checked(diamond_choice_rounds),public.fn_choice_road_end(diamond_choice_rounds) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_choice_round_checked(diamond_choice_rounds),public.fn_choice_road_end(diamond_choice_rounds) TO service_role;

-- @probe-for: public.fn_choice_result
DO $probe$
DECLARE n bigint; bad bigint;
BEGIN
 -- Every contract, both ways a round can end, oldest and newest.
 SELECT count(*),count(*) FILTER (WHERE x.j#>>'{proof,checked}' IS DISTINCT FROM 'true' OR (x.j->>'game'='crossing' AND x.j#>>'{proof,road_end}' IS NULL)) INTO n,bad
 FROM (SELECT public.fn_choice_result(r) j FROM public.diamond_choice_rounds r JOIN (
   SELECT unnest(array[(array_agg(id ORDER BY created_at))[1],(array_agg(id ORDER BY created_at DESC))[1]]) id FROM public.diamond_choice_rounds
   WHERE status<>'open' AND COALESCE(payout_version,0)<10 GROUP BY game,payout_version,mode,status) k USING(id)) x;
 IF bad>0 THEN RAISE EXCEPTION '% of % sampled older rounds did not check',bad,n USING ERRCODE='P0004'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
