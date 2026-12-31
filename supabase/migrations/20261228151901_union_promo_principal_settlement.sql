-- @live-proof: md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure))='b3b495f5bfe1719b0f7b742d240c5c17'
-- @live-proof: md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure))='81b1ff85ac5d16e1ee7b27eae84c1616'
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure))='565f7e759d7a301be1ba7bd0a47623ae'
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure))='ab6e2311ac5d6f9a7d65eb90c3f66248'
-- @live-proof: md5(pg_get_functiondef('public.fn_accounting_document_immutable()'::regprocedure))='55f70bbad2a48fd6955f2b175949d908'
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_invoice_payment_status(uuid,uuid)'::regprocedure))='6f59dd9bcd97d5784573e31b2d6ae153'
-- The sponsor of consumed restricted principal bears its cost. The original
-- player P&L, fee book, transfers and rakeback receipts stay immutable.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

CREATE TABLE smarter_private.union_promo_statement_credits (
 invoice_id uuid PRIMARY KEY REFERENCES public.settlement_invoices(id),
 union_id uuid NOT NULL, club_id uuid NOT NULL,
 period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
 evidence jsonb NOT NULL,
 credit_note_id uuid UNIQUE REFERENCES public.settlement_invoices(id),
 elected_by uuid NOT NULL,
 carry numeric(20,2) NOT NULL CHECK(carry>=0),
 consumed_by uuid REFERENCES public.settlement_invoices(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(union_id,club_id,period_start),
 CHECK(carry>0 AND carry<=100),
 CHECK(credit_note_id IS NOT NULL)
);
ALTER TABLE smarter_private.union_promo_statement_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.union_promo_statement_credits FROM PUBLIC,anon,authenticated,service_role;

-- Match the accepted hand and funding club, never a current roster or today's
-- wallet. A tournament loss must trace to a charge in the union's own book.
CREATE FUNCTION smarter_private.union_promo_statement_basis(p_union uuid,p_club uuid,p_start timestamptz,p_end timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $basis$
WITH cash AS MATERIALIZED (
 SELECT f.club_id,f.user_id,h.hand_id, f.principal_lost
 FROM public.ca_promo_cash_hand_clocks h
 JOIN public.ca_promo_cash_hand_funding f USING(hand_id)
 JOIN public.union_pnl_cash_outcomes o ON o.table_id=f.table_id AND o.hand_number=h.hand_number AND o.hand_id=h.hand_id
 WHERE h.accepted_at>=p_start-interval '1 day' AND h.accepted_at<p_end+interval '1 day'
 AND f.principal_lost>0 AND f.club_id=p_club
 AND o.game_scope->>'game_union_id'=p_union::text AND o.recognized_at>=p_start AND o.recognized_at<p_end
 AND public.fn_union_pnl_cash_outcome_accepted(o)
 AND EXISTS(SELECT FROM jsonb_array_elements(o.evidence->'participants') j
 WHERE j->>'earning_club_id'=p_club::text AND j->>'user_id'=f.user_id::text
 AND -(j->>'observed_stack_delta')::numeric>=f.principal_lost)
), spent AS (
 SELECT 'cash' kind,g.grant_id,g.amount, g.hand_id ref
 FROM cash c JOIN public.ca_promo_integrity_source_grants g USING(hand_id,club_id,user_id)
 WHERE g.funded_from_type='union_wallet' AND g.funded_from_id=p_union
 UNION ALL
 SELECT z.kind,z.grant_id,z.amount,f.ledger_id
 FROM public.union_pnl_original_flows f
 CROSS JOIN LATERAL (
  SELECT 'entry' kind,s.grant_id,s.amount FROM public.ca_promo_event_entry_loss_slices s WHERE s.charge_ledger_id=f.ledger_id
  UNION ALL SELECT 'terminal',s.grant_id,s.amount FROM public.ca_promo_event_terminal_loss_slices s WHERE s.charge_ledger_id=f.ledger_id
  UNION ALL SELECT 'fee',s.grant_id,s.amount FROM public.ca_promo_event_fee_consumption_slices s WHERE s.charge_ledger_id=f.ledger_id
 ) z
 JOIN public.ca_promo_play_through_grants g ON g.id=z.grant_id
 WHERE f.game_scope->>'game_union_id'=p_union::text AND f.recognized_at>=p_start AND f.recognized_at<p_end
 AND f.ledger_snapshot->>'club_id'=p_club::text AND f.ledger_snapshot->>'from_entity_id'=g.user_id::text
 AND f.ledger_snapshot->>'category' IN ('tournament_buyin','rebuy','addon')
 AND NOT EXISTS(SELECT FROM public.tournament_refund_entitlements e JOIN public.tournament_refund_tranches t ON t.entitlement_id=e.id WHERE e.source_ledger_id=f.ledger_id)
 AND f.ledger_snapshot->>'to_type'='prize_liability'
), eligible AS (
 SELECT s.*,g.source_kind,g.source_ledger_id,g.amount granted,g.granted_at
 FROM spent s JOIN public.ca_promo_play_through_grants g ON g.id=s.grant_id
 WHERE g.funded_from_type='union_wallet' AND g.funded_from_id=p_union AND g.club_id=p_club
) , checked AS (
 SELECT e.*,sum(amount) OVER (PARTITION BY grant_id) used
 FROM eligible e
)
SELECT jsonb_build_object(
 'union_promo_credit',coalesce(sum(amount),0),
 'promo_cash',coalesce(sum(amount) FILTER(WHERE kind='cash'),0),
 'promo_event',coalesce(sum(amount) FILTER(WHERE kind IN('entry','terminal')),0),
 'promo_fees',coalesce(sum(amount) FILTER(WHERE kind='fee'),0),
 'promo_sources',count(*),
 'promo_fingerprint',md5(coalesce(string_agg(kind||':'||ref||':'||grant_id||':'||amount,',' ORDER BY kind,ref,grant_id,amount),'')),
 'invalid',count(*) FILTER(WHERE used>granted OR amount<=0 OR amount<>round(amount,2)
 OR (source_ledger_id IS NULL AND NOT EXISTS(SELECT FROM public.ca_promo_daily_prizes d WHERE d.grant_id=checked.grant_id))))
FROM checked
$basis$;
REVOKE ALL ON FUNCTION smarter_private.union_promo_statement_basis(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;


-- An invoice can only be retired when an immutable before-image and a
-- linked replacement are committed together. No issued amount is edited.
CREATE TABLE smarter_private.union_promo_revisions(
 original_id uuid PRIMARY KEY REFERENCES public.settlement_invoices(id),
 replacement_id uuid UNIQUE NOT NULL REFERENCES public.settlement_invoices(id) DEFERRABLE INITIALLY DEFERRED,
 original_document jsonb NOT NULL, evidence jsonb NOT NULL,
 recorded_xid bigint NOT NULL DEFAULT txid_current(), created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.union_promo_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.union_promo_revisions FROM PUBLIC,anon,authenticated,service_role;

DO $type$
DECLARE old_check text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO STRICT old_check FROM pg_constraint
 WHERE conrelid='public.settlement_invoices'::regclass AND conname='settlement_invoices_invoice_type_check';
 IF old_check IS NULL OR position('invoice_type' in old_check)=0 THEN RAISE EXCEPTION 'invoice_type_contract_changed'; END IF;
 EXECUTE 'ALTER TABLE public.settlement_invoices DROP CONSTRAINT settlement_invoices_invoice_type_check, ADD CONSTRAINT settlement_invoices_invoice_type_check CHECK ('
 ||'('||old_check||') OR (invoice_type=''union_weekly_superseded'' AND status=''cancelled'')) NOT VALID';
END $type$;

CREATE FUNCTION smarter_private.reconcile_union_promo_statement(p_invoice uuid,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $reconcile$
DECLARE
 inv public.settlement_invoices%ROWTYPE; b jsonb; u uuid; a timestamptz; z timestamptz;
 proof jsonb; total numeric; signed_due numeric; revised uuid; docno text; direction text;
BEGIN
 SELECT * INTO STRICT inv FROM public.settlement_invoices WHERE id=p_invoice FOR UPDATE;
 SELECT replacement_id INTO revised FROM smarter_private.union_promo_revisions WHERE original_id=p_invoice;
 IF FOUND THEN RETURN jsonb_build_object('replacement',revised,'already_issued',true); END IF;
 b:=inv.breakdown; u:=(b->>'union_id')::uuid;
 a:=(b->>'period_start')::timestamptz; z:=(b->>'period_end')::timestamptz;
 IF (inv.invoice_type='union_weekly_squareup' AND b#>>'{weekly_collection,basis}'='player_result_plus_rakeback'
  AND NOT (b->'weekly_collection' ? 'union_promo_credit') AND u IS NOT NULL
  AND a>='2026-12-21 08:00Z' AND z<=now() AND z=public.fn_union_week_start(a+interval '8 days')
  AND inv.club_id<>u AND inv.status IN ('generated','overdue','pending') AND NOT inv.chips_transferred
  AND coalesce((b->>'paid_total')::numeric,0)=0 AND NOT EXISTS(SELECT FROM public.accounting_received_payments WHERE invoice_id=inv.id)
  AND EXISTS(SELECT FROM public.union_accounting_runs WHERE scope_id=u AND period_start=a AND period_end=z AND status='complete')
  AND NOT EXISTS(SELECT FROM public.settlement_invoices WHERE adjusts_invoice_id=inv.id)
  AND NOT EXISTS(SELECT FROM public.settlement_invoices i WHERE i.club_id=inv.club_id AND i.invoice_type='union_weekly_squareup'
    AND i.breakdown->>'union_id'=u::text AND (i.breakdown->>'period_start')::timestamptz>=z)
  AND (b->>'outstanding')::numeric=(b->>'players_won')::numeric+(b->>'rakeback_due')::numeric+(b->>'presettled')::numeric
  AND (b->>'outstanding')::numeric=CASE WHEN inv.from_entity_type='union' THEN inv.net_amount ELSE -inv.net_amount END
 ) IS NOT TRUE THEN RAISE EXCEPTION 'promo_statement_ineligible_or_adjusted'; END IF;
 proof:=smarter_private.union_promo_statement_basis(u,inv.club_id,a,z);
 IF proof IS DISTINCT FROM p_expected OR (proof->>'invalid')::int IS DISTINCT FROM 0 THEN
  RAISE EXCEPTION 'promo_statement_evidence_changed';
 END IF;
 total:=(proof->>'union_promo_credit')::numeric;
 IF total=0 THEN RETURN jsonb_build_object('unchanged',inv.id); END IF;
 signed_due:=(b->>'outstanding')::numeric+total;
 direction:=CASE WHEN signed_due>0 THEN 'union owes club' WHEN signed_due<0 THEN 'club owes union' ELSE 'square' END;
 revised:=gen_random_uuid(); docno:=public.fn_next_invoice_number(u,now());
 INSERT INTO smarter_private.union_promo_revisions(original_id,replacement_id,original_document,evidence)
 VALUES(inv.id,revised,to_jsonb(inv),proof);
 UPDATE public.settlement_invoices SET invoice_type='union_weekly_superseded',status='cancelled' WHERE id=inv.id;
 b:=b||jsonb_build_object('replaces_invoice',inv.invoice_number,'outstanding',signed_due,'direction',direction,
   'weekly_collection',(b->'weekly_collection')||proof||jsonb_build_object('promo_credit_carried',0,
   'net_before_advances',-signed_due+(b->>'presettled')::numeric,'net_after_advances',-signed_due));
 INSERT INTO public.settlement_invoices(id,club_id,period_id,invoice_type,invoice_number,
  from_entity_type,from_entity_id,to_entity_type,to_entity_id,gross_amount,net_amount,deductions,breakdown,status,chips_transferred,due_at,notes)
 VALUES(revised,inv.club_id,inv.period_id,'union_weekly_squareup',docno,
  CASE WHEN signed_due>=0 THEN 'union' ELSE 'club' END,CASE WHEN signed_due>=0 THEN u ELSE inv.club_id END,
  CASE WHEN signed_due>=0 THEN 'club' ELSE 'union' END,CASE WHEN signed_due>=0 THEN inv.club_id ELSE u END,
  abs(signed_due),abs(signed_due),0,b,'generated',false,inv.due_at,'Replaces '||inv.invoice_number||' for the same week. Includes union promo principal.');
 IF NOT EXISTS(SELECT FROM public.accounting_invoice_deliveries d WHERE d.invoice_id=revised)
 OR NOT EXISTS(SELECT FROM public.settlement_invoices s WHERE s.id=revised AND s.net_amount=abs(signed_due)
   AND s.breakdown=b AND s.message_sent) THEN RAISE EXCEPTION 'promo_replacement_not_delivered'; END IF;
 RETURN jsonb_build_object('replacement',revised,'number',docno,'direction',direction,'amount',abs(signed_due));
END $reconcile$;
REVOKE ALL ON FUNCTION smarter_private.reconcile_union_promo_statement(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Small balances belong to the receiving club. Only its active managers can
-- elect deferral. Lock the invoice just as a payment would and recheck.
CREATE FUNCTION public.fn_messenger_carry_union_balance(p_user uuid,p_invoice uuid,p_expected numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $carry$
DECLARE
 i public.settlement_invoices%ROWTYPE; due numeric; note uuid; u uuid; a timestamptz; z timestamptz;
BEGIN
 IF public.fn_caller_is_engine() IS NOT TRUE OR p_user IS NULL THEN RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT i FROM public.settlement_invoices WHERE id=p_invoice FOR UPDATE;
 IF i.invoice_type<>'union_weekly_squareup' OR i.breakdown->>'direction' IS DISTINCT FROM 'union owes club'
  OR public.fn_accounting_receiving_authority(p_user,i.id) IS NOT TRUE THEN RAISE EXCEPTION 'Receiving club only' USING ERRCODE='42501'; END IF;
 SELECT carry INTO due FROM smarter_private.union_promo_statement_credits WHERE invoice_id=i.id;
 IF FOUND THEN RETURN jsonb_build_object('success',true,'carried',due); END IF;
 u:=(i.breakdown->>'union_id')::uuid; a:=(i.breakdown->>'period_start')::timestamptz; z:=(i.breakdown->>'period_end')::timestamptz;
 due:=public.fn_union_invoice_outstanding(i.id)-coalesce((i.breakdown->>'paid_total')::numeric,0)
  -(SELECT coalesce(sum(amount),0) FROM public.accounting_received_payments WHERE invoice_id=i.id);
 IF (i.status IN ('generated','pending','overdue') AND NOT i.chips_transferred AND i.club_id<>u
  AND i.from_entity_id=u::text AND i.to_entity_id=i.club_id::text
  AND i.breakdown#>>'{weekly_collection,version}'='1' AND z=public.fn_union_week_start(now())
  AND due>0 AND due<=100 AND due=p_expected AND NOT EXISTS(SELECT FROM public.settlement_invoices WHERE adjusts_invoice_id=i.id)
 ) IS NOT TRUE THEN RAISE EXCEPTION 'Balance changed or not eligible' USING ERRCODE='PT409'; END IF;
 note:=(public.fn_union_issue_credit_note(i.id,due,'Receiving club elected to carry this amount to its next weekly settlement. No payment made.',false)->>'credit_note_id')::uuid;
 IF note IS NULL OR NOT EXISTS(SELECT FROM public.accounting_invoice_deliveries WHERE invoice_id=note)
 THEN RAISE EXCEPTION 'carry_notice_not_delivered'; END IF;
 INSERT INTO smarter_private.union_promo_statement_credits(invoice_id,union_id,club_id,period_start,period_end,evidence,credit_note_id,elected_by,carry)
 VALUES(i.id,u,i.club_id,a,z,jsonb_build_object('requested_remaining',p_expected),note,p_user,due);
 RETURN jsonb_build_object('success',true,'carried',due);
END $carry$;
REVOKE ALL ON FUNCTION public.fn_messenger_carry_union_balance(uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_messenger_carry_union_balance(uuid,uuid,numeric) TO service_role;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure)) IS DISTINCT FROM 'c94d90c9537793a5eaac33c29e625a03' THEN RAISE EXCEPTION 'promo_preimage_changed_0'; END IF;
 src:=replace(src,$old$  v_expected_signed numeric;$old$,$new$  v_expected_signed numeric;
  v_promo jsonb;
  v_sponsored numeric;
  v_carry numeric;
  v_prior_ids uuid[];$new$);
 src:=replace(src,$old$      v_components:=v_components||jsonb_build_object('weekly_collection',jsonb_build_object($old$,$new$      -- The two independent proofs of the original amount must agree before
      -- sponsor credit. Only a fresh document consumes pending credits.
      IF r.outstanding IS DISTINCT FROM v_expected_signed THEN
        RAISE EXCEPTION 'weekly_promo_original_mismatch' USING ERRCODE='PWI01';
      END IF;
      v_promo:='{"union_promo_credit":0}'::jsonb;
      IF v_from>='2026-12-21 08:00Z' AND r.club_id<>p_union_id THEN
        v_promo:=smarter_private.union_promo_statement_basis(p_union_id,r.club_id,v_from,v_to);
        IF (v_promo->>'invalid')::integer IS DISTINCT FROM 0 THEN
          RAISE EXCEPTION 'weekly_promo_proof_incomplete' USING ERRCODE='PWI01';
        END IF;
      END IF;
      SELECT array_agg(pr.invoice_id ORDER BY pr.invoice_id),coalesce(sum(pr.carry),0)
        INTO v_prior_ids,v_carry FROM (
          SELECT q.invoice_id,q.carry FROM smarter_private.union_promo_statement_credits q
          WHERE q.union_id=p_union_id AND q.club_id=r.club_id AND q.period_end<=v_from
            AND q.consumed_by IS NULL AND q.carry>0 ORDER BY q.invoice_id FOR UPDATE
        ) pr;
      v_sponsored:=(v_promo->>'union_promo_credit')::numeric+v_carry;
      v_expected_signed:=v_expected_signed+v_sponsored;
      r.outstanding:=r.outstanding+v_sponsored;
      r.direction:=CASE WHEN r.outstanding>0 THEN 'union owes club'
                        WHEN r.outstanding<0 THEN 'club owes union' ELSE 'square' END;
      v_components:=v_components||jsonb_build_object('weekly_collection',v_promo||jsonb_build_object(
        'promo_credit_carried',v_carry,'promo_prior_invoices',to_jsonb(v_prior_ids),$new$);
 src:=replace(src,$old$'net_before_advances',-round(r.players_won+r.rakeback_due,2)$old$,$new$'net_before_advances',-round(r.players_won+r.rakeback_due+v_sponsored,2)$new$);
 src:=replace(src,$old$|| E'\nPrior club advances applied: '$old$,$new$|| E'\nUnion promo credit including carry: ' || v_sponsored::text
        || E'\nPrior club advances applied: '$new$);
 src:=replace(src,$old$      IF v_invoice_id IS NOT NULL AND cardinality(v_advance_ids)>0 THEN$old$,$new$      IF v_invoice_id IS NOT NULL AND v_carry>0 THEN
        UPDATE smarter_private.union_promo_statement_credits SET consumed_by=v_invoice_id
          WHERE invoice_id=ANY(v_prior_ids) AND consumed_by IS NULL;
        IF (SELECT sum(carry) FROM smarter_private.union_promo_statement_credits WHERE consumed_by=v_invoice_id)
           IS DISTINCT FROM v_carry THEN RAISE EXCEPTION 'weekly_promo_carry_changed' USING ERRCODE='PWI01'; END IF;
      END IF;
      IF v_invoice_id IS NOT NULL AND cardinality(v_advance_ids)>0 THEN$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure)) IS DISTINCT FROM 'b3b495f5bfe1719b0f7b742d240c5c17' THEN RAISE EXCEPTION 'promo_postimage_changed_0'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure)) IS DISTINCT FROM 'd3d5a761a6f9706bdc8b634e009ab4a1' THEN RAISE EXCEPTION 'promo_preimage_changed_1'; END IF;
 src:=replace(src,$old$|| E'\nPlayer win/loss plus rakeback (positive means the union pays the club): '$old$,$new$|| CASE WHEN b#>'{weekly_collection,union_promo_credit}' IS NOT NULL THEN
         CASE WHEN b ? 'replaces_invoice' THEN E'\nReplaces '||(b->>'replaces_invoice')||' for this week. Use this invoice only.' ELSE '' END
         || E'\nUnion promo credit: '||smarter_private.union_statement_amount(b#>'{weekly_collection,union_promo_credit}')
         || E'\nBalance carried from prior week: '||smarter_private.union_statement_amount(b#>'{weekly_collection,promo_credit_carried}')
         || E'\nAfter rakeback and promo credits (positive means the union pays the club): '
         ELSE E'\nPlayer win/loss plus rakeback (positive means the union pays the club): ' END$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure)) IS DISTINCT FROM '81b1ff85ac5d16e1ee7b27eae84c1616' THEN RAISE EXCEPTION 'promo_postimage_changed_1'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '28efc40d2085ffb393684c165141fac2' THEN RAISE EXCEPTION 'promo_preimage_changed_2'; END IF;
 src:=replace(src,$old$'rakeback_credit','net_before_advances','prior_advance_to_union'$old$,$new$'rakeback_credit','union_promo_credit','promo_credit_carried','net_before_advances','prior_advance_to_union'$new$);
 src:=replace(src,$old$'can_mark_paid',v_remaining$old$,$new$'can_carry',coalesce(inv.invoice_type='union_weekly_squareup' AND inv.breakdown->>'direction'='union owes club'
    AND inv.breakdown#>>'{weekly_collection,version}'='1' AND (inv.breakdown->>'period_end')::timestamptz=public.fn_union_week_start(now())
    AND inv.status IN ('generated','pending','overdue') AND v_remaining>0 AND v_remaining<=100
    AND public.fn_accounting_receiving_authority(p_user,inv.id)
    AND NOT EXISTS(SELECT FROM public.settlement_invoices adj WHERE adj.adjusts_invoice_id=inv.id),false),
  'carried', (SELECT carry FROM smarter_private.union_promo_statement_credits WHERE invoice_id=inv.id),
  'can_mark_paid',v_remaining$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '565f7e759d7a301be1ba7bd0a47623ae' THEN RAISE EXCEPTION 'promo_postimage_changed_2'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '220dc321f424258e77190fdd69bfab9b' THEN RAISE EXCEPTION 'promo_preimage_changed_3'; END IF;
 src:=replace(src,$old$'rakeback_credit','net_before_advances','prior_advance_to_union'$old$,$new$'rakeback_credit','union_promo_credit','promo_credit_carried','net_before_advances','prior_advance_to_union'$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ab6e2311ac5d6f9a7d65eb90c3f66248' THEN RAISE EXCEPTION 'promo_postimage_changed_3'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_accounting_document_immutable()'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_accounting_document_immutable()'::regprocedure)) IS DISTINCT FROM 'd4697b6aebb435189add28af568c0450' THEN RAISE EXCEPTION 'promo_preimage_changed_4'; END IF;
 src:=replace(src,$old$ IF TG_TABLE_NAME='settlement_invoices' THEN$old$,$new$ IF TG_TABLE_NAME='settlement_invoices' THEN
   -- A closed version keeps its exact terms, ID, original delivery and number.
   -- Classify it as history only inside the transaction creating its successor.
   IF OLD.invoice_type='union_weekly_superseded' THEN
     RAISE EXCEPTION 'archived_invoice_immutable' USING ERRCODE='23514';
   END IF;
   IF TG_OP='UPDATE' AND NEW.invoice_type='union_weekly_superseded' THEN
     IF OLD.invoice_type='union_weekly_squareup' AND NEW.status='cancelled'
       AND to_jsonb(NEW)-ARRAY['invoice_type','status','updated_at']=to_jsonb(OLD)-ARRAY['invoice_type','status','updated_at']
       AND EXISTS(SELECT FROM smarter_private.union_promo_revisions q WHERE q.original_id=OLD.id
        AND q.recorded_xid=txid_current() AND q.original_document=to_jsonb(OLD))
     THEN RETURN NEW; END IF;
     RAISE EXCEPTION 'unverified_revision' USING ERRCODE='23514';
   END IF;$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_accounting_document_immutable()'::regprocedure)) IS DISTINCT FROM '55f70bbad2a48fd6955f2b175949d908' THEN RAISE EXCEPTION 'promo_postimage_changed_4'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_messenger_invoice_payment_status(uuid,uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_payment_status(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '7b41f337e82887b44f2b3edfc4c36258' THEN RAISE EXCEPTION 'promo_preimage_changed_5'; END IF;
 src:=replace(src,$old$ SELECT * INTO bill FROM public.credit_invoices WHERE id=inv.source_credit_invoice_id;$old$,$new$ IF inv.invoice_type='union_weekly_superseded' THEN
  RETURN jsonb_build_object('success',true,'payable',false,'superseded',true,
   'replacement',(SELECT s.invoice_number FROM smarter_private.union_promo_revisions q JOIN public.settlement_invoices s ON s.id=q.replacement_id WHERE q.original_id=inv.id));
 END IF;
 SELECT * INTO bill FROM public.credit_invoices WHERE id=inv.source_credit_invoice_id;$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_payment_status(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '6f59dd9bcd97d5784573e31b2d6ae153' THEN RAISE EXCEPTION 'promo_postimage_changed_5'; END IF;
END $install$;
CREATE INDEX union_promo_statement_consumed_idx ON smarter_private.union_promo_statement_credits(consumed_by);
-- @probe-exempt: public.fn_accounting_document_immutable Trigger only, exercised by the native revision fixture on settlement_invoices.
-- @probe-for: smarter_private.reconcile_union_promo_statement
DO $probe$
BEGIN
  BEGIN
    PERFORM smarter_private.reconcile_union_promo_statement(NULL,'{}'::jsonb);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.union_weekly_invoice_body
DO $probe$
BEGIN
  BEGIN
    PERFORM smarter_private.union_weekly_invoice_body(NULL);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_messenger_carry_union_balance
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_messenger_carry_union_balance(NULL,NULL,1);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_messenger_invoice_row
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_messenger_invoice_row(NULL,NULL);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_messenger_weekly_club_details
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_messenger_weekly_club_details(NULL,NULL);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_messenger_invoice_payment_status
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_messenger_invoice_payment_status(NULL,NULL);
    RAISE EXCEPTION 'unexpected acceptance of invalid document';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_union_issue_weekly_invoices
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'missing probe caller'; END IF;
  IF (public.fn_union_issue_weekly_invoices(NULL,now()-interval '7 days',now(),false)->>'error') IS DISTINCT FROM 'not authorized' THEN
    RAISE EXCEPTION 'unauthorized issuance not refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
