-- Kings Club's original opt-in date and the December signup exclusion left
-- actual posted credits outside the cumulative gate. Preserve the ledger clock.
-- @bounded-backfill: at most 3500 closed grants from indexed Kings promo legs, 8s timeout, abort on unexpected inputs
-- @replaces-md5: public.fn_ca_promo_grant_notice()=44dba476b8165b47b52bac17fa9e0d24
-- @replaces-md5: public.fn_ca_promo_play_through_on_ledger()=a985e9039e163ade0fd8555719993a3f
-- @live-proof: position('kings_lifetime_credit' in pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants WHERE club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND close_reason='historical')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $check$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) IS DISTINCT FROM '44dba476b8165b47b52bac17fa9e0d24'
 OR md5(pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) IS DISTINCT FROM 'a985e9039e163ade0fd8555719993a3f' THEN
   RAISE EXCEPTION 'Kings promo producer pre-image drift';
 END IF;
END $check$;

-- Select the closed historical interval before taking any grant table lock.
-- Daily sub-chip prizes already have their own grant through the receipt.
CREATE TEMP TABLE kings_prior_credits ON COMMIT DROP AS
 SELECT l.id,l.club_id,l.to_entity_id AS user_id,l.amount,l.created_at,l.from_type,l.from_entity_id,
   CASE WHEN l.to_type='agent_wallet' THEN 'agent_promo'
        WHEN l.category='wheel_prize' THEN 'wheel_prize'
        WHEN l.category IN ('plinko_prize','crash_prize','crossing_prize','mines_prize') THEN 'other_promo'
        WHEN l.from_type='union_wallet' THEN 'union_promo' ELSE 'club_promo' END AS kind
 FROM public.chip_ledger l
 WHERE l.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND l.to_type IN ('player_wallet','agent_wallet')
   AND (l.from_type='promo_wallet' OR (l.from_type='union_wallet' AND l.from_label='union_wallets.promo_wallet'))
   AND l.category NOT IN ('settlement','reversal','refund','correction','adjustment')
   AND l.amount>0 AND COALESCE(l.status,'posted')='posted'
   AND l.created_at < '2026-12-18 00:00:00+00'
   AND l.id NOT IN (SELECT d.ledger_id FROM public.ca_promo_daily_prizes d WHERE d.ledger_id IS NOT NULL)
   AND l.id NOT IN (SELECT g.source_ledger_id FROM public.ca_promo_play_through_grants g WHERE g.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND g.source_ledger_id IS NOT NULL)
 LIMIT 3501;

DO $size$
BEGIN
 IF (SELECT count(*) FROM pg_temp.kings_prior_credits)>3500 THEN
   RAISE EXCEPTION 'Unexpected Kings promo history size';
 END IF;
END $size$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- kings_lifetime_credit: the challenge award also counts in Kings.
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF NEW.club_id <> 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  IF NEW.amount < 1 AND NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize') THEN
    PERFORM public.fn_ca_promo_add_daily_prize(NEW.id);
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_plinko uuid;
BEGIN
 -- PLINKO_ONE_NOTICE_20261223 / TOURNAMENT_EXIT_SUMMARY_20261227 / TOURNAMENT_EXIT_SUMMARY_V2_20261228
 IF TG_OP='INSERT' AND NEW.close_reason='historical' THEN RETURN NULL; END IF;
 v_plinko:=public.fn_ca_promo_plinko_award(NEW.source_ledger_id);
 IF TG_OP='INSERT' THEN
  IF COALESCE(NEW.source_ref,'') LIKE 'refund_successor:%' THEN RETURN NULL; END IF;
  IF COALESCE(NEW.source_ref,'') LIKE 'daily_prizes:%' THEN RETURN NULL; END IF;
  -- Event-custodied ticket/free-buy entries are not wallet credits, and freeroll/bounty
  -- winnings are summarized ONCE after the player exits the tournament.
  IF COALESCE(NEW.source_ref,'') LIKE 'free_buy_funding:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'freeroll_win:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'promo_ticket_redeem:%'
     OR COALESCE(NEW.source_ref,'') LIKE 'union_promo_ticket_redeem:%'
     OR COALESCE(NEW.source_kind,'') IN ('bounty_prize', 'promo_ticket_redeem') THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  IF v_plinko IS NOT NULL THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'received',NEW.amount,0,NEW.fee_target) ON CONFLICT DO NOTHING;
   RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'received',NEW.amount,0,NEW.fee_target);
 ELSIF v_plinko IS NOT NULL AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason IS DISTINCT FROM 'override' THEN
  IF NEW.close_reason='met' THEN
   INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
   VALUES(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target) ON CONFLICT DO NOTHING;
  END IF;
  PERFORM public.fn_ca_promo_plinko_notice(v_plinko,'unlocked');
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='met' THEN
  PERFORM public.fn_ca_promo_emit_notice(NEW.id,'unlocked',OLD.remaining,NEW.fee_target,NEW.fee_target);
 ELSIF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.close_reason='override' THEN
  INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target)
  VALUES(NEW.id,'manual_release',OLD.remaining,0,NEW.fee_target) ON CONFLICT DO NOTHING;
  PERFORM public.fn_ca_promo_notice_support_override(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_ledger() TO service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) IS DISTINCT FROM '826d4fe6b154d74200752ffc4ddcd0ed' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_play_through_on_ledger';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_grant_notice()'::regprocedure)) IS DISTINCT FROM 'c8738d2ddefbb9a06795ecdfd57b5ae3' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_grant_notice';
  END IF;
END $postimage$;

-- No fresh chips, notification, release, payout or fabricated custody.
ALTER TABLE public.ca_promo_play_through_grants
 DROP CONSTRAINT ca_promo_play_through_grants_close_reason_check,
 ADD CONSTRAINT ca_promo_play_through_grants_close_reason_check CHECK (
   close_reason IN ('met','expired','returned','override','spent','left_club')
   OR (close_reason='historical' AND remaining=0 AND closed_at IS NOT NULL
       AND source_ledger_id IS NOT NULL AND source_ref='chip_ledger:'||source_ledger_id::text
       AND club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid)) NOT VALID;
ALTER TABLE public.ca_promo_play_through_grants
 VALIDATE CONSTRAINT ca_promo_play_through_grants_close_reason_check;
INSERT INTO public.ca_promo_play_through_grants
 (club_id,user_id,amount,remaining,multiplier,source_kind,source_ref,source_ledger_id,
  funded_from_type,funded_from_id,cycle_started_at,granted_at,closed_at,close_reason)
 SELECT club_id,user_id,amount,0,4,kind,'chip_ledger:'||id::text,id,
        from_type,from_entity_id,created_at,created_at,transaction_timestamp(),'historical'
 FROM pg_temp.kings_prior_credits;
COMMIT;
