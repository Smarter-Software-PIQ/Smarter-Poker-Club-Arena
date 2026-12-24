-- The four live bodies 20261223012628 replaces, read on production December 22, 2026.
-- Its pre-image hashes are checked against these.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_OP='INSERT' THEN
  -- A refund successor re-locks promo principal from a refunded entry;
  -- fn_ca_promo_emit_refund_notice already tells the member how much stays
  -- under play-through, so never send a misleading "Promo Chips Received" push.
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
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
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_earned_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.fn_ca_promo_notice_profit_unlocked(NEW.grant_id,NEW.unlocked_at);
 RETURN NULL;
END $function$
;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  v_now         timestamptz := clock_timestamp();
  v_sent        integer := 0;
  v_limit       integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_notif_id    uuid;
  v_title       text;
  v_body        text;
  r             record;
BEGIN
  FOR r IN
    SELECT g.id AS grant_id,
           g.club_id,
           g.user_id,
           g.remaining,
           g.fee_target,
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

    IF FOUND THEN
      IF r.window_kind = '24h' THEN
        v_title := 'Promo Chips Expiring Within 24 Hours';
        v_body := regexp_replace(trim(to_char(r.remaining, 'FM999999999999990.00')), '\.00$', '')
          || ' Free Chips Expire Within 24 Hours. Finish Paying The Fees To Keep Them.';
      ELSE
        v_title := 'Promo Chips Expiring Within 7 Days';
        v_body := regexp_replace(trim(to_char(r.remaining, 'FM999999999999990.00')), '\.00$', '')
          || ' Free Chips Expire Within 7 Days. Finish Paying The Fees To Keep Them.';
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
          'principal', r.remaining,
          'fee_target', r.fee_target,
          'expires_at', r.expires_at
        )
      );
      v_sent := v_sent + 1;
    END IF;
  END LOOP;

  RETURN v_sent;
END;
$function$
;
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
 result:=public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',amount);
 INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,p_request_id,p_all,result);
 IF pending.prize_key IS NOT NULL AND (pending.decision->>'request')::uuid<>p_request_id THEN
   INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,(pending.decision->>'request')::uuid,p_all,result);
 END IF;
 RETURN result;
END $function$
;
