-- 20261223012628_a_plinko_game_sends_one_promo_notice_at_the_end.sql
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner request, December 22, 2026: "for plinko its one notification for all
-- promo chips at the end, even if they drop the balls one at a time". Every
-- Plinko ball pays its own promo grant, and every grant sent its own notices:
-- two players got 93 "Promo Chips Received" notices of 0.01 inside three
-- minutes, 282 later unlock notices went out one per ball, and a player holding
-- one hundred tiny grants was due one hundred expiry reminders.
--
-- The game already knows when it ends: fn_wheel_plinko_release marks the session
-- complete with the last ball, however the balls were dropped. That is now where
-- the one notice is sent, with the game's total. The later unlock and expiry
-- notices are also one per game. The per-ball milestone rows are still recorded.
--
-- NOTICES ONLY. No grant, amount, fee target, lock, expiry, payout or receipt
-- changes, and no notice already sent is rewritten.
--
-- @replaces-md5: public.fn_ca_promo_grant_notice()=0c7e154268bd3f99d82710d839b5d26f
-- @replaces-md5: public.fn_ca_promo_profit_earned_notice()=a80ec5aa7abfa0d799328738350a4e7b
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=ed1b344d95380dec96d1a56ae8180f64
-- @replaces-md5: public.fn_wheel_plinko_release(uuid,uuid,boolean)=104d6d43b7f041c80111a4d3bca59a4d
-- @live-proof: to_regprocedure('public.fn_ca_promo_plinko_notice(uuid,text)') IS NOT NULL AND position('PLINKO_ONE_NOTICE_20261223' IN pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) > 0 AND position('PLINKO_ONE_NOTICE_20261223' IN pg_get_functiondef('public.fn_ca_promo_profit_earned_notice()'::regprocedure)) > 0 AND position('PLINKO_ONE_NOTICE_20261223' IN pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0 AND position('PLINKO_ONE_NOTICE_20261223' IN pg_get_functiondef('public.fn_wheel_plinko_release(uuid,uuid,boolean)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) IS DISTINCT FROM '0c7e154268bd3f99d82710d839b5d26f' THEN
    RAISE EXCEPTION 'plinko-one-notice-20261223: pre-image drift on fn_ca_promo_grant_notice';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_profit_earned_notice()'::regprocedure)) IS DISTINCT FROM 'a80ec5aa7abfa0d799328738350a4e7b' THEN
    RAISE EXCEPTION 'plinko-one-notice-20261223: pre-image drift on fn_ca_promo_profit_earned_notice';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) IS DISTINCT FROM 'ed1b344d95380dec96d1a56ae8180f64' THEN
    RAISE EXCEPTION 'plinko-one-notice-20261223: pre-image drift on fn_ca_promo_send_expiry_reminders';
  END IF;
  IF md5(pg_get_functiondef('public.fn_wheel_plinko_release(uuid,uuid,boolean)'::regprocedure)) IS DISTINCT FROM '104d6d43b7f041c80111a4d3bca59a4d' THEN
    RAISE EXCEPTION 'plinko-one-notice-20261223: pre-image drift on fn_wheel_plinko_release';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_ca_promo_plinko_award(p_ledger uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT split_part(l.idempotency_key,':',2)::uuid FROM public.chip_ledger l
  WHERE l.id=p_ledger AND l.category='plinko_prize' AND split_part(l.idempotency_key,':',1)='plinko-drop'
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_award(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_ca_promo_plinko_grants(p_award uuid)
 RETURNS SETOF public.ca_promo_play_through_grants
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A game has at most one hundred balls; every step is a unique-index lookup.
 SELECT g.* FROM generate_series(1,100) n
  JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
  JOIN public.ca_promo_play_through_grants g ON g.source_ref='chip_ledger:'||l.id::text
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_grants(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid,p_milestone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_plinko_sessions%ROWTYPE;amount numeric;fees numeric;amount_text text;title text;body text;link text;
BEGIN
 IF p_award IS NULL OR p_milestone IS NULL OR p_milestone NOT IN('received','unlocked') THEN
  RAISE EXCEPTION 'plinko_notice_needs_a_game_and_a_milestone' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award;
 -- The end of the game is the only moment that speaks for all of its balls.
 IF NOT FOUND OR NOT s.complete THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id
   AND COALESCE((to_jsonb(p)->>'is_horse')::boolean,false)=false) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications n WHERE n.user_id=s.user_id AND n.type='promo_play_through'
   AND n.data->>'plinko_award_id'=p_award::text AND n.data->>'milestone'=p_milestone) THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  SELECT COALESCE(sum(g.amount),0),COALESCE(sum(g.fee_target),0) INTO amount,fees FROM public.fn_ca_promo_plinko_grants(p_award) g;
 ELSE
  IF EXISTS(SELECT 1 FROM public.fn_ca_promo_plinko_grants(p_award) g WHERE g.closed_at IS NULL) THEN RETURN false; END IF;
  SELECT COALESCE(sum(m.principal_amount),0),COALESCE(sum(m.fee_target),0) INTO amount,fees
   FROM public.fn_ca_promo_plinko_grants(p_award) g
   JOIN public.ca_promo_notice_milestones m ON m.grant_id=g.id AND m.milestone='unlocked' AND m.notification_id IS NULL;
 END IF;
 IF amount<=0 THEN RETURN false; END IF;
 amount_text:=regexp_replace(trim(to_char(amount,'FM999999999999990.00')),'\.00$','');
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- Fees go through the balls in order, so the whole game is unlocked at the
  -- full total. A separate winnings number would only be true for one ball.
  body:='You Got '||amount_text||' Free Chips From Plinko. Pay '||regexp_replace(trim(to_char(fees,'FM999999999999990.00')),'\.00$','')
   ||' In Fees To Cash Them Out, Plus Anything You Win With Them.';
 ELSE
  title:='Your Free Chips Are Unlocked';
  body:=amount_text||' Free Chips From Plinko Are Now Unlocked.';
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_notice(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  -- A refund successor re-locks promo principal from a refunded entry;
  -- fn_ca_promo_emit_refund_notice already tells the member how much stays
  -- under play-through, so never send a misleading "Promo Chips Received" push.
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  -- One ball of a Plinko game. The game sends one notice when its last ball
  -- is released (fn_wheel_plinko_release), never one per ball.
  IF v_plinko IS NOT NULL THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
 ELSIF v_plinko IS NOT NULL AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason IS DISTINCT FROM 'override' THEN
  -- However the last ball ends, the game says once what was unlocked.
  IF NEW.close_reason='met' THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.fn_ca_promo_plinko_notice(v_plinko,'unlocked');
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='met' THEN
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target);
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='override' THEN
  -- Record actual manual release for the digest without inventing earned fees
  -- or sending the earned-completion push.
  INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
  VALUES(NEW.id,'manual_release',OLD.remaining,0,NEW.fee_target) ON CONFLICT DO NOTHING;
  PERFORM public.fn_ca_promo_notice_support_override(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_earned_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223: a Plinko ball's winnings are covered by its
 -- game's single notices. The earned milestone is still recorded.
 SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=NEW.grant_id;
 IF public.fn_ca_promo_plinko_award(g.source_ledger_id) IS NOT NULL THEN
  INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
  VALUES(g.id,'profit_unlocked',0,g.amount*2,g.amount*2) ON CONFLICT DO NOTHING;
  RETURN NULL;
 END IF;
 PERFORM public.fn_ca_promo_notice_profit_unlocked(NEW.grant_id,NEW.unlocked_at);
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_earned_notice()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PLINKO_ONE_NOTICE_20261223
  -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  v_plinko      uuid;
  v_amount      numeric;
  v_claimed     integer;
  r             record;
BEGIN
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
           g.source_ledger_id,
           g.expires_at,
           CASE
             WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
             ELSE '7d'
           END AS window_kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.expires_at > v_now
       AND g.expires_at <= v_now + interval '7 days'
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
       AND NOT EXISTS (
         SELECT 1
           FROM public.ca_promo_expiry_reminders rem
          WHERE rem.grant_id = g.id
            AND rem.window_kind = CASE
              WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
              ELSE '7d'
            END
       )
     ORDER BY g.expires_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    v_notif_id := gen_random_uuid();
    INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
    VALUES (r.grant_id, r.window_kind, v_notif_id)
    ON CONFLICT (grant_id, window_kind) DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;

    IF v_claimed > 0 THEN
      v_amount := r.remaining;
      v_plinko := public.fn_ca_promo_plinko_award(r.source_ledger_id);
      IF v_plinko IS NOT NULL THEN
        -- The other balls of the same game share this one reminder.
        SELECT v_amount + COALESCE(sum(b.remaining), 0) INTO v_amount
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0;
        INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
        SELECT b.id, r.window_kind, NULL
          FROM public.fn_ca_promo_plinko_grants(v_plinko) b
         WHERE b.id <> r.grant_id AND b.closed_at IS NULL AND b.remaining > 0
        ON CONFLICT (grant_id, window_kind) DO NOTHING;
      END IF;
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '24 Hours. Finish Paying The Fees To Keep Them.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
          || CASE WHEN v_plinko IS NULL THEN ' Free Chips Expire Within ' ELSE ' Free Chips From Plinko Start To Expire Within ' END
          || '7 Days. Finish Paying The Fees To Keep Them.';
      END IF;

      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (
        v_notif_id,
        r.user_id,
        'promo_play_through',
        v_title,
        v_body,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        '/hub/club-arena/wallet?club=' || r.club_id::text,
        jsonb_build_object(
          'club_id', r.club_id,
          'grant_id', r.grant_id,
          'milestone', 'expiry_' || r.window_kind,
          'principal', v_amount,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_wheel_plinko_release(p_award_id uuid, p_request_id uuid, p_all boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.wheel_plinko_sessions; prior public.wheel_plinko_releases; a public.wheel_bonus_awards;
 target integer; total integer; amount numeric; result jsonb; pending public.wheel_midway_prize_claims; reason text;
BEGIN
 IF auth.uid() IS NULL OR p_request_id IS NULL OR p_all IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Choose A Drop'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text,94615));
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award_id AND user_id=auth.uid() FOR UPDATE;
 IF s.sealed_result IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Start This Plinko Award First'); END IF;
 SELECT * INTO prior FROM public.wheel_plinko_releases WHERE award_id=p_award_id AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.drop_all<>p_all THEN RETURN jsonb_build_object('ok',false,'error','This Request Selected Different Drops'); END IF;
  RETURN prior.receipt;
 END IF;
 IF s.complete THEN RETURN public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',0); END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break'); END IF;
 SELECT * INTO STRICT a FROM public.wheel_bonus_awards WHERE id=p_award_id;
 SELECT * INTO pending FROM public.wheel_midway_prize_claims
   WHERE prize_key IN ('plinko-drop:'||p_award_id||':'||(s.released_count+1),
     'plinko-drop:'||p_award_id||':'||jsonb_array_length(s.sealed_result->'drops')) AND paid_at IS NULL;
 IF FOUND THEN
   IF p_all IS DISTINCT FROM (pending.decision->>'all')::boolean THEN
     RETURN jsonb_build_object('ok',false,'pending_prize',true,'paid',false,'prize_chips',pending.amount,
       'error',CASE WHEN (pending.decision->>'all')::boolean THEN 'Choose Drop All To Retry Your Reserved Prize'
                    ELSE 'Choose Drop One To Retry Your Reserved Prize' END);
   END IF;
 END IF;
 total:=jsonb_array_length(s.sealed_result->'drops');
 target:=CASE WHEN p_all THEN total ELSE s.released_count+1 END;
 -- The final release also posts any batch-wide guarantee uplift exactly once.
 IF target=total THEN amount:=(s.sealed_result->>'payout_chips')::numeric-s.released_chips;
 ELSE SELECT (s.sealed_result->'drops'->s.released_count->>'payout_chips')::numeric INTO amount; END IF;
 IF amount>0 THEN
  -- Games admit and settle with the pool locked before any paying wallet.
  PERFORM 1 FROM public.diamond_game_pools WHERE host_id=a.host_id AND game='plinko' FOR UPDATE;
  BEGIN
  PERFORM public.fn_diamond_game_pay_chips('plinko_prize',a.host_id,a.host_kind,s.club_id,s.user_id,amount,
    'plinko-drop:'||p_award_id||':'||target,'Diamond Spins Plinko Drop',jsonb_build_object('bonus_id',s.sealed_result->>'id','from_drop',s.released_count+1,'to_drop',target));
  EXCEPTION WHEN SQLSTATE 'PMW01' THEN
    GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
    RETURN public.fn_midway_prize_wait(reason,jsonb_build_object('request',p_request_id,'all',p_all));
  END;
  UPDATE public.diamond_game_pools SET chips_paid=chips_paid+amount,reserved_chips=reserved_chips-amount,updated_at=now() WHERE host_id=a.host_id AND game='plinko';
 END IF;
 UPDATE public.wheel_plinko_sessions SET released_count=target,released_chips=released_chips+amount,complete=(target=total) WHERE award_id=p_award_id;
 -- PLINKO_ONE_NOTICE_20261223: the last ball ends the game, however it was dropped.
 IF target=total THEN PERFORM public.fn_ca_promo_plinko_notice(p_award_id,'received'); END IF;
 result:=public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',amount);
 INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,p_request_id,p_all,result);
 IF pending.prize_key IS NOT NULL AND (pending.decision->>'request')::uuid<>p_request_id THEN
   INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,(pending.decision->>'request')::uuid,p_all,result);
 END IF;
 RETURN result;
END $function$;

REVOKE ALL ON FUNCTION public.fn_wheel_plinko_release(uuid,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_plinko_release(uuid,uuid,boolean) TO authenticated, service_role;

-- @probe-for: public.fn_ca_promo_plinko_notice
DO $probe$
BEGIN
  IF public.fn_ca_promo_plinko_notice(gen_random_uuid(),'received') THEN
    RAISE EXCEPTION 'plinko notice sent for an unknown game';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_send_expiry_reminders
DO $probe$
BEGIN
  IF public.fn_ca_promo_send_expiry_reminders(1) < 0 THEN
    RAISE EXCEPTION 'expiry reminders returned a negative count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_wheel_plinko_release
DO $probe$
BEGIN
  IF public.fn_wheel_plinko_release(gen_random_uuid(),gen_random_uuid(),true)->>'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a signed-out release was accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_grant_notice()', 'c646791f101c4f1679559f96ef9af438'),
    ('public.fn_ca_promo_profit_earned_notice()', 'f2f87ce0a709bf9d5f128b325d292c7a'),
    ('public.fn_ca_promo_send_expiry_reminders(integer)', '066e193debe80c127323ecbe3d0d883f'),
    ('public.fn_wheel_plinko_release(uuid,uuid,boolean)', '275fcca05f8fb601e30df632b094f97b')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'plinko-one-notice-20261223: post-image drift on %', r.sig;
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
