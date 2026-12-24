-- A finished Diamond Spins game paid under what it was owed is seen within the hour.
--
-- WHY. On 2026-12-23 the 24 hour rule finished a Donkey Cross round left open since
-- 2026-10-26 and paid 0.80 on a 1.00 chip game. The round was dealt under contract 4
-- before a game carried a 1.5x promise, so the door that finished it paid what that
-- round was sealed for; the owner rule of 2026-12-22 owes 1.5x to any game it ends.
-- A person found it and 0.70 was paid by hand. Nothing would have found the next one.
--
-- WHAT. fn_diamond_spins_short_payments() lists every finished bonus game, of any
-- contract, paid under the larger of
--   * its own stated guarantee (fn_wheel_bonus_guarantee, sealed when it was won), and
--   * 1.5x of its base, rounded down to the cent, when the 24 hour rule finished it,
-- counting a top-up paid for that game under its exact key, 'unplayed-topup:<game>'.
-- fn_ca_diamond_health() gains one area that reads it. The existing hourly watch
-- (ca-diamond-health-watch-hourly) then files DR0:health_critical and closes it when
-- the money is right. No new schedule, no payment, no change to any game.
--
-- @live-proof: (SELECT count(*)=0 FROM public.fn_diamond_spins_short_payments())
-- @live-proof: pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure) LIKE '%fn_diamond_spins_short_payments%'
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

CREATE FUNCTION public.fn_diamond_spins_short_payments()
RETURNS TABLE(award_id uuid,game_id uuid,user_id uuid,game text,contract text,owed numeric,paid numeric,topped_up numeric)
LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 WITH played AS (
  SELECT a.id,CASE a.game WHEN 'crash' THEN c.id WHEN 'plinko' THEN e.id ELSE r.id END gid,a.user_id,a.game,
   COALESCE(w.receipt_v2->>'contract_version','first') contract,
   greatest((public.fn_wheel_bonus_guarantee(a)->>'wheel_minimum_payout_chips')::numeric,
    CASE WHEN u.ref_id IS NOT NULL THEN floor(a.base_diamonds::numeric*150/w.diamonds_per_chip)/100 END) owed,
   COALESCE(CASE WHEN a.status='expired' THEN u.paid_chips WHEN a.game='crash' THEN c.payout_chips
    WHEN a.game='plinko' THEN (COALESCE(s.sealed_result,e.result)->>'payout_chips')::numeric ELSE r.payout_chips END,0) paid
  FROM public.wheel_bonus_awards a JOIN public.wheel_spins w ON w.id=a.spin_id
  LEFT JOIN public.crash_rounds c ON a.game='crash' AND c.commit_id=a.commit_id
  LEFT JOIN public.diamond_choice_rounds r ON a.game IN('crossing','mines') AND r.commit_id=a.commit_id
  LEFT JOIN public.diamond_bonus_entries e ON a.game='plinko' AND e.commit_id=a.commit_id
  LEFT JOIN public.wheel_plinko_sessions s ON a.game='plinko' AND s.award_id=a.id
  -- A game whose owner had left the club is voided by the rule and owed nothing.
  LEFT JOIN public.diamond_spins_unplayed_settlements u ON u.ref_id IN(a.id,r.id) AND u.kind<>'card'
  WHERE a.status IN('redeemed','expired') AND u.outcome IS DISTINCT FROM 'voided'
   -- Still being played: judged when it ends.
   AND c.status IS DISTINCT FROM 'open' AND r.status IS DISTINCT FROM 'open' AND s.complete IS DISTINCT FROM false)
 SELECT p.id,p.gid,p.user_id,p.game,p.contract,p.owed,p.paid,t.up
 FROM played p CROSS JOIN LATERAL (
  SELECT COALESCE(sum(l.amount),0) up FROM public.chip_ledger l WHERE p.paid<p.owed AND l.to_entity_id=p.user_id AND l.to_type='player_wallet' AND l.idempotency_key=ANY(
   ARRAY(SELECT 'unplayed-topup:'||k||x FROM unnest(ARRAY[p.id,p.gid]) k,unnest(ARRAY['',':bank',':union',':platform']) x WHERE k IS NOT NULL))) t
 WHERE p.paid+t.up<p.owed
$$;
COMMENT ON FUNCTION public.fn_diamond_spins_short_payments() IS
 'Finished Diamond Spins bonus games paid under what they were owed, top-ups counted. Empty when every player was paid in full. Read hourly by fn_ca_diamond_health.';
REVOKE ALL ON FUNCTION public.fn_diamond_spins_short_payments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_short_payments() TO service_role;

DO $patch$
DECLARE item record; body text; tail constant text:=E'\nEND $function$\n'; area constant text:=$area$

  -- A FINISHED SPINS GAME IS NEVER PAID SHORT UNSEEN (2026-12-24).
  BEGIN
    SELECT count(*), sum(x.owed - x.paid - x.topped_up), string_agg(x.game || ' ' || COALESCE(x.game_id, x.award_id), ', ')
      INTO v_n, v_m, v_t FROM public.fn_diamond_spins_short_payments() x;
    RETURN QUERY SELECT 'diamond spins prizes'::text,
      CASE WHEN v_n = 0 THEN 'ok' ELSE 'critical' END,
      CASE WHEN v_n = 0 THEN 'Every finished Diamond Spins game was paid at least what it was owed.'
           ELSE v_n || ' finished Diamond Spins game(s) were paid ' || round(v_m, 2) || ' chips short in all: '
                || left(v_t, 400) || '. Read fn_diamond_spins_short_payments().' END;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_e = MESSAGE_TEXT;
    RETURN QUERY SELECT 'diamond spins prizes'::text, 'unknown'::text, 'could not be read: ' || v_e;
  END;$area$;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_ca_diamond_health()','c9d50ee9949726a8db879d31248f8ad3','65fa9b6813b84e762d64b298f7a5a427')) v(sig,before,after) LOOP
  body:=pg_get_functiondef(item.sig::regprocedure);
  IF md5(body) IS DISTINCT FROM item.before THEN RAISE EXCEPTION 'preimage: % is not the text read on 2026-12-24; read it again',item.sig; END IF;
  IF right(body,length(tail)) IS DISTINCT FROM tail THEN RAISE EXCEPTION 'preimage: % does not end where it is extended',item.sig; END IF;
  EXECUTE left(body,length(body)-length(tail))||area||tail;
  IF md5(pg_get_functiondef(item.sig::regprocedure)) IS DISTINCT FROM item.after THEN
   RAISE EXCEPTION 'postimage: % is not the text that was tested (md5 %)',item.sig,md5(pg_get_functiondef(item.sig::regprocedure)); END IF;
 END LOOP;
END $patch$;

-- @probe-for: public.fn_ca_diamond_health
DO $probe$
DECLARE r record;
BEGIN
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 SELECT * INTO r FROM public.fn_ca_diamond_health() h WHERE h.area='diamond spins prizes';
 IF r.status IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'the new area reads %: %',r.status,r.detail; END IF;
END $probe$;
COMMIT;
