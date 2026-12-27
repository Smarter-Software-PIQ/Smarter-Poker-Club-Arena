-- PROMO CHIPS RECEIVED NOTICE USES SHORT PLAIN WORDS WITH REASON; STAFF/AGENTS EXCLUDED FROM REFERRAL PROMO CHIPS.
--
-- Owner direction (2026-12-26):
-- 1. "Promo Chips Received" notifications should simply state how many free chips were
--    received, why they were received, and that they were added to the wallet to play
--    with right now - removing all fee/playthrough/cashout-date copy from the received alert.
-- 2. Agents, super agents, sub agents, owners, co-owners, and admins do not receive promo
--    chips for referrals (their referrals are added to their downline only). Platform admins
--    (profiles.is_admin / profiles.role in admin, superadmin, god) are now also excluded by
--    smarter_private.midway_referral_is_player alongside all non-player club_members roles
--    and union owners.
--
-- No chips move in this file.
--
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=eab67fc19e839e8a22234e3f50cfb5fe
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=e4c9fc66779333bcc52b063d7347fea1
-- @replaces-md5: smarter_private.midway_referral_is_player(uuid)=c9269d7efef7ba0474d21de3ceac3e56
-- @replaces-md5: public.fn_growth_apply_play_grant(uuid,integer,text,text,uuid,text)=889df7dfcbace1332be939aa5fd22407
-- @live-proof: position('SHORT_RECEIVED_WORDS_20261226' in pg_get_functiondef('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)'::regprocedure)) > 0 AND position('SHORT_RECEIVED_REASON_20261226' in pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('PLAYERS_ONLY_REFERRALS_20261226' in pg_get_functiondef('smarter_private.midway_referral_is_player(uuid)'::regprocedure)) > 0 AND position('midway_referral_is_player' in pg_get_functiondef('public.fn_growth_apply_play_grant(uuid,integer,text,text,uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(
  p_milestone text,
  p_club uuid,
  p_user uuid,
  p_grants uuid[],
  p_from text,
  p_chips numeric,
  p_fees numeric
)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_from text := NULLIF(btrim(p_from), '');
BEGIN
  IF p_milestone = 'received' THEN
    -- SHORT_RECEIVED_WORDS_20261226: plain received notice with the reason and nothing else.
    RETURN 'You Received ' || trim_scale(p_chips)::text
      || CASE WHEN p_chips = 1 THEN ' Free Chip' ELSE ' Free Chips' END
      || COALESCE(' From ' || v_from, '') || '. '
      || CASE WHEN p_chips = 1
           THEN 'It Was Added To Your Wallet And You Can Play With It Right Now.'
           ELSE 'They Were Added To Your Wallet And You Can Play With Them Right Now.'
         END;
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    -- CASHIER_WORDS_20261226: the fees are paid; what comes next is the cashier's answer.
    RETURN 'You Paid The Fees On ' || trim_scale(p_chips)::text || CASE WHEN p_chips = 1 THEN ' Free Chip' ELSE ' Free Chips' END || COALESCE(' From ' || v_from, '') || '.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Can Be Cashed Out After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END
      || smarter_private.promo_cashout_next_words(p_club, p_user);
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(
  p_grant uuid,
  p_milestone text,
  p_principal numeric,
  p_progress numeric,
  p_target numeric
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g public.ca_promo_play_through_grants%ROWTYPE;
  n uuid := gen_random_uuid();
  title text;
  body text;
  v_campaign_from text := NULLIF(current_setting('app.promo_campaign_title', true), '');
  v_from text := v_campaign_from;
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222 / SHORT_RECEIVED_REASON_20261226
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 -- NOBODY_TO_TELL_20261226: with no one to send it to, the message is not written. Writing it asks what the
 -- player ever bought, which reads a Horse's whole chip history: 0.9 to 6.3 s, inside the charge that closed the promo.
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- A promo engine claim names its campaign here, so the player gets one notice
  -- for it: promo_campaign_pay sets the title for its own transfer and reads
  -- app.promo_campaign_told back to know that this one was sent.
  IF n IS NOT NULL THEN
   IF v_from IS NULL THEN
    v_from := CASE g.source_kind
      WHEN 'promo_ticket_prize' THEN 'A Tournament Prize'
      WHEN 'agent_promo' THEN 'Your Agent'
      WHEN 'club_promo' THEN 'Your Club'
      WHEN 'leaderboard_prize' THEN 'The Leaderboard'
      WHEN 'bounty_prize' THEN 'A Bounty Prize'
      WHEN 'wheel_prize' THEN 'Diamond Spins'
      WHEN 'choice_prize' THEN 'Diamond Games'
      WHEN 'plinko_prize' THEN 'Plinko'
      ELSE 'A Club Promotion'
    END;
   END IF;
   body:=smarter_private.promo_rule_words('received',g.club_id,g.user_id,ARRAY[g.id],v_from,p_principal,p_target);
  END IF;
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='The Fees On Your Free Chips Are Paid';
  IF n IS NOT NULL THEN body:=smarter_private.promo_rule_words('unlocked',g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,NULL); END IF;
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Almost There: Cash Out Your Free Chips' ELSE 'Halfway There: Cash Out Your Free Chips' END;
  -- p_target less p_progress is what the whole bill still lacks, whichever lot this is.
  IF n IS NOT NULL THEN body:=smarter_private.promo_rule_words(p_milestone,g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,GREATEST(p_target-p_progress,0)); END IF;
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 IF p_milestone='received' AND v_campaign_from IS NOT NULL THEN PERFORM set_config('app.promo_campaign_told','1',true); END IF;
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_is_player(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- PLAYERS_ONLY_REFERRALS_20261226: agents, super agents, sub agents, owners, co-owners, and admins
  -- do not receive promo chips for referrals; their referrals join their downline only.
  SELECT NOT EXISTS (SELECT 1 FROM public.club_members m JOIN public.union_clubs uc ON uc.club_id = m.club_id
           WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND m.user_id = p_user_id
             AND m.status IN ('active', 'approved') AND COALESCE(m.role, 'player') <> 'player')
     AND NOT EXISTS (SELECT 1 FROM public.unions u
           WHERE u.id = 'fade0000-0000-0000-0000-000000000001' AND u.owner_id = p_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.profiles p
           WHERE p.id = p_user_id
             AND (COALESCE(p.is_admin, false) OR lower(COALESCE(p.role, '')) IN ('admin', 'superadmin', 'god')))
$function$;

REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_is_player(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_growth_apply_play_grant(p_user uuid, p_amount integer, p_source text, p_idempotency_key text, p_counterparty uuid, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.growth_play_chip_grants%ROWTYPE;
  v_op uuid;
  v_res jsonb;
  v_try integer := 0;
  v_err text;
  v_state text;
BEGIN
  IF p_user IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000
     OR p_source IS NULL OR p_source NOT IN ('arena_referral_referrer', 'arena_referral_referee')
     OR p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid');
  END IF;

  -- PLAYERS_ONLY_REFERRALS_20261226: agents, super agents, sub agents, owners, co-owners, and admins
  -- never receive promo chips for referrals; their referrals join their downline only.
  IF p_source = 'arena_referral_referrer' AND NOT smarter_private.midway_referral_is_player(p_user) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'players_only', 'status', 'ineligible');
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before growth-grant and fn_promo_disburse.
  PERFORM 1 FROM public.profiles p WHERE p.id = p_user FOR NO KEY UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('growth-grant:' || p_idempotency_key));

  INSERT INTO public.growth_play_chip_grants
    (user_id, amount, source, idempotency_key, counterparty_user_id, note, status)
  VALUES
    (p_user, p_amount, p_source, p_idempotency_key, p_counterparty, p_note, 'pending')
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_row
    FROM public.growth_play_chip_grants
   WHERE idempotency_key = p_idempotency_key
   FOR UPDATE;

  IF v_row.status = 'posted' THEN
    RETURN jsonb_build_object(
      'granted', false, 'duplicate', true,
      'amount', v_row.amount, 'source', v_row.source, 'status', 'posted'
    );
  END IF;

  v_op := md5('growth:' || p_idempotency_key)::uuid;
  LOOP
    v_try := v_try + 1;
    BEGIN
      v_res := public.fn_promo_disburse(
        'union',
        'fade0000-0000-0000-0000-000000000001'::uuid,
        'player',
        p_user,
        p_amount,
        COALESCE(p_note, 'Play chip grant'),
        NULL,
        v_op
      );
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      UPDATE public.growth_play_chip_grants
         SET status = 'pending_club', error = left(v_err, 400)
       WHERE idempotency_key = p_idempotency_key;
      RETURN jsonb_build_object('granted', false, 'pending', true, 'reason', left(v_err, 400), 'status', 'pending_club');
    END;
  END LOOP;

  IF COALESCE((v_res ->> 'success')::boolean, false) THEN
    UPDATE public.growth_play_chip_grants
       SET status = 'posted', posted_at = now(), op_id = v_op, error = NULL
     WHERE idempotency_key = p_idempotency_key;
    RETURN jsonb_build_object(
      'granted', true, 'duplicate', false,
      'amount', p_amount, 'source', p_source, 'status', 'posted'
    );
  END IF;

  UPDATE public.growth_play_chip_grants
     SET status = 'pending_club',
         error = COALESCE(v_res ->> 'error', 'not_in_club'),
         op_id = v_op
   WHERE idempotency_key = p_idempotency_key;
  RETURN jsonb_build_object(
    'granted', false, 'pending', true, 'duplicate', false,
    'reason', COALESCE(v_res ->> 'error', 'not_in_club'),
    'status', 'pending_club', 'amount', p_amount, 'source', p_source
  );
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
  IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
    RAISE;
  END IF;
  UPDATE public.growth_play_chip_grants
     SET status = 'pending_club', error = left(v_err, 400)
   WHERE idempotency_key = p_idempotency_key;
  RETURN jsonb_build_object('granted', false, 'pending', true, 'reason', left(v_err, 400), 'status', 'pending_club');
END
$function$;

REVOKE ALL ON FUNCTION public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text) TO service_role;

-- @probe-for: smarter_private.promo_rule_words
DO $probe$
BEGIN
  BEGIN
    IF smarter_private.promo_rule_words('received', '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, ARRAY[]::uuid[], 'Your Referral Of Sam', 10, 40)
         IS DISTINCT FROM 'You Received 10 Free Chips From Your Referral Of Sam. They Were Added To Your Wallet And You Can Play With Them Right Now.'
       OR smarter_private.promo_rule_words('received', '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, ARRAY[]::uuid[], 'Plinko', 1, 4)
         IS DISTINCT FROM 'You Received 1 Free Chip From Plinko. It Was Added To Your Wallet And You Can Play With It Right Now.' THEN
      RAISE EXCEPTION 'promo_rule_words received copy probe failed';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

-- @probe-for: smarter_private.midway_referral_is_player
DO $probe$
BEGIN
  BEGIN
    IF smarter_private.midway_referral_is_player('00000000-0000-0000-0000-000000000000'::uuid) IS NOT TRUE THEN
      RAISE EXCEPTION 'midway_referral_is_player unknown user probe failed';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

-- @probe-exempt: public.fn_ca_promo_emit_notice writes real notices; tests/promo-received-notice-short-and-staff-excluded.law.test.ts plays it
-- @probe-exempt: public.fn_growth_apply_play_grant writes growth_play_chip_grants; tests/promo-received-notice-short-and-staff-excluded.law.test.ts plays it
COMMIT;
