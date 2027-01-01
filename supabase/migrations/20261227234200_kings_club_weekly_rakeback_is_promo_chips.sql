-- Kings Club weekly player rakeback is granted as promo chips with existing
-- play-through rules (owner direction, December 27, 2026).
--
-- WHO: human players (not agents, sub-agents, super-agents, owners, co-owners,
-- or Horses) in KINGS CLUB (a41434bb-8d0c-400a-8f0d-e8b3d65afed4) whose weekly
-- rakeback is funded by Kings Club itself (from_type = 'club_treasury') or by
-- KingFish (from_type = 'agent_wallet' and from_entity_id = KingFish / owner).
-- Players under any other agent besides KingFish continue receiving normal,
-- unrestricted chips.
--
-- HOW: hooks the existing chip_ledger promo custody trigger
-- (public.fn_ca_promo_custody_on_ledger) via a dedicated PK-only helper
-- (public.fn_ca_promo_record_rakeback_grant), mirroring leaderboard winnings
-- without scanning fee history or modifying weekly Round 3 settlement proofs.
-- Uses existing play-through settings (4x promo + 2x profit) unchanged.
--
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=20914d44849996187baef918d0378f3a
-- @live-proof: SELECT to_regprocedure('public.fn_ca_promo_record_rakeback_grant(uuid,uuid,uuid)') IS NOT NULL AND position('KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227' in pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_record_rakeback_grant(uuid,uuid,uuid)', 'execute') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_record_rakeback_grant(uuid,uuid,uuid)', 'execute') AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_record_rakeback_grant(uuid,uuid,uuid)', 'execute')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_rakeback_grant(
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
  -- KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227
  c_kings_club_id constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid;
  c_kingfish_id   constant uuid := '47965354-0e56-43ef-931c-ddaab82af765'::uuid;
  v_settings      public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger        public.chip_ledger%ROWTYPE;
  v_club_owner_id uuid;
  v_now           timestamptz := clock_timestamp();
  v_grant_ref     text;
  v_gid           uuid;
  v_grant_amount  numeric := 0;
  v_cycle_start   timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  -- Strictly scoped to KINGS CLUB.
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
     OR v_ledger.to_type <> 'player_wallet'
     OR v_ledger.to_entity_id IS DISTINCT FROM p_user_id
     OR v_ledger.category <> 'rakeback'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  SELECT c.owner_id INTO v_club_owner_id
    FROM public.clubs c
   WHERE c.id = c_kings_club_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Only weekly rakeback funded by Kings Club itself or KingFish becomes promo
  -- chips. Players under any other agent receive normal unrestricted chips.
  IF NOT (
    v_ledger.from_type = 'club_treasury'
    OR (
      v_ledger.from_type = 'agent_wallet'
      AND v_ledger.from_entity_id IN (v_club_owner_id, c_kingfish_id)
    )
  ) THEN
    RETURN 0;
  END IF;

  -- Horses are exempt from this rule.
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

  v_grant_ref := 'weekly_rakeback:' || v_ledger.id::text;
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

REVOKE ALL ON FUNCTION public.fn_ca_promo_record_rakeback_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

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
 -- DEPOSIT_NOTICE_20261224: last, and a bad notice never fails the send it is about.
 IF NEW.to_type='player_wallet' AND NEW.category IN('agent_send','club_bank_send') AND NEW.from_entity_id IS DISTINCT FROM NEW.to_entity_id THEN
  PERFORM public.fn_ca_promo_deposit_notice(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_record_rakeback_grant
DO $probe$
DECLARE v_res numeric;
BEGIN
  v_res := public.fn_ca_promo_record_rakeback_grant(gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_rakeback_grant non-kings probe unexpected: %', v_res;
  END IF;
  v_res := public.fn_ca_promo_record_rakeback_grant(gen_random_uuid(), 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, gen_random_uuid());
  IF v_res IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_rakeback_grant missing-ledger probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postcheck$
BEGIN
  IF position('KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227' IN pg_get_functiondef('public.fn_ca_promo_record_rakeback_grant(uuid,uuid,uuid)'::regprocedure)) = 0
     OR position('KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'kings-club-rakeback-promo-20261227: post-check marker missing';
  END IF;
END $postcheck$;

COMMIT;
