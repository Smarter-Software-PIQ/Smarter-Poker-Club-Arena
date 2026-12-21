-- Keep the original result under its own operation ID, including a refusal.
-- Only an explicit negative answer can be recorded. Exceptions still roll back.
-- @live-proof: (SELECT md5(prosrc)='f88115f75b9e70673cc9f432b7861ae6' FROM pg_proc WHERE oid='public.fn_cashier_exact_intent_finish(uuid,jsonb)'::regprocedure)
-- @live-proof: (SELECT md5(prosrc)='796adfe7dd3e66666c072d3d1923a89c' FROM pg_proc WHERE oid='public.fn_cashier_operation_intent_guard()'::regprocedure)
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid)'::regprocedure)) = '497b942e39b5a63a0fbba70459a2e0bd'
-- @live-proof: (SELECT md5(prosrc)='78be106b6b447eb561a9783b9efb7b70' AND NOT has_function_privilege('authenticated',oid,'EXECUTE') AND NOT has_function_privilege('anon',oid,'EXECUTE') AND NOT has_function_privilege('service_role',oid,'EXECUTE') FROM pg_proc WHERE oid='public.fn_cashier_refuse_send(uuid,uuid,jsonb)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Private, invoked from the exact-intent gate's transaction or by the
-- qualified upgrade below. No money RPC, actor impersonation or wallet edit.
CREATE FUNCTION public.fn_cashier_refuse_send(p_operation uuid, p_actor uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  held public.cashier_rpc_operation_intents%ROWTYPE;
  refusal jsonb;
BEGIN
  IF p_actor IS NULL OR p_operation IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object'
     OR p_result->'success' IS DISTINCT FROM 'false'::jsonb OR p_result->>'transaction_id' IS NOT NULL
     OR (p_result->>'op_id' IS NOT NULL AND p_result->>'op_id' <> p_operation::text) THEN
    RAISE EXCEPTION 'Invalid cashier refusal' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation, 0));
  SELECT * INTO held FROM public.cashier_rpc_operation_intents
    WHERE operation_id=p_operation AND actor_user_id=p_actor FOR UPDATE;
  IF NOT FOUND OR held.action NOT IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                                       'club_bank_send','club_promo_send')
     OR held.receipt IS NOT NULL OR held.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cashier send is not open' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_transactions WHERE metadata->>'op_id'=p_operation::text)
     OR EXISTS (SELECT 1 FROM public.chip_requests WHERE op_id=p_operation)
     OR EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key IN (
          'agent_send:'||p_operation, 'promo_send:'||p_operation, 'cashier_player_send:'||p_operation,
          'club_bank_send:'||p_operation, 'club_promo_send:'||p_operation, p_operation::text)) THEN
    RAISE EXCEPTION 'Cashier send has conflicting evidence' USING ERRCODE='23514';
  END IF;
  refusal := p_result || jsonb_build_object('op_id',p_operation,'refused',true,'closed_without_send',true);
  UPDATE public.cashier_rpc_operation_intents
     SET receipt=refusal, completed_at=clock_timestamp()
   WHERE operation_id=p_operation AND actor_user_id=p_actor AND receipt IS NULL AND completed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashier send changed during refusal'; END IF;
  RETURN refusal;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_refuse_send(uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  is_send boolean;
BEGIN
  SELECT action IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                    'club_bank_send','club_promo_send') INTO is_send
    FROM public.cashier_rpc_operation_intents WHERE operation_id=p_operation;
  IF is_send AND p_receipt->'success' IS DISTINCT FROM 'true'::jsonb THEN
    -- Invalid or missing responses raise and unwind the transaction.
    RETURN public.fn_cashier_refuse_send(p_operation,auth.uid(),p_receipt);
  END IF;
  -- Leave non-send workflows (including queued claims) on their own lifecycle.
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt=p_receipt, completed_at=clock_timestamp()
     WHERE operation_id=p_operation AND actor_user_id=auth.uid()
       AND (NOT is_send OR (receipt IS NULL AND completed_at IS NULL));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cashier_operation_owner_changed_or_closed' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN p_receipt;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_exact_intent_finish(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.fn_cashier_operation_intent_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_operation uuid;
  v_owner uuid;
  v_action text;
  v_expected_type text;
  v_terminal boolean;
BEGIN
  IF NEW.metadata ->> 'op_id' IS NULL THEN RETURN NEW; END IF;
  BEGIN
    v_operation := (NEW.metadata ->> 'op_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NEW;
  END;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'cashier-exact-intent:' || v_operation, 0));
  SELECT actor_user_id, action, receipt IS NOT NULL OR completed_at IS NOT NULL
    INTO v_owner, v_action, v_terminal
    FROM public.cashier_rpc_operation_intents
   WHERE operation_id = v_operation;
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- A normal submit hits the replay gate first. Also fence a late direct
  -- insert by the same owner with the correct transaction type.
  IF v_terminal AND v_action IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                                  'club_bank_send','club_promo_send') THEN
    RAISE EXCEPTION 'cashier_send_already_final' USING ERRCODE='23505';
  END IF;
  v_expected_type := CASE v_action
    WHEN 'club_bank_send' THEN 'club_bank_send'
    WHEN 'club_bank_claim' THEN 'club_bank_claim'
    WHEN 'club_bank_reversal' THEN 'club_bank_reversal'
    WHEN 'admin_removal' THEN 'admin_removal'
    WHEN 'promo_wallet_send' THEN 'promo_wallet_send'
    WHEN 'club_promo_send' THEN 'club_promo_send'
    WHEN 'agent_wallet_send' THEN 'agent_wallet_send'
    WHEN 'cashier_player_send' THEN 'peer_transfer'
    WHEN 'agent_wallet_claim_back' THEN 'agent_wallet_claim_back'
  END;
  IF v_owner IS DISTINCT FROM auth.uid()
     OR v_expected_type IS NULL
     OR NEW.transaction_type IS DISTINCT FROM v_expected_type THEN
    RAISE EXCEPTION 'cashier_retry_key_reused_across_actions' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_operation_intent_guard()
  FROM PUBLIC,anon,authenticated,service_role;

-- This writer owns its validations inline. Route every post-reservation
-- refusal through the same finish path as the four retained send cores.
CREATE OR REPLACE FUNCTION public.fn_cashier_player_wallet_send(
  p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE actor uuid:=auth.uid(); actor_role text; target_role text; gate jsonb; result jsonb; before_balance numeric; after_balance numeric; target_after numeric; agent_id uuid; tx uuid; context jsonb; setting text; limit_time timestamptz; promo_sent numeric; promo_rem numeric; agent_cap jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 gate:=public.fn_cashier_exact_intent_begin('cashier_player_send',p_club_id,p_op_id,jsonb_build_object('actor',actor,'club',p_club_id,'action','cashier_player_send','target',p_to_user_id,'amount',p_amount,'destination',p_destination,'reason',p_reason));
 IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
 IF p_club_id IS NULL OR p_to_user_id IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_amount>1e9 OR p_amount<>round(p_amount,2) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Enter A Valid Send Amount And Recipient')); END IF;
 IF p_destination IS NULL OR p_destination NOT IN ('player_wallet','agent_wallet','promo_wallet') THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Unknown Destination Wallet')); END IF;
 IF actor=p_to_user_id AND p_destination='player_wallet' THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Choose A Different Wallet')); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 PERFORM 1 FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 PERFORM 1 FROM public.club_members WHERE club_id=p_club_id AND user_id IN (actor,p_to_user_id) ORDER BY user_id FOR UPDATE;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','super_agent','agent','sub_agent') THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Your Cashier Authority Is No Longer Active')); END IF;
 IF actor<>p_to_user_id AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,p_to_user_id) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','That Member Is Not In Your Downline')); END IF;
 SELECT role INTO target_role FROM public.club_members WHERE club_id=p_club_id AND user_id=p_to_user_id AND coalesce(status,'active') IN ('active','approved');
 IF target_role IS NULL THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Recipient Is Not An Active Member Of This Club')); END IF;
 IF (p_destination='player_wallet' AND target_role='admin') OR (p_destination<>'player_wallet' AND target_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent')) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Recipient Does Not Hold That Wallet')); END IF;
 limit_time:=clock_timestamp();
 IF p_destination='promo_wallet' AND actor<>p_to_user_id AND actor_role IN ('super_agent','agent','sub_agent') THEN
  IF current_setting('transaction_isolation')<>'read committed' THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Promo Sends Require A Fresh Read Committed Transaction','error_code','promo_limit_snapshot'));
  END IF;
  promo_sent:=public.fn_ca_agent_promo_downline_sent_7d(p_club_id,p_to_user_id,limit_time);
  promo_rem:=greatest(0::numeric,50::numeric-promo_sent);
  IF p_amount>promo_rem THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error',format('Promo Limit: This Downline Can Receive Only 50 Chips From All Agents Combined In Any 7 Days. %s Chips Remain.',promo_rem),'error_code','promo_downline_seven_day_limit','limit_chips',50,'window_hours',168,'sent_last_7_days',promo_sent,'remaining_chips',promo_rem));
  END IF;
  agent_cap:=public.fn_ca_agent_promo_daily_allowance(p_club_id,actor,limit_time);
  IF p_amount>(agent_cap->>'remaining_chips')::numeric THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error',format('Promo Limit: An Agent Can Send Only %s Promo Chips In Any 24 Hours. %s Chips Remain.',agent_cap->>'limit_chips',agent_cap->>'remaining_chips'),'error_code','promo_agent_daily_limit','limit_chips',(agent_cap->>'limit_chips')::numeric,'window_hours',24,'sent_last_24_hours',(agent_cap->>'sent_last_24_hours')::numeric,'remaining_chips',(agent_cap->>'remaining_chips')::numeric));
  END IF;
 END IF;
 SELECT coalesce(chip_balance,0) INTO before_balance FROM public.club_members WHERE club_id=p_club_id AND user_id=actor;
 IF before_balance IS NULL OR before_balance<p_amount THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Insufficient Player Wallet Balance')); END IF;
 SELECT jsonb_object_agg(k,coalesce(current_setting(k,true),'')) INTO context FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label','app.ledger_correlation','app.ledger_idempotency_key','app.ledger_autoskip_agents','app.ledger_autoskip_club_members','app.ledger_tournament','app.ledger_settlement']) settings(k);
 PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_settlement','',true);
 PERFORM public.fn_ca_declare_ledger('transfer','player_wallet',actor,NULL,'cashier_player_send:'||p_op_id::text,ARRAY['club_members','agents']);
 PERFORM set_config('app.ledger_correlation',p_op_id::text,true);
 UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)-p_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=actor RETURNING chip_balance INTO after_balance;
 IF p_destination='player_wallet' THEN
  UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)+p_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=p_to_user_id RETURNING chip_balance INTO target_after;
 ELSE
  agent_id:=public.fn_ensure_agent_row(p_club_id,p_to_user_id,target_role);
  IF p_destination='agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)+p_amount,updated_at=now() WHERE id=agent_id RETURNING agent_wallet_balance INTO target_after;
  ELSE UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)+p_amount,updated_at=now() WHERE id=agent_id RETURNING promo_wallet_balance INTO target_after; END IF;
 END IF;
 IF target_after IS NULL THEN RAISE EXCEPTION 'Recipient Credit Landed Nowhere'; END IF;
 PERFORM set_config('app.ledger_idempotency_key','',true);
 IF NOT public.fn_ca_post_leg('transfer','player_wallet',actor,p_destination,p_to_user_id,p_amount,p_club_id,'cashier_player_send:'||p_op_id::text,'Cashier Send From Player Wallet') THEN RAISE EXCEPTION 'The Transfer Journal Was Not Written'; END IF;
 FOR setting IN SELECT jsonb_object_keys(context) LOOP PERFORM set_config(setting,context->>setting,true); END LOOP;
 INSERT INTO public.chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,notes,metadata,balance_after,created_at) VALUES(p_club_id,actor,p_to_user_id,p_amount,'peer_transfer',coalesce(p_reason,'Cashier Send Out'),jsonb_build_object('op_id',p_op_id,'source','player_wallet','destination',p_destination,'actor_role',actor_role,'player_wallet_after',after_balance,'recipient_balance_after',target_after),after_balance,limit_time) RETURNING id INTO tx;
 result:=jsonb_build_object('success',true,'replayed',false,'transaction_id',tx,'amount',p_amount,'source','player_wallet','destination',p_destination,'player_wallet_after',after_balance,'recipient_balance_after',target_after);
 RETURN public.fn_cashier_exact_intent_finish(p_op_id,result);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid) TO authenticated,service_role;

-- @probe-for: public.fn_cashier_exact_intent_finish
DO $probe$
BEGIN
  IF public.fn_cashier_exact_intent_finish(NULL,'{"success":false}'::jsonb) IS DISTINCT FROM '{"success":false}'::jsonb THEN
    RAISE EXCEPTION 'unexpected non-send refusal';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_cashier_player_wallet_send
DO $probe$
BEGIN
  BEGIN
    IF public.fn_cashier_player_wallet_send(NULL,NULL,NULL,NULL,NULL,NULL)->'success'
         IS DISTINCT FROM 'false'::jsonb THEN RAISE EXCEPTION 'Unauthenticated send accepted'; END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Pre-existing committed attempts. Match the full immutable business intent
-- by its stored fingerprint as well as club and operation. A changed result,
-- partial set, busy key or competing payment rolls the entire transition back.
-- Empty schema rehearsals contain none of these attempts.
DO $legacy$
DECLARE
  item record;
  held public.cashier_rpc_operation_intents%ROWTYPE;
  matched integer := 0;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('4194c103-2153-41ba-940d-e2659e472134'::uuid,'d992e9f0b20ade803658a321038f236c'),
    ('b71f3693-eefb-4138-87e8-9c6fcf6bad6c'::uuid,'097fb13d1648b1822ba998fa2aba4fed'),
    ('1089098d-3194-4f4b-9f4d-851b19fd799c'::uuid,'af303d79d796fcd92048e1db217031b2'),
    ('98ff8132-41cc-41e9-914a-7bd2c4875b8b'::uuid,'da854ae0082c17b01fffd9ad948938ae'),
    ('3564281a-2004-4790-bf17-362cf8bc36f0'::uuid,'72e5f9f28cde0bfb6f2292bc436c63f5'),
    ('a65dc2f8-eda0-4759-bad4-c9083a1c6f8a'::uuid,'1bfff45c9b28ff77d77fd8541d50bf0d'),
    ('ca41d0f8-0061-4b37-bf87-afb6eff0c802'::uuid,'c336d92d8e5685de63b0469eca533162'),
    ('e4a70cfb-0622-4786-8665-6f4e8eba8e2f'::uuid,'d27f9bbf9178e5132adced71d4b2b148')
  ) AS audited(op, fingerprint) ORDER BY op
  LOOP
    IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || item.op,0)) THEN
      RAISE EXCEPTION 'Audited send still in use';
    END IF;
    SELECT * INTO held FROM public.cashier_rpc_operation_intents
      WHERE operation_id=item.op FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    IF held.club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
       OR held.intent_fingerprint IS DISTINCT FROM item.fingerprint
       OR held.action NOT IN ('agent_wallet_send','promo_wallet_send')
       OR held.action IS DISTINCT FROM held.operation_intent->>'action'
       OR held.actor_user_id::text IS DISTINCT FROM held.operation_intent->>'actor'
       OR held.club_id::text IS DISTINCT FROM held.operation_intent->>'club'
       OR EXISTS (SELECT 1 FROM public.accounting_cashier_events WHERE op_id=item.op) THEN
      RAISE EXCEPTION 'Audited send requires renewed review';
    END IF;
    PERFORM public.fn_cashier_refuse_send(item.op,held.actor_user_id,
      jsonb_build_object('success',false,'error','Original Send Refused. No Chips Were Sent',
                         'error_code','prior_send_refused'));
    matched := matched+1;
  END LOOP;
  IF matched NOT IN (0,8) THEN RAISE EXCEPTION 'Incomplete audited send set'; END IF;
END
$legacy$;
COMMIT;
