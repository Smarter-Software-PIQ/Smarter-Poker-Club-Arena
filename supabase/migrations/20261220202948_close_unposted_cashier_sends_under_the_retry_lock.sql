-- A missing receipt is not proof of failure. Serialize a terminal refusal with
-- the actual send, retaining the operation UUID even after the journal retires.
-- @live-proof: has_function_privilege('authenticated','public.fn_cashier_browser_recovery_close_send(uuid,uuid,text,uuid,uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_cashier_browser_recovery_close_send(uuid,uuid,text,uuid,uuid,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_cashier_close_unposted_send(uuid,uuid,text,uuid,uuid,text)','EXECUTE') AND position('closed_without_send' in pg_get_functiondef('public.fn_cashier_browser_recovery_reserve(uuid,uuid,text,text,jsonb)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.fn_cashier_close_unposted_send(
  p_actor_id uuid, p_club_id uuid, p_kind text, p_identity uuid, p_operation_id uuid, p_reason text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  held public.cashier_browser_recoveries%ROWTYPE;
  intent jsonb;
BEGIN
  IF p_operation_id IS NULL OR p_reason IS NULL OR p_reason NOT IN ('57014','P0001','aged') THEN
    RETURN false;
  END IF;
  SELECT * INTO held FROM public.cashier_browser_recoveries
    WHERE actor_id=p_actor_id AND club_id=p_club_id AND kind=p_kind AND identity=p_identity
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR (p_reason='aged' AND held.created_at > now() - interval '30 minutes') THEN
    RETURN false;
  END IF;
  -- Never infer the state of a partial batch, a ticket, a claim or a reversal.
  IF p_kind='wallet' THEN
    IF (held.envelope->>'action' IN ('fn_club_bank_send','fn_agent_wallet_send',
          'fn_promo_wallet_send','fn_club_promo_wallet_send')
        AND (held.envelope->>'operationId')::uuid=p_operation_id AND p_identity=p_operation_id)
        IS NOT TRUE THEN RETURN false; END IF;
  ELSIF (held.envelope->>'kind'='send' AND jsonb_array_length(held.envelope->'targetIds')=1
         AND (held.envelope->'opIds'->>(held.envelope->'targetIds'->>0))::uuid=p_operation_id)
         IS NOT TRUE THEN RETURN false;
  END IF;

  -- Same global lock as fn_cashier_exact_intent_begin and the insert guard.
  -- Do not wait for another submitter or treat an unread outcome as unposted.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation_id, 0)) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.cashier_rpc_operation_intents WHERE operation_id=p_operation_id)
     OR EXISTS (SELECT 1 FROM public.chip_transactions WHERE metadata->>'op_id'=p_operation_id::text)
     OR EXISTS (SELECT 1 FROM public.chip_requests WHERE op_id=p_operation_id) THEN
    RETURN false;
  END IF;
  -- A non-money action is rejected by BOTH normal intent replay and the
  -- transaction trigger. No old tab can spend this UUID, even with new inputs.
  intent := jsonb_build_object('identity',p_identity,'kind',p_kind,'reason',p_reason);
  INSERT INTO public.cashier_rpc_operation_intents(
    operation_id,actor_user_id,action,club_id,operation_intent,intent_fingerprint,receipt,completed_at
  ) VALUES (
    p_operation_id,p_actor_id,'cashier_send_closed',p_club_id,intent,md5(intent::text),
    jsonb_build_object('success',false,'closed_without_send',true,'error','Closed Without Sending Chips'),
    clock_timestamp()
  );
  DELETE FROM public.cashier_browser_recoveries
    WHERE actor_id=p_actor_id AND club_id=p_club_id AND kind=p_kind AND identity=p_identity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashier recovery changed while closing'; END IF;
  RETURN true;
END $fn$;
REVOKE ALL ON FUNCTION public.fn_cashier_close_unposted_send(uuid,uuid,text,uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_cashier_browser_recovery_close_send(
  p_actor_id uuid, p_club_id uuid, p_kind text, p_identity uuid, p_operation_id uuid, p_reason text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor_id
     OR public.fn_caller_session_is_live() IS NOT TRUE
     OR NOT EXISTS (SELECT 1 FROM public.club_members WHERE club_id=p_club_id
          AND user_id=p_actor_id AND coalesce(status,'active') IN ('active','approved'))
     OR coalesce(public.fn_club_cashier_scope(p_club_id,p_actor_id),'none')='none' THEN
    RAISE EXCEPTION 'Active Cashier Access Is Required' USING ERRCODE='42501';
  END IF;
  RETURN public.fn_cashier_close_unposted_send(p_actor_id,p_club_id,p_kind,p_identity,p_operation_id,p_reason);
END $fn$;
REVOKE ALL ON FUNCTION public.fn_cashier_browser_recovery_close_send(uuid,uuid,text,uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cashier_browser_recovery_close_send(uuid,uuid,text,uuid,uuid,text)
  TO authenticated;

-- Serialize with closure on the recovery row before checking for stale mirrors.
CREATE OR REPLACE FUNCTION public.fn_cashier_browser_recovery_reserve(p_actor_id uuid,p_club_id uuid,p_kind text,p_intent_key text,p_envelope jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $fn$

DECLARE v_result jsonb; v_identity uuid;
BEGIN
 IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cashier Recovery Account Does Not Match';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.club_members cm WHERE cm.club_id=p_club_id AND cm.user_id=p_actor_id AND coalesce(cm.status,'active') IN ('active','approved'))
 OR coalesce(public.fn_club_cashier_scope(p_club_id,p_actor_id),'none')='none' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Active Cashier Access Is Required';END IF;
 IF NOT public.fn_cashier_browser_recovery_valid(p_actor_id,p_club_id,p_kind,p_intent_key,p_envelope) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid Cashier Recovery Envelope';END IF;
 v_identity:=(p_envelope->>CASE WHEN p_kind='wallet' THEN 'operationId' ELSE 'submissionId' END)::uuid;
 -- The actor/club/kind/business key serializes simultaneous tabs. Adopt the
 -- first readable legacy identity or draft and return that exact envelope.
 INSERT INTO public.cashier_browser_recoveries AS held(actor_id,club_id,kind,intent_key,identity,envelope)
 VALUES(p_actor_id,p_club_id,p_kind,p_intent_key,v_identity,p_envelope)
 ON CONFLICT(actor_id,club_id,kind,intent_key) DO UPDATE SET envelope=held.envelope
 RETURNING envelope INTO v_result;
 IF EXISTS (
   SELECT 1 FROM public.cashier_rpc_operation_intents i
    WHERE i.action='cashier_send_closed' AND i.operation_id IN (
      SELECT v_identity WHERE p_kind='wallet'
      UNION ALL
      SELECT value::uuid FROM jsonb_each_text(p_envelope->'opIds')
        WHERE p_kind='transfer' AND p_envelope->>'kind'='send'
    )
 ) THEN
   -- Raising rolls back ONLY this attempted reservation, leaving any newer
   -- reservation for the same business key intact.
   RAISE EXCEPTION 'closed_without_send' USING ERRCODE='P0001';
 END IF;
 RETURN v_result;
END $fn$;
REVOKE ALL ON FUNCTION public.fn_cashier_browser_recovery_reserve(uuid,uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cashier_browser_recovery_reserve(uuid,uuid,text,text,jsonb)
  TO authenticated;

-- @probe-for: public.fn_cashier_browser_recovery_close_send
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_cashier_browser_recovery_close_send(NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Unscoped recovery accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_cashier_browser_recovery_reserve
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_cashier_browser_recovery_reserve(NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Unscoped recovery accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Adopt only the five audited legacy reservations through the same transition.
-- Empty schema rehearsals have no rows. Any changed operation aborts the upgrade.
DO $close$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT r.actor_id,r.club_id,r.kind,r.identity,expected.op
    FROM (VALUES
    ('dedeeb09-c947-49c1-a266-28ebad58e347'::uuid,'9775306b-314c-44ba-9b1b-b85d5cca0eab'::uuid),
    ('dc2d7e68-53a9-4206-96b6-695366da9528'::uuid,'dc2d7e68-53a9-4206-96b6-695366da9528'::uuid),
    ('f4fe3ff6-1195-4866-9aad-d5d2d78cd91b'::uuid,'d2f2281f-8828-4d33-b110-644ed42065c9'::uuid),
    ('4e1d0c89-081d-4bb4-8186-daaab0e319c0'::uuid,'74ce7ead-eee2-458d-a28b-afdbdfc63233'::uuid),
    ('f984bbe5-d456-4ec6-92dc-ea153c711332'::uuid,'376e8edc-5935-45d6-869f-c0edb2984eb6'::uuid)
    ) AS expected(id,op)
    JOIN public.cashier_browser_recoveries r ON r.identity=expected.id
      AND r.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
  LOOP
    IF public.fn_cashier_close_unposted_send(item.actor_id,item.club_id,item.kind,item.identity,item.op,'aged') IS NOT TRUE THEN
      RAISE EXCEPTION 'Legacy cashier send requires renewed verification';
    END IF;
  END LOOP;
END $close$;
COMMIT;
