-- Kings Club rakeback promo hardening & full wiring (owner direction, December 28, 2026):
--   1. Notification wording: weekly_rakeback:* grants say "From Weekly Rakeback" and
--      referral_rakeback:* grants say "From Referral Rakeback" (instead of generic "Your Club").
--   2. Sub-1-chip noise control: weekly/referral rakeback promo grants under 1.00 chip
--      record their ca_promo_notice_milestones receipt without sending an extra bell/push,
--      while preserving 100% of 4x promo + 2x profit play-through custody.
--   3. Zero-leak watchdog: fn_ca_promo_untracked_leak_check now monitors Kings Club
--      weekly player rakeback (since 2026-12-28 08:40Z) and Kings Club referral/downline
--      player rakeback (since 2026-12-28 14:30Z) for any untracked grant.
--   4. Referral & downline rakeback: Kings Club 20% club referral rakeback and Monday
--      auto downline rakeback to non-agent human players (Horses and agents excluded)
--      are granted as promo chips under the same 4x promo + 2x profit play-through rules.
--   5. Daily digest breakdown: fn_ca_promo_daily_digest adds a dedicated rakeback_promo
--      summary per club (weekly vs. referral given/locked/count) alongside existing fields.
--
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=ed050a4a605ce7aba6f60be9f3b66812
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=8c8ad5750a46da341d5bb469ea2f7a78
-- @replaces-md5: public.fn_ca_promo_grant_notice()=87a402403b1588ce3a6e93e85dca784d
-- @replaces-md5: public.fn_ca_promo_untracked_leak_check(timestamp with time zone)=a31bf4e43f4078fb892f6b85bd7e0259
-- @replaces-md5: public.fn_ca_promo_daily_digest(date)=26549d5a5eee987af1b36ea49bed9be0
-- @live-proof: SELECT to_regprocedure('public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)') IS NOT NULL AND position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' in pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND position('Weekly Rakeback' in pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' in pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) > 0 AND position('kings_club_weekly_rakeback' in pg_get_functiondef('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)'::regprocedure)) > 0 AND position('rakeback_promo' in pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute') AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)', 'execute')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Dedicated PK-only helper for Kings Club 20% club referral & downline rakeback.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_referral_rakeback_grant(
  p_ledger_id uuid,
  p_club_id   uuid,
  p_user_id   uuid
)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- KINGS_CLUB_RAKEBACK_HARDENING_20261228
  c_kings_club_id constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid;
  v_settings      public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger        public.chip_ledger%ROWTYPE;
  v_now           timestamptz := clock_timestamp();
  v_grant_ref     text;
  v_gid           uuid;
  v_grant_amount  numeric := 0;
  v_cycle_start   timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  IF p_club_id IS DISTINCT FROM c_kings_club_id THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.club_id IS DISTINCT FROM c_kings_club_id
     OR v_ledger.from_type <> 'club_treasury'
     OR v_ledger.to_type <> 'player_wallet'
     OR v_ledger.to_entity_id IS DISTINCT FROM p_user_id
     OR v_ledger.category <> 'treasury_transfer'
     OR COALESCE(v_ledger.metadata ->> 'kind', '') NOT IN (
          'club_referral_downline_rakeback',
          'club_referral_rake_manual_claim',
          'club_referral_rake_monday_auto',
          'club_referral_rake_claim'
        )
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  -- Horses are exempt.
  IF EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = true
  ) THEN
    RETURN 0;
  END IF;

  -- Agents and club staff are excluded (players only).
  IF EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = c_kings_club_id
       AND a.user_id = p_user_id
       AND a.status = 'active'
  ) OR EXISTS (
    SELECT 1 FROM public.club_members m
     WHERE m.club_id = c_kings_club_id
       AND m.user_id = p_user_id
       AND m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
  ) THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'referral_rakeback:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  v_grant_amount := trunc(GREATEST(v_ledger.amount, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = c_kings_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = c_kings_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    c_kings_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'club_promo',
    v_grant_ref,
    v_ledger.id,
    'promo_wallet',
    c_kings_club_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    CASE WHEN v_settings.expiry_days IS NOT NULL
         THEN v_now + make_interval(days => v_settings.expiry_days)
         ELSE NULL END
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  RETURN v_grant_amount;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_record_referral_rakeback_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2. Hook Kings Club referral/downline rakeback into the chip_ledger promo custody trigger.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;

 IF NEW.from_type='player_wallet' AND NEW.to_type IN ('agent_wallet','promo_wallet')
    AND NEW.from_entity_id=NEW.to_entity_id AND EXISTS (
      SELECT FROM public.club_members m WHERE m.club_id=NEW.club_id AND m.user_id=NEW.from_entity_id
       AND m.role IN ('owner','co_owner','super_agent','agent','sub_agent') AND coalesce(m.status,'active') IN ('active','approved')) THEN
   DECLARE held numeric; available numeric;
   BEGIN
     SELECT m.chip_balance + NEW.amount INTO STRICT held FROM public.club_members m
      WHERE m.club_id=NEW.club_id AND m.user_id=NEW.from_entity_id;
     available := smarter_private.agent_transferable(NEW.club_id,NEW.from_entity_id,held,NEW.id);
     IF NEW.amount > available THEN
       RAISE EXCEPTION '% chips can be moved. % are promo chips that can''t be moved to another wallet.',
         round(available,2),round(held-available,2) USING ERRCODE='P0001', HINT='agent_transfer_promo';
     END IF;
   END;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
   -- Every tournament, spin, sit and go, rebuy and add-on charge passes here.
   IF NEW.from_type='player_wallet' THEN PERFORM public.fn_ca_promo_assert_entry_cap(NEW.club_id,uid,NEW.amount); END IF;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type='leaderboard_round' AND NEW.category='leaderboard_payout' THEN
  -- PROMO_HARDENING_20261221
  PERFORM public.fn_ca_promo_record_leaderboard_winnings_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 -- KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227
 IF NEW.to_type='player_wallet' AND NEW.category='rakeback'
    AND NEW.from_type IN('club_treasury','agent_wallet') THEN
  PERFORM public.fn_ca_promo_record_rakeback_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 -- KINGS_CLUB_RAKEBACK_HARDENING_20261228
 IF NEW.to_type='player_wallet' AND NEW.from_type='club_treasury'
    AND NEW.category='treasury_transfer'
    AND COALESCE(NEW.metadata->>'kind','') IN(
      'club_referral_downline_rakeback',
      'club_referral_rake_manual_claim',
      'club_referral_rake_monday_auto',
      'club_referral_rake_claim') THEN
  PERFORM public.fn_ca_promo_record_referral_rakeback_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 -- DEPOSIT_NOTICE_20261224: last, and a bad notice never fails the send it is about.
 IF NEW.to_type='player_wallet' AND NEW.category IN('agent_send','club_bank_send') AND NEW.from_entity_id IS DISTINCT FROM NEW.to_entity_id THEN
  PERFORM public.fn_ca_promo_deposit_notice(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;

-- 3. Clearer player notification wording for weekly & referral rakeback promo grants.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(
  p_grant     uuid,
  p_milestone text,
  p_principal numeric,
  p_progress  numeric,
  p_target    numeric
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
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222 / SHORT_RECEIVED_REASON_20261226 / KINGS_CLUB_RAKEBACK_HARDENING_20261228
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
    v_from := CASE
      WHEN COALESCE(g.source_ref, '') LIKE 'weekly_rakeback:%' THEN 'Weekly Rakeback'
      WHEN COALESCE(g.source_ref, '') LIKE 'referral_rakeback:%' THEN 'Referral Rakeback'
      ELSE CASE g.source_kind
        WHEN 'promo_ticket_prize' THEN 'A Tournament Prize'
        WHEN 'agent_promo' THEN 'Your Agent'
        WHEN 'club_promo' THEN 'Your Club'
        WHEN 'leaderboard_prize' THEN 'The Leaderboard'
        WHEN 'bounty_prize' THEN 'A Bounty Prize'
        WHEN 'wheel_prize' THEN 'Diamond Spins'
        WHEN 'choice_prize' THEN 'Diamond Games'
        WHEN 'plinko_prize' THEN 'Plinko'
        ELSE 'A Club Promotion'
      END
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

REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;

-- 4. Suppress extra received bell/push for sub-1-chip weekly/referral rakeback grants
--    while keeping the accounting milestone and full play-through custody intact.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223 / KINGS_CLUB_RAKEBACK_HARDENING_20261228
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  -- A refund successor re-locks promo principal from a refunded entry;
  -- fn_ca_promo_emit_refund_notice already tells the member how much stays
  -- under play-through, so never send a misleading "Promo Chips Received" push.
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  -- The game already showed a prize under one chip.
  IF COALESCE(NEW.source_ref,'') LIKE 'daily_prizes:%' THEN RETURN NULL; END IF;
  -- Tiny weekly/referral rakeback grants under 1 chip already have their rakeback
  -- credit notice; record the milestone without sending a second noisy push.
  IF NEW.amount < 1
     AND (COALESCE(NEW.source_ref,'') LIKE 'weekly_rakeback:%'
          OR COALESCE(NEW.source_ref,'') LIKE 'referral_rakeback:%') THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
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

REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC, anon, authenticated, service_role;

-- 5. Zero-leak watchdog coverage for Kings Club weekly & referral player rakeback.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(
  p_since timestamp with time zone DEFAULT (clock_timestamp() - '24:00:00'::interval)
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / KINGS_CLUB_RAKEBACK_HARDENING_20261228
  c_kings_club_id constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid;
  c_kingfish_id   constant uuid := '47965354-0e56-43ef-931c-ddaab82af765'::uuid;
  v_since         timestamptz := COALESCE(p_since, clock_timestamp() - interval '24 hours');
  v_leaks         jsonb := '[]'::jsonb;
  v_leak_count    integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH candidate_credits AS (
    SELECT l.id AS ledger_id,
           l.created_at,
           l.club_id,
           l.to_entity_id AS user_id,
           l.from_type,
           l.category,
           l.amount,
           CASE
             WHEN l.from_type = 'leaderboard_round' AND l.category = 'leaderboard_payout' THEN 'leaderboard_payout'
             WHEN l.from_type = 'prize_liability' AND l.category IN ('tournament_prize', 'bounty')
                  AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(l.from_entity_id, l.tournament_id))
               THEN 'freeroll_winnings'
             WHEN l.from_type = 'promo_wallet'
                  OR (l.from_type = 'union_wallet' AND l.from_label = 'union_wallets.promo_wallet')
               THEN 'direct_promo_wallet'
             WHEN l.club_id = c_kings_club_id
                  AND l.category = 'rakeback'
                  AND l.created_at >= '2026-12-28 08:40:00+00'::timestamptz
                  AND (l.from_type = 'club_treasury'
                       OR (l.from_type = 'agent_wallet' AND l.from_entity_id = c_kingfish_id))
                  AND NOT EXISTS (
                    SELECT 1 FROM public.profiles p
                     WHERE p.id = l.to_entity_id
                       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = true
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.agents a
                     WHERE a.club_id = c_kings_club_id AND a.user_id = l.to_entity_id AND a.status = 'active'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.club_members m
                     WHERE m.club_id = c_kings_club_id AND m.user_id = l.to_entity_id
                       AND m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
                  )
               THEN 'kings_club_weekly_rakeback'
             WHEN l.club_id = c_kings_club_id
                  AND l.from_type = 'club_treasury'
                  AND l.category = 'treasury_transfer'
                  AND l.created_at >= '2026-12-28 14:30:00+00'::timestamptz
                  AND COALESCE(l.metadata ->> 'kind', '') IN (
                        'club_referral_downline_rakeback',
                        'club_referral_rake_manual_claim',
                        'club_referral_rake_monday_auto',
                        'club_referral_rake_claim'
                      )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.profiles p
                     WHERE p.id = l.to_entity_id
                       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = true
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.agents a
                     WHERE a.club_id = c_kings_club_id AND a.user_id = l.to_entity_id AND a.status = 'active'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.club_members m
                     WHERE m.club_id = c_kings_club_id AND m.user_id = l.to_entity_id
                       AND m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
                  )
               THEN 'kings_club_referral_rakeback'
             ELSE NULL
           END AS leak_source
      FROM public.chip_ledger l
     WHERE l.created_at >= v_since
       AND l.to_type = 'player_wallet'
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND l.category NOT IN ('settlement', 'reversal', 'refund', 'tournament_refund', 'correction', 'adjustment')
  ),
  untracked AS (
    SELECT c.ledger_id, c.created_at, c.club_id, c.user_id, c.from_type, c.category, c.amount, c.leak_source
      FROM candidate_credits c
     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = c.ledger_id
       )
       AND NOT (
         c.leak_source = 'freeroll_winnings'
         AND (
           COALESCE((SELECT r.principal FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT w.returned FROM public.ca_promo_profit_event_winnings_receipts w WHERE w.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT i.principal FROM public.ca_promo_integrity_event_receipts i WHERE i.ledger_id = c.ledger_id), 0)
           - COALESCE((SELECT sum(o.amount) FROM public.ca_promo_profit_event_integrity_overlap_returns o WHERE o.ledger_id = c.ledger_id), 0)
         ) >= c.amount
       )
     ORDER BY c.created_at DESC, c.ledger_id DESC
     LIMIT 50
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
    INTO v_leak_count, v_leaks
    FROM untracked u;

  RETURN jsonb_build_object(
    'ok', (v_leak_count = 0),
    'since', v_since,
    'leak_count', v_leak_count,
    'leaks', v_leaks
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_untracked_leak_check(timestamp with time zone) TO service_role;

-- 6. Daily promo digest breakdown: adds rakeback_promo per club (weekly vs. referral).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_daily_digest(p_day date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- KINGS_CLUB_RAKEBACK_HARDENING_20261228
  day date:=COALESCE(p_day,(clock_timestamp() AT TIME ZONE 'America/Chicago')::date-1);
  lo timestamptz;hi timestamptz;rows jsonb;clubs jsonb;rb_promo jsonb;
BEGIN
 IF day>=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date OR day<(clock_timestamp() AT TIME ZONE 'America/Chicago')::date-366 THEN RAISE EXCEPTION 'promo_digest_requires_closed_day_within_year'; END IF;
 lo:=day::timestamp AT TIME ZONE 'America/Chicago';hi:=(day+1)::timestamp AT TIME ZONE 'America/Chicago';
 WITH grant_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,
   min(g.source_ledger_id::text)::uuid sample_ledger_id,
   sum(CASE WHEN g.granted_at>=lo AND g.granted_at<hi AND COALESCE(g.source_ref,'') NOT LIKE 'refund_successor:%' THEN g.amount ELSE 0 END) given,
   sum(CASE WHEN g.closed_at IS NULL THEN g.remaining ELSE 0 END) locked_now
  FROM public.ca_promo_play_through_grants g
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), unlocked_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(n.principal_amount,0)) unlocked
  FROM (SELECT grant_id,principal_amount FROM public.ca_promo_notice_milestones
         WHERE milestone IN('unlocked','manual_release') AND created_at>=lo AND created_at<hi
        UNION ALL
        SELECT u.grant_id,u.chips FROM public.ca_promo_unlock_receipts u
         WHERE u.step NOT IN ('final', 'winnings') AND u.unlocked_at>=lo AND u.unlocked_at<hi) n
  JOIN public.ca_promo_play_through_grants g ON g.id=n.grant_id
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), expired_agg AS (
  SELECT g.club_id,g.funded_from_type,g.funded_from_id,sum(COALESCE(r.amount,0)) expired
  FROM public.ca_promo_principal_return_receipts r
  JOIN public.ca_promo_play_through_grants g ON g.id=r.grant_id
  WHERE r.reason='expired' AND r.created_at>=lo AND r.created_at<hi
  GROUP BY g.club_id,g.funded_from_type,g.funded_from_id
 ), stats AS (
  SELECT ga.club_id,ga.funded_from_type,ga.funded_from_id,l.from_label funding_label,
   ga.given,ga.locked_now,COALESCE(u.unlocked,0) unlocked,COALESCE(e.expired,0) expired
  FROM grant_agg ga
  LEFT JOIN public.chip_ledger l ON l.id=ga.sample_ledger_id
  LEFT JOIN unlocked_agg u ON u.club_id=ga.club_id AND u.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND u.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
  LEFT JOIN expired_agg e ON e.club_id=ga.club_id AND e.funded_from_type IS NOT DISTINCT FROM ga.funded_from_type AND e.funded_from_id IS NOT DISTINCT FROM ga.funded_from_id
 ), flags AS (
  SELECT x.club_id,x.funded_from_type,x.funded_from_id,count(DISTINCT c.id) flagged
  FROM public.ca_promo_integrity_cases c JOIN public.ca_promo_integrity_source_grants x
   ON x.hand_id=c.hand_id AND x.club_id=c.source_club_id AND x.user_id=c.source_user_id
  WHERE c.created_at>=lo AND c.created_at<hi AND x.amount>0
  GROUP BY x.club_id,x.funded_from_type,x.funded_from_id
 ), combined AS (
  SELECT COALESCE(s.club_id,f.club_id) club_id,COALESCE(s.funded_from_type,f.funded_from_type) funded_from_type,
   COALESCE(s.funded_from_id,f.funded_from_id) funded_from_id,s.funding_label,
   COALESCE(s.given,0) given,COALESCE(s.locked_now,0) locked_now,
   COALESCE(s.unlocked,0) unlocked,COALESCE(s.expired,0) expired,COALESCE(f.flagged,0) flagged
  FROM stats s FULL JOIN flags f ON f.club_id=s.club_id
   AND f.funded_from_type IS NOT DISTINCT FROM s.funded_from_type
   AND f.funded_from_id IS NOT DISTINCT FROM s.funded_from_id
 ) SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.club_id,s.funded_from_type,s.funded_from_id),'[]') INTO rows FROM combined s;
 WITH totals AS (
  SELECT club_id,sum(given) given,sum(locked_now) locked_now,sum(unlocked) unlocked,sum(expired) expired
  FROM jsonb_to_recordset(rows) AS x(club_id uuid,given numeric,locked_now numeric,unlocked numeric,expired numeric)
  GROUP BY club_id
 ), keys AS (
  SELECT club_id FROM totals UNION SELECT source_club_id FROM public.ca_promo_integrity_cases WHERE created_at>=lo AND created_at<hi
 ) SELECT COALESCE(jsonb_agg(to_jsonb(c)),'[]') INTO clubs FROM(
  SELECT k.club_id,COALESCE(t.given,0) given,COALESCE(t.locked_now,0) locked_now,
   COALESCE(t.unlocked,0) unlocked,COALESCE(t.expired,0) expired,
   (SELECT count(*) FROM public.ca_promo_integrity_cases f WHERE f.source_club_id=k.club_id AND f.created_at>=lo AND f.created_at<hi) flagged
  FROM keys k LEFT JOIN totals t USING(club_id) ORDER BY k.club_id)c;
 SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.club_id), '[]'::jsonb)
   INTO rb_promo
   FROM (
     SELECT g.club_id,
            round(COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%' AND g.granted_at >= lo AND g.granted_at < hi), 0), 2) AS weekly_rakeback_given,
            round(COALESCE(sum(g.remaining) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%' AND g.closed_at IS NULL), 0), 2) AS weekly_rakeback_locked,
            count(*) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%' AND g.granted_at >= lo AND g.granted_at < hi)::integer AS weekly_rakeback_count,
            round(COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%' AND g.granted_at >= lo AND g.granted_at < hi), 0), 2) AS referral_rakeback_given,
            round(COALESCE(sum(g.remaining) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%' AND g.closed_at IS NULL), 0), 2) AS referral_rakeback_locked,
            count(*) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%' AND g.granted_at >= lo AND g.granted_at < hi)::integer AS referral_rakeback_count
       FROM public.ca_promo_play_through_grants g
      WHERE g.source_ref LIKE 'weekly_rakeback:%' OR g.source_ref LIKE 'referral_rakeback:%'
      GROUP BY g.club_id
   ) r;
 RETURN jsonb_build_object('day',day,'time_zone','America/Chicago','funding_owners',rows,'clubs',clubs,
  'rakeback_promo',rb_promo,
  'club_flags',(SELECT COALESCE(jsonb_agg(to_jsonb(f)),'[]') FROM
   (SELECT source_club_id club_id,count(*) flagged FROM public.ca_promo_integrity_cases
    WHERE created_at>=lo AND created_at<hi GROUP BY source_club_id)f),
  'basis','Original Grant Funding Owner; Locked Is Current Outstanding Principal; Agent Flags Use Exact Source Grant Losses');
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_daily_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_daily_digest(date) TO service_role;

-- @probe-for: public.fn_ca_promo_record_referral_rakeback_grant
DO $probe$
DECLARE v_res numeric;
BEGIN
  v_res := public.fn_ca_promo_record_referral_rakeback_grant(gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_referral_rakeback_grant non-kings probe unexpected: %', v_res;
  END IF;
  v_res := public.fn_ca_promo_record_referral_rakeback_grant(gen_random_uuid(), 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, gen_random_uuid());
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_referral_rakeback_grant missing-ledger probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_emit_notice
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_emit_notice(gen_random_uuid(), 'received', 10, 0, 40);
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_untracked_leak_check
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_untracked_leak_check(clock_timestamp());
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_daily_digest
DO $probe$
DECLARE v_digest jsonb;
BEGIN
  v_digest := public.fn_ca_promo_daily_digest((clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1);
  IF v_digest IS NULL OR NOT (v_digest ? 'rakeback_promo') THEN
    RAISE EXCEPTION 'fn_ca_promo_daily_digest probe missing rakeback_promo: %', v_digest;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postcheck$
BEGIN
  IF position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_record_referral_rakeback_grant(uuid,uuid,uuid)'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_untracked_leak_check(timestamp with time zone)'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_HARDENING_20261228' IN pg_get_functiondef('public.fn_ca_promo_daily_digest(date)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'kings-club-rakeback-hardening-20261228: post-check marker missing';
  END IF;
END $postcheck$;

COMMIT;
