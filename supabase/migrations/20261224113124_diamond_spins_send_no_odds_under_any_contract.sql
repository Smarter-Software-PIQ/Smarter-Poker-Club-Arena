-- No Diamond Spins answer carries the wheel's odds, under any contract.
--
-- WHY. Contract 7 sends none (20261223102051), but only while it is live and only
-- for its own spins. Every receipt of contracts 1 to 6 still answered a player's
-- history and replays with its weights, returning the release to 6 would have sent
-- them with every state and spin again, an old Crash round stated its return, and
-- wheel_batch_requests could be read by its player directly. Owner ruling
-- 2026-12-22: "you don't need to show the odds of the game. thats internal use only."
--
-- WHAT.
--  * fn_wheel_spin_record is the stored receipt, unchanged, for the server only.
--    fn_wheel_spin_result, the one way a receipt leaves, strips every odds key and
--    says `checked`: the draw walked again from the revealed seed, here, first.
--  * A player's state is stripped whichever contract is live. Operators keep theirs.
--  * A Crash round and a won Crash game no longer state their return.
--  * The four finished batch receipts are stripped, and the table is closed to browsers.
-- No stored row changes: the audit record is what it was.
--
-- ORDER. The page must be able to read a receipt without weights first (client change
-- of the same day): an older page refuses one, and would refuse the wheel on a rollback.
-- The file asks the live site for that and refuses without it. Open tabs are a manual hold.
--
-- @live-proof: NOT has_table_privilege('authenticated','public.wheel_batch_requests','SELECT')
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_wheel_spin_record(wheel_spins)','EXECUTE')
-- @live-proof: NOT EXISTS(SELECT 1 FROM (SELECT s FROM public.wheel_spins s ORDER BY s.created_at DESC LIMIT 20) x WHERE public.fn_wheel_spin_result(x.s)::text ~ '"(weight|weights|weight_total|probability|eligible_ords)":')
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

-- The draw of one wheel, walked again: the seed is the one sealed, the roll is its
-- roll, and the weights this spin drew from land on the prize it paid.
CREATE FUNCTION public.fn_wheel_draw_checked(f jsonb,p_table jsonb,p_ord integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=public AS $$
 WITH rolled AS (SELECT (('x'||substr(encode(extensions.hmac(COALESCE(f->>'domain'||':','')||(f->>'client_seed')||':'||(f->>'nonce'),f->>'server_seed','sha256'),'hex'),1,12))::bit(48)::bigint)::numeric r),
 w AS (SELECT n::integer ord,v::numeric weight FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(f->'weights')='array' THEN f->'weights' ELSE '[]' END) WITH ORDINALITY x(v,n)
  UNION ALL SELECT (s->>'ord')::integer,(s->>'weight')::numeric FROM jsonb_array_elements(COALESCE(p_table,'[]')) s WHERE jsonb_typeof(f->'weights') IS DISTINCT FROM 'array' AND f->'eligible_ords' @> (s->'ord')),
 a AS (SELECT ord,sum(weight) OVER (ORDER BY ord) hi,sum(weight) OVER () total FROM w WHERE weight>0)
 SELECT COALESCE(encode(extensions.digest(f->>'server_seed','sha256'),'hex')=f->>'server_seed_hash' AND r=(f->>'roll')::numeric
  AND (SELECT min(ord) FROM a WHERE floor(r*total/281474976710656)<hi)=p_ord,false) FROM rolled
$$;

-- THE CLIENT GOES FIRST. A bundle from before the client half refuses a receipt without
-- weights, and one refused receipt empties that player's whole history. So this asks the
-- live site itself and installs only where it is told that the published client takes them.
-- It cannot see whether tabs opened before that have refreshed: that is held by a person.
DO $client$
DECLARE answer record; takes boolean:=false;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.wheel_spins) THEN RETURN; END IF; -- an empty copy has no history to lose
 BEGIN
  PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS','4000');
  SELECT status,content INTO answer FROM extensions.http_get('https://smarter.poker/hub/club-arena/diamond-spins-client.json');
  takes:=answer.status=200 AND answer.content::jsonb->'acceptsReceiptsWithoutOdds'='true'::jsonb;
 EXCEPTION WHEN OTHERS THEN takes:=false; END;
 IF takes IS NOT TRUE THEN
  RAISE EXCEPTION 'client first: the published site does not say it accepts a Diamond Spins receipt without odds (diamond-spins-client.json)'; END IF;
END $client$;

-- The stored receipt keeps its own function; what used to be its body moves there whole.
DO $record$
DECLARE body text:=pg_get_functiondef('public.fn_wheel_spin_result(wheel_spins)'::regprocedure);
BEGIN
 IF md5(body)<>'2d78f1d3913bef3a88f6170aa35569e1' THEN RAISE EXCEPTION 'preimage: fn_wheel_spin_result is not the text read on 2026-12-24'; END IF;
 EXECUTE replace(body,'FUNCTION public.fn_wheel_spin_result(','FUNCTION public.fn_wheel_spin_record(');
END $record$;
CREATE OR REPLACE FUNCTION public.fn_wheel_spin_result(s wheel_spins) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO 'public' AS $function$
 SELECT CASE WHEN r->>'contract_version'='7' THEN r ELSE
  (SELECT jsonb_set(CASE WHEN jsonb_typeof(o->'secondary')='object' THEN jsonb_set(o,'{secondary,fairness,checked}',c) ELSE o END,'{fairness,checked}',c)
   FROM (SELECT public.fn_diamond_strip_odds(r) o,to_jsonb(
     public.fn_wheel_draw_checked(r->'fairness',COALESCE(r->'segments',(SELECT jsonb_agg(jsonb_build_object('ord',g.ord,'weight',g.weight)) FROM public.wheel_segments g WHERE g.version=s.segment_version)),(r#>>'{outcome,ord}')::integer)
     AND (jsonb_typeof(r->'secondary') IS DISTINCT FROM 'object' OR public.fn_wheel_draw_checked(r#>'{secondary,fairness}',r#>'{secondary,segments}',(r#>>'{secondary,outcome,ord}')::integer))) c) x) END
 FROM (SELECT public.fn_wheel_spin_record(s) r) q
$function$;

DO $doors$
DECLARE item record; body text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_diamond_player_payload(jsonb,uuid,text)','a9d730eb6a3e5b3fc434438e55dcb30d',
   'CASE WHEN NOT public.fn_diamond_sealed_live() OR (p_host','CASE WHEN (p_host'),
  ('public.fn_diamond_sealed_state(jsonb,uuid,bigint)','7b93fde6cecd1327f3318ba3bbb111fd',
   'IF NOT public.fn_diamond_sealed_live() THEN RETURN s; END IF;',$n$IF NOT public.fn_diamond_sealed_live() THEN RETURN public.fn_diamond_player_payload(s,p_host,s->>'host_kind'); END IF;$n$),
  ('public.fn_crash_round_result(crash_rounds)','9d740ddea4e6df42c0ba270fcbd5add9',
   $o$'crash_return_ppm',CASE WHEN r.payout_version>=8 THEN NULL WHEN r.payout_version>=7 THEN (SELECT div(t.return_cents*1000000,t.bet_cents) FROM public.fn_crash_v7_terms(r.bet_chips,r.minimum_payout_chips,public.fn_wheel_earned_prize_floor(r.commit_id)) t) WHEN r.payout_version>=6 THEN NULL WHEN r.payout_version>=5 THEN public.fn_crash_return_ppm_v5(r.bet_chips,r.minimum_payout_chips) ELSE 800000 END,$o$,
   $n$'crash_return_ppm',NULL::integer,$n$),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)','e7f331c7145bf2984d301f711ba106ec',
   $o$'crash_return_ppm',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*1000000,t.bet_cents)::integer FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) END,$o$,
   $n$'crash_return_ppm',NULL::integer,$n$),
  ('public.fn_wheel_batch_read(uuid)','b12d3dfe64c0db90b45fa17422735f1a','RETURN r.receipt;','RETURN public.fn_diamond_strip_odds(r.receipt);'),
  ('public.fn_wheel_batch_begin(uuid,text)','d2bcb28717677b4ba00b28ffe6506988','RETURN r.receipt||','RETURN public.fn_diamond_strip_odds(r.receipt)||'),
  ('public.fn_wheel_batch_prepare(uuid,uuid,integer,integer)','f2f4c7c4df66bbc170d68f05a9ed1957',$o$'receipt',r.receipt)$o$,$n$'receipt',public.fn_diamond_strip_odds(r.receipt))$n$)) v(sig,before,old,new) LOOP
  body:=pg_get_functiondef(item.sig::regprocedure);
  IF md5(body) IS DISTINCT FROM item.before THEN RAISE EXCEPTION 'preimage: % is not the text read on 2026-12-24 (md5 %)',item.sig,md5(body); END IF;
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN RAISE EXCEPTION 'preimage: the edit of % does not match once',item.sig; END IF;
  EXECUTE replace(body,item.old,item.new);
 END LOOP;
END $doors$;

DO $post$
DECLARE item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  -- (function, the text read on production before, the text tested)
  ('public.fn_wheel_spin_result(wheel_spins)','2d78f1d3913bef3a88f6170aa35569e1','054ccd59993b9555f31b99ecaea71b99'),
  ('public.fn_diamond_player_payload(jsonb,uuid,text)','a9d730eb6a3e5b3fc434438e55dcb30d','a744ee6c2012f04b94f5c46e957dafb1'),
  ('public.fn_diamond_sealed_state(jsonb,uuid,bigint)','7b93fde6cecd1327f3318ba3bbb111fd','7bd058be447e649367c42caad91bdc16'),
  ('public.fn_crash_round_result(crash_rounds)','9d740ddea4e6df42c0ba270fcbd5add9','d232a25d049aa30c21f9a1315e463293'),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)','e7f331c7145bf2984d301f711ba106ec','c953067c573492558364f836b40ba666'),
  ('public.fn_wheel_batch_read(uuid)','b12d3dfe64c0db90b45fa17422735f1a','2e63190f2a929644a451af9f680c8664'),
  ('public.fn_wheel_batch_begin(uuid,text)','d2bcb28717677b4ba00b28ffe6506988','3779c3606b9dec09cc54760968d175c3'),
  ('public.fn_wheel_batch_prepare(uuid,uuid,integer,integer)','f2f4c7c4df66bbc170d68f05a9ed1957','fa68fd88d354edafff5437e835f02357')) v(sig,before,after) LOOP
  IF md5(pg_get_functiondef(item.sig::regprocedure)) IS DISTINCT FROM item.after THEN
   RAISE EXCEPTION 'postimage: % is not the text that was tested (md5 %)',item.sig,md5(pg_get_functiondef(item.sig::regprocedure)); END IF;
 END LOOP;
END $post$;

REVOKE ALL ON FUNCTION public.fn_wheel_draw_checked(jsonb,jsonb,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_wheel_spin_record(wheel_spins) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wheel_draw_checked(jsonb,jsonb,integer), public.fn_wheel_spin_record(wheel_spins) TO service_role;
-- No page reads this table; its functions run as their owner.
REVOKE SELECT ON public.wheel_batch_requests FROM anon, authenticated;
-- The averages left the pages on 2026-12-22 with the odds; the door behind them closes too.
REVOKE ALL ON FUNCTION public.fn_diamond_game_lifetime(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_wheel_spin_result
DO $probe$
DECLARE n bigint; bad bigint;
BEGIN
 -- Every kind of stored receipt, oldest and newest, leaves without odds and checked.
 SELECT count(*),count(*) FILTER (WHERE x.j#>>'{fairness,checked}' IS DISTINCT FROM 'true' OR x.j::text ~ '"(weight|weights|weight_total|probability|eligible_ords|crash_return_ppm)":') INTO n,bad
 FROM (SELECT public.fn_wheel_spin_result(s) j FROM public.wheel_spins s JOIN (
   SELECT unnest(array[(array_agg(id ORDER BY created_at))[1],(array_agg(id ORDER BY created_at DESC))[1]]) id FROM public.wheel_spins GROUP BY receipt_v2->>'contract_version',outcome_kind) k USING(id)) x;
 IF bad>0 THEN RAISE EXCEPTION '% of % sampled receipts still carry odds or did not check',bad,n USING ERRCODE='P0004'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
