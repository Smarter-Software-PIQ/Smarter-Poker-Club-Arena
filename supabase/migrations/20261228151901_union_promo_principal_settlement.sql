-- @live-proof: md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure))='b3b495f5bfe1719b0f7b742d240c5c17'
-- @live-proof: md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure))='2ee4f9c52a8046d98b8da628b3adf311'
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure))='a59684d3124cc1fc9ba6ee32c7e0fb83'
-- @live-proof: md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure))='ab6e2311ac5d6f9a7d65eb90c3f66248'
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
 applied numeric(20,2) NOT NULL CHECK(applied>=0),
 carry numeric(20,2) NOT NULL CHECK(carry>=0),
 consumed_by uuid REFERENCES public.settlement_invoices(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(union_id,club_id,period_start),
 CHECK(applied+carry=(evidence->>'union_promo_credit')::numeric),
 CHECK((credit_note_id IS NULL)=(applied=0))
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

-- Existing signed documents cannot be edited. Credit only the unpaid part.
-- Record any balance for the very next new invoice, under the same row locks.
CREATE FUNCTION smarter_private.reconcile_union_promo_statement(p_invoice uuid,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $reconcile$
DECLARE
 inv public.settlement_invoices%ROWTYPE; b jsonb; u uuid; a timestamptz; z timestamptz;
 proof jsonb; total numeric; applied_now numeric; previous numeric; note uuid; reason text;
 prior smarter_private.union_promo_statement_credits%ROWTYPE;
BEGIN
 SELECT * INTO STRICT inv FROM public.settlement_invoices WHERE id=p_invoice FOR UPDATE;
 SELECT * INTO prior FROM smarter_private.union_promo_statement_credits WHERE invoice_id=p_invoice;
 IF FOUND THEN RETURN to_jsonb(prior); END IF;
 b:=inv.breakdown; u:=(b->>'union_id')::uuid;
 a:=(b->>'period_start')::timestamptz; z:=(b->>'period_end')::timestamptz;
 IF (inv.invoice_type='union_weekly_squareup' AND b#>>'{weekly_collection,basis}'='player_result_plus_rakeback'
  AND NOT (b->'weekly_collection' ? 'union_promo_credit') AND u IS NOT NULL
  AND a>='2026-12-21 08:00Z' AND z<=now() AND z=public.fn_union_week_start(a+interval '8 days')
  AND inv.club_id<>u AND inv.status IN ('generated','overdue','paid','partial')
  AND EXISTS(SELECT FROM public.union_accounting_runs WHERE scope_id=u AND period_start=a AND period_end=z AND status='complete')
  AND NOT EXISTS(SELECT FROM public.settlement_invoices WHERE adjusts_invoice_id=inv.id)
  AND NOT EXISTS(SELECT FROM public.settlement_invoices i WHERE i.club_id=inv.club_id AND i.invoice_type='union_weekly_squareup'
    AND i.breakdown->>'union_id'=u::text AND (i.breakdown->>'period_start')::timestamptz>=z)
 ) IS NOT TRUE THEN RAISE EXCEPTION 'promo_statement_ineligible_or_adjusted'; END IF;
 proof:=smarter_private.union_promo_statement_basis(u,inv.club_id,a,z);
 IF proof IS DISTINCT FROM p_expected OR (proof->>'invalid')::int IS DISTINCT FROM 0 THEN
  RAISE EXCEPTION 'promo_statement_evidence_changed';
 END IF;
 total:=(proof->>'union_promo_credit')::numeric;
 SELECT coalesce(sum(amount),0)+coalesce((b->>'paid_total')::numeric,0) INTO previous
 FROM public.accounting_received_payments WHERE invoice_id=inv.id;
 applied_now:=CASE WHEN inv.from_entity_type='club' AND inv.status<>'paid'
   THEN least(total,greatest(0,inv.net_amount-previous)) ELSE 0 END;
 IF applied_now>0 THEN
  reason:=format('Union promo principal used in play %s. Credit applied %s. Credit for next settlement %s. No additional rakeback payment.',
    round(total,2),round(applied_now,2),round(total-applied_now,2));
  -- The accounting_invoice_deliver trigger owns fanout. Never send a second copy.
  note:=(public.fn_union_issue_credit_note(inv.id,applied_now,reason,false)->>'credit_note_id')::uuid;
  IF note IS NULL OR NOT EXISTS(SELECT FROM public.accounting_invoice_deliveries d WHERE d.invoice_id=note)
   OR public.fn_union_invoice_outstanding(inv.id) IS DISTINCT FROM inv.net_amount-applied_now THEN
   RAISE EXCEPTION 'promo_credit_document_missing';
  END IF;
 END IF;
 INSERT INTO smarter_private.union_promo_statement_credits(invoice_id,union_id,club_id,period_start,period_end,evidence,credit_note_id,applied,carry)
 VALUES(inv.id,u,inv.club_id,a,z,proof,note,applied_now,total-applied_now) RETURNING * INTO prior;
 RETURN to_jsonb(prior);
END $reconcile$;
REVOKE ALL ON FUNCTION smarter_private.reconcile_union_promo_statement(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
         E'\nUnion promo credit: '||smarter_private.union_statement_amount(b#>'{weekly_collection,union_promo_credit}')
         || E'\nPrior promo credit: '||smarter_private.union_statement_amount(b#>'{weekly_collection,promo_credit_carried}')
         || E'\nAfter rakeback and promo credits (positive means the union pays the club): '
         ELSE E'\nPlayer win/loss plus rakeback (positive means the union pays the club): ' END$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure)) IS DISTINCT FROM '2ee4f9c52a8046d98b8da628b3adf311' THEN RAISE EXCEPTION 'promo_postimage_changed_1'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '28efc40d2085ffb393684c165141fac2' THEN RAISE EXCEPTION 'promo_preimage_changed_2'; END IF;
 src:=replace(src,$old$'rakeback_credit','net_before_advances','prior_advance_to_union'$old$,$new$'rakeback_credit','union_promo_credit','promo_credit_carried','net_before_advances','prior_advance_to_union'$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_messenger_invoice_row(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'a59684d3124cc1fc9ba6ee32c7e0fb83' THEN RAISE EXCEPTION 'promo_postimage_changed_2'; END IF;
END $install$;

DO $install$
DECLARE src text:=pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure);
BEGIN
 IF md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '220dc321f424258e77190fdd69bfab9b' THEN RAISE EXCEPTION 'promo_preimage_changed_3'; END IF;
 src:=replace(src,$old$'rakeback_credit','net_before_advances','prior_advance_to_union'$old$,$new$'rakeback_credit','union_promo_credit','promo_credit_carried','net_before_advances','prior_advance_to_union'$new$);
 EXECUTE src;
 IF md5(pg_get_functiondef('public.fn_messenger_weekly_club_details(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'ab6e2311ac5d6f9a7d65eb90c3f66248' THEN RAISE EXCEPTION 'promo_postimage_changed_3'; END IF;
END $install$;
COMMIT;
