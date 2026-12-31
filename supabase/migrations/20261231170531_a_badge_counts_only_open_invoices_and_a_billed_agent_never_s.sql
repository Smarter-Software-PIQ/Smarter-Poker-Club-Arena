-- An invoice counts as needing action only while a balance is open, and the
-- person billed never settles a bill (owner, 2026-12-31).
--
-- WHAT BROKE. The red count on a club's Invoices tab stayed at 1 after every
-- invoice was read and paid. Two union credit notes in that thread
-- (MIDWAY-2026-000043 and 000045) carry status 'generated' for ever: a credit
-- note lowers another invoice and is never paid. The two readers below called
-- any generated document "requires action". The same line kept zero-balance
-- square-ups and voided agent bills lit.
--
-- WHAT CHANGES. Both readers now ask for an open balance: never a credit note,
-- a square-up only while its amount less credit notes is above zero, an agent
-- bill only while the bill is open with chips remaining. Cash-out requests are
-- unchanged. The club row is locked FOR NO KEY UPDATE, so a payment no longer
-- stops hand saves. fn_process_credit_invoice_payment refuses the billed agent: "THAT
-- COMES FROM THE ACCOUNT WHO ISSUES IT ONLY". Its wallet method let an agent
-- turn the club's bill to paid alone; credit_payments has never held a row.
-- Nothing stored is changed. World Hub 20261231170133 holds the other doors.
--
-- Regression: tests/an-invoice-badge-counts-only-open-balances.law.test.ts.
--
-- @replaces-md5: public.fn_messenger_private_invoice_attention(uuid,uuid[])=e068f2237a3c0a4429983a117bc8aa3c
-- @replaces-md5: public.fn_messenger_private_invoice_attention_ids(uuid)=e57a392a2eb7deeec33632145bac8e6e
-- @replaces-md5: public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text)=2e1059b518549885273afea6002d5060
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_private_invoice_attention(uuid,uuid[])'::regprocedure)) = '2b7d523a6b31f05174f80489af406436' AND md5(pg_get_functiondef('public.fn_messenger_private_invoice_attention_ids(uuid)'::regprocedure)) = '7ceddb72b4b54ea44df6db664eb0b616' AND md5(pg_get_functiondef('public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text)'::regprocedure)) = '888fadae3f2edded98aaf9f129fdfcbb'
-- @probe-exempt: public.fn_process_credit_invoice_payment is a money function; the refusal returns before any lock or write and the law test pins it

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_messenger_private_invoice_attention(uuid,uuid[])'::regprocedure)) <> 'e068f2237a3c0a4429983a117bc8aa3c' THEN
    RAISE EXCEPTION 'public.fn_messenger_private_invoice_attention is not the definition this was written against';
  END IF;
  IF md5(pg_get_functiondef('public.fn_messenger_private_invoice_attention_ids(uuid)'::regprocedure)) <> 'e57a392a2eb7deeec33632145bac8e6e' THEN
    RAISE EXCEPTION 'public.fn_messenger_private_invoice_attention_ids is not the definition this was written against';
  END IF;
  IF md5(pg_get_functiondef('public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text)'::regprocedure)) <> '2e1059b518549885273afea6002d5060' THEN
    RAISE EXCEPTION 'public.fn_process_credit_invoice_payment is not the definition this was written against';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_messenger_private_invoice_attention(p_user_id uuid, p_conversation_ids uuid[])
 RETURNS TABLE(conversation_id uuid, requires_action boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user_id IS NULL OR p_conversation_ids IS NULL OR cardinality(p_conversation_ids) = 0 OR cardinality(p_conversation_ids) > 100 THEN RAISE EXCEPTION 'Invalid Messenger invoice attention request' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT ac.conversation_id, COALESCE(bool_or(COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail' AND i.status IN ('pending', 'generated', 'overdue')
     AND i.invoice_type IS DISTINCT FROM 'union_weekly_credit_note'
     AND (i.invoice_type IS DISTINCT FROM 'union_weekly_squareup' OR public.fn_union_invoice_outstanding(i.id) > 0)
     AND (i.source_credit_invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.credit_invoices ci
        WHERE ci.id = i.source_credit_invoice_id AND ci.status IN ('pending', 'partial', 'overdue') AND ci.amount_remaining > 0))
     AND (i.invoice_type IS DISTINCT FROM 'cashier_cashout' OR EXISTS (SELECT 1 FROM public.accounting_cashier_events ce JOIN public.cashout_requests cr ON cr.id = ce.cashout_id
        WHERE ce.invoice_id = i.id AND ce.event_kind = 'hold' AND cr.status = 'pending' AND cr.player_id <> p_user_id))), false) AS requires_action
   FROM public.accounting_conversations ac LEFT JOIN public.social_messages m ON m.conversation_id = ac.conversation_id LEFT JOIN public.accounting_invoice_deliveries d ON d.message_id = m.id AND d.recipient_id = p_user_id LEFT JOIN public.settlement_invoices i ON i.id = d.invoice_id WHERE ac.conversation_id = ANY(p_conversation_ids) AND ac.recipient_id = p_user_id AND EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = ac.scope_id AND cm.user_id = p_user_id AND cm.is_active AND cm.membership_lifecycle_status = 'active' AND cm.status IN ('active', 'approved')) GROUP BY ac.conversation_id;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_messenger_private_invoice_attention_ids(p_user_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid Messenger invoice attention request' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(due.conversation_id), ARRAY[]::uuid[])
    INTO v_ids
    FROM (
      SELECT ac.conversation_id
        FROM public.accounting_conversations ac
        LEFT JOIN public.social_messages m
          ON m.conversation_id = ac.conversation_id
        LEFT JOIN public.accounting_invoice_deliveries d
          ON d.message_id = m.id
         AND d.recipient_id = p_user_id
        LEFT JOIN public.settlement_invoices i
          ON i.id = d.invoice_id
       WHERE ac.recipient_id = p_user_id
         AND EXISTS (
           SELECT 1
             FROM public.club_members cm
            WHERE cm.club_id = ac.scope_id
              AND cm.user_id = p_user_id
              AND cm.is_active
              AND cm.membership_lifecycle_status = 'active'
              AND cm.status IN ('active', 'approved')
         )
       GROUP BY ac.conversation_id
      HAVING COALESCE(bool_or(
               COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
               AND i.status IN ('pending', 'generated', 'overdue')
     AND i.invoice_type IS DISTINCT FROM 'union_weekly_credit_note'
     AND (i.invoice_type IS DISTINCT FROM 'union_weekly_squareup' OR public.fn_union_invoice_outstanding(i.id) > 0)
     AND (i.source_credit_invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.credit_invoices ci
        WHERE ci.id = i.source_credit_invoice_id AND ci.status IN ('pending', 'partial', 'overdue') AND ci.amount_remaining > 0))
               AND (i.invoice_type IS DISTINCT FROM 'cashier_cashout' OR EXISTS (
                 SELECT 1
                   FROM public.accounting_cashier_events ce
                   JOIN public.cashout_requests cr ON cr.id = ce.cashout_id
                  WHERE ce.invoice_id = i.id
                    AND ce.event_kind = 'hold'
                    AND cr.status = 'pending'
                    AND cr.player_id <> p_user_id))
             ), false)
    ) due;
  RETURN v_ids;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_process_credit_invoice_payment(p_invoice_id uuid, p_amount numeric, p_method text, p_operation_id uuid, p_reference text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE inv public.credit_invoices%ROWTYPE; agent public.agents%ROWTYPE; pay public.credit_payments%ROWTYPE;
 actor uuid:=auth.uid(); engine boolean:=public.fn_caller_is_engine(); remaining numeric; old_club text; deducted boolean; new_status text; tracking boolean; bank numeric; ctx jsonb; setting_key text;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 IF p_invoice_id IS NULL OR p_operation_id IS NULL OR p_amount IS NULL OR p_amount<=0
    OR p_amount::text IN('NaN','Infinity','-Infinity') OR p_amount<>round(p_amount,2)
 THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','invalid_payment'); END IF;
 IF p_method IS NULL OR p_method NOT IN('wallet','external') THEN
   RETURN jsonb_build_object('ok',false,'success',false,'reason','unsupported_payment_method'); END IF;
 SELECT * INTO inv FROM public.credit_invoices WHERE id=p_invoice_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','invoice_not_found'); END IF;
 SELECT * INTO agent FROM public.agents WHERE id=inv.agent_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','agent_user_not_found'); END IF;
 -- The club issued this bill, so the club marks it paid (owner, 2026-12-31).
 -- The person billed never settles it, from their wallet or by their own word.
 IF p_method='wallet' OR (actor IS NOT NULL AND actor=agent.user_id) THEN
   RETURN jsonb_build_object('ok',false,'success',false,'reason','only_the_issuer_marks_paid');
 ELSE
   IF NOT engine AND (actor IS NULL OR NOT (public.fn_is_club_admin_uid(agent.club_id) OR public.fn_is_platform_admin())) THEN
    RAISE EXCEPTION 'only_receiving_club_can_record_external_payment' USING ERRCODE='42501'; END IF;
   IF NULLIF(btrim(p_reference),'') IS NULL OR length(p_reference)>256 THEN
    RETURN jsonb_build_object('ok',false,'success',false,'reason','payment_reference_required'); END IF;
 END IF;
 SELECT EXISTS(SELECT FROM public.agent_credit_weekly_basis b WHERE b.agent_id=inv.agent_id AND b.period_end=inv.period_end) INTO tracking;
 IF tracking THEN PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||agent.club_id::text,0)); END IF;
 -- Use the same agent -> invoice lock order as invoice generation.
 SELECT * INTO agent FROM public.agents WHERE id=inv.agent_id FOR UPDATE;
 SELECT * INTO inv FROM public.credit_invoices WHERE id=p_invoice_id FOR UPDATE;
 IF inv.agent_id IS DISTINCT FROM agent.id OR agent.club_id IS NULL
   OR (p_method='wallet' AND actor IS DISTINCT FROM agent.user_id)
   OR (p_method='external' AND NOT engine AND NOT (public.fn_is_club_admin_uid(agent.club_id) OR public.fn_is_platform_admin()))
 THEN RAISE EXCEPTION 'credit_account_changed' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('credit_payment:'||p_operation_id::text,0));
 SELECT * INTO pay FROM public.credit_payments WHERE operation_id=p_operation_id;
 IF NOT FOUND AND p_method='external' THEN
   SELECT * INTO pay FROM public.credit_payments WHERE invoice_id=p_invoice_id AND payment_method='external' AND payment_reference=btrim(p_reference);
 END IF;
 IF pay.id IS NOT NULL THEN
   IF pay.invoice_id<>p_invoice_id OR pay.amount<>p_amount OR pay.payment_method<>p_method
      OR pay.payer_user_id IS DISTINCT FROM actor OR pay.payment_reference IS DISTINCT FROM NULLIF(btrim(p_reference),'')
   THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','operation_conflict'); END IF;
   RETURN jsonb_build_object('ok',true,'success',true,'duplicate',true,'amount',pay.amount,'applied',pay.amount,
     'invoice_id',inv.id,'status',inv.status,'amount_remaining',inv.amount_remaining,'payment',to_jsonb(pay));
 END IF;
 IF inv.status NOT IN('pending','partial','overdue') THEN
   RETURN jsonb_build_object('ok',false,'success',false,'reason',CASE inv.status WHEN 'void' THEN 'invoice_voided' WHEN 'paid' THEN 'already_settled' ELSE 'invoice_not_payable' END);
 END IF;
 IF inv.debt_owed IS NULL OR inv.amount_paid IS NULL OR inv.amount_remaining IS NULL OR agent.credit_used IS NULL
   OR inv.debt_owed::text IN('NaN','Infinity','-Infinity') OR inv.amount_paid::text IN('NaN','Infinity','-Infinity')
   OR inv.amount_remaining::text IN('NaN','Infinity','-Infinity') OR agent.credit_used::text IN('NaN','Infinity','-Infinity')
   OR inv.debt_owed<>round(inv.debt_owed,2) OR inv.amount_paid<>round(inv.amount_paid,2)
   OR agent.credit_used<>round(agent.credit_used,2) OR inv.amount_paid<0 OR agent.credit_used<0
   OR inv.amount_remaining<>inv.debt_owed-inv.amount_paid
 THEN RAISE EXCEPTION 'credit_balance_evidence_invalid' USING ERRCODE='23514'; END IF;
 remaining:=inv.amount_remaining;
 IF p_amount>remaining THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','amount_exceeds_remaining','amount_remaining',remaining); END IF;
 IF NOT tracking AND p_amount>agent.credit_used THEN RAISE EXCEPTION 'credit_invoice_exceeds_drawn_debt' USING ERRCODE='23514'; END IF;
 IF tracking THEN
   IF agent.agent_wallet_balance IS NULL OR agent.agent_wallet_balance::text IN('NaN','Infinity','-Infinity') OR agent.agent_wallet_balance<0 OR agent.agent_wallet_balance<>round(agent.agent_wallet_balance,2) THEN RAISE EXCEPTION 'invalid_agent_wallet' USING ERRCODE='23514'; END IF;
   SELECT jsonb_object_agg(k,COALESCE(current_setting(k,true),'')) INTO ctx FROM unnest(ARRAY['app.ledger_club_id','app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label','app.ledger_idempotency_key','app.ledger_settlement','app.ledger_autoskip_agents','app.ledger_autoskip_clubs','app.ledger_autoskip_club_members','app.ledger_tournament','app.ledger_correlation']) k;
   PERFORM set_config('app.ledger_tournament','',true);
   PERFORM set_config('app.ledger_settlement','',true);
   PERFORM set_config('app.ledger_correlation',p_operation_id::text,true);
   PERFORM public.fn_ca_declare_ledger(CASE WHEN p_method='wallet' THEN 'transfer' ELSE 'club_bank_send' END,'agent_wallet',agent.user_id,NULL,'agent-credit-payment:'||p_operation_id::text,ARRAY['agents']);
   PERFORM set_config('app.ledger_club_id',agent.club_id::text,true);
   PERFORM set_config('app.ledger_autoskip_club_members','0',true);
   PERFORM set_config('app.ledger_autoskip_clubs','0',true);
   IF p_method='wallet' THEN
    deducted:=public.atomic_deduct_wallet_and_log(agent.user_id,p_amount,'settlement','Agent Wallet Top-Up: '||p_invoice_id::text,NULL,NULL,p_invoice_id);
    IF deducted IS DISTINCT FROM true THEN
     FOR setting_key IN SELECT jsonb_object_keys(ctx) LOOP PERFORM set_config(setting_key,ctx->>setting_key,true); END LOOP;
     RETURN jsonb_build_object('ok',false,'success',false,'reason','insufficient_balance');
    END IF;
   ELSE
    SELECT chip_treasury INTO bank FROM public.clubs WHERE id=agent.club_id FOR NO KEY UPDATE;
    IF bank IS NULL OR bank::text IN('NaN','Infinity','-Infinity') OR bank<>round(bank,2) OR bank<p_amount THEN
     FOR setting_key IN SELECT jsonb_object_keys(ctx) LOOP PERFORM set_config(setting_key,ctx->>setting_key,true); END LOOP;
     RETURN jsonb_build_object('ok',false,'success',false,'reason','insufficient_club_bank');
    END IF;
    UPDATE public.clubs SET chip_treasury=chip_treasury-p_amount WHERE id=agent.club_id;
   END IF;
   UPDATE public.agents SET agent_wallet_balance=agent_wallet_balance+p_amount,updated_at=now() WHERE id=agent.id;
   FOR setting_key IN SELECT jsonb_object_keys(ctx) LOOP PERFORM set_config(setting_key,ctx->>setting_key,true); END LOOP;
 ELSIF p_method='wallet' THEN
   old_club:=current_setting('app.ledger_club_id',true);
   PERFORM set_config('app.ledger_club_id',agent.club_id::text,true);
   deducted:=public.atomic_deduct_wallet_and_log(agent.user_id,p_amount,'settlement','Credit Invoice Payment: '||p_invoice_id::text,NULL,NULL,p_invoice_id);
   PERFORM set_config('app.ledger_club_id',COALESCE(old_club,''),true);
   IF deducted IS DISTINCT FROM true THEN RETURN jsonb_build_object('ok',false,'success',false,'reason','insufficient_balance'); END IF;
 END IF;
 remaining:=remaining-p_amount;
 new_status:=CASE WHEN remaining=0 THEN 'paid' ELSE 'partial' END;
 UPDATE public.credit_invoices SET amount_paid=amount_paid+p_amount,amount_remaining=remaining,status=new_status,
  paid_at=CASE WHEN remaining=0 THEN now() ELSE paid_at END WHERE id=p_invoice_id;
 IF NOT tracking THEN UPDATE public.agents SET credit_used=credit_used-p_amount,updated_at=now() WHERE id=agent.id; END IF;
 INSERT INTO public.credit_payments(invoice_id,amount,payment_method,transaction_id,operation_id,payer_user_id,payment_reference)
  VALUES(p_invoice_id,p_amount,p_method,p_operation_id::text,p_operation_id,actor,NULLIF(btrim(p_reference),'')) RETURNING * INTO pay;
 -- The existing payment trigger creates the invoice and both delivery receipts.
 UPDATE public.settlement_invoices SET status=CASE WHEN remaining=0 THEN 'paid' ELSE 'generated' END,updated_at=now()
  WHERE source_credit_invoice_id=p_invoice_id;
 RETURN jsonb_build_object('ok',true,'success',true,'duplicate',false,'amount',p_amount,'applied',p_amount,
  'invoice_id',p_invoice_id,'status',new_status,'amount_remaining',remaining,'credit_used_after',CASE WHEN tracking THEN agent.credit_used ELSE agent.credit_used-p_amount END,'payment',to_jsonb(pay));
END $function$;

-- The grants production already holds, restated beside the bodies.
REVOKE ALL ON FUNCTION public.fn_messenger_private_invoice_attention(uuid,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_messenger_private_invoice_attention(uuid,uuid[]) TO service_role;
REVOKE ALL ON FUNCTION public.fn_messenger_private_invoice_attention_ids(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_messenger_private_invoice_attention_ids(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_process_credit_invoice_payment(uuid,numeric,text,uuid,text) TO authenticated, service_role;

-- @probe-for: public.fn_messenger_private_invoice_attention
DO $probe$
BEGIN
  PERFORM public.fn_messenger_private_invoice_attention('00000000-0000-0000-0000-000000000000'::uuid, ARRAY['00000000-0000-0000-0000-000000000000'::uuid]);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_messenger_private_invoice_attention_ids
DO $probe$
BEGIN
  PERFORM public.fn_messenger_private_invoice_attention_ids('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
