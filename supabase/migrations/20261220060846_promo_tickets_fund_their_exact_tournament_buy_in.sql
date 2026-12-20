-- A ticket paid from a promo wallet funds the entire entry even when cash is available.
-- Reuse its original escrow release, grant, event lots and fee record. Ordinary wallet
-- entries retain their cash-first order. No historical receipts are rewritten.
-- @replaces-md5: public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)=8c70cd52877a9097639378472afe66a4
-- @replaces-md5: public.fn_ca_find_cashier_entry_ticket_for(uuid,uuid)=5c45c1f102d27025d4c1ceab7fc347fd
-- @replaces-md5: public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)=c607430665b9d26b7cdf343723b8d3b5
-- @replaces-md5: public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)=06da96adafa45045f035fe1197418311
-- @replaces-md5: public.fn_ca_promo_integrity_on_funding()=7cb592398a092fc475ed1ad6b0ba773c
-- @replaces-md5: public.fn_ca_promo_profit_on_funding()=30b5ecfff192990faad350cfa005d7c3
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure)) = '637e4cfd181046280b0203fe0d8aa0d1' AND md5(pg_get_functiondef('public.fn_ca_find_cashier_entry_ticket_for(uuid,uuid)'::regprocedure)) = '4e661feabc06a4c723be153dd18b548b' AND md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) = '55f6da4fdfcf969770019086ca6c969e' AND md5(pg_get_functiondef('public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)'::regprocedure)) = 'd07ede85479193db67d8e78d12bd3222' AND md5(pg_get_functiondef('public.fn_ca_promo_integrity_on_funding()'::regprocedure)) = '4900c8110d01449f1de8cca15dbf368c' AND md5(pg_get_functiondef('public.fn_ca_promo_profit_on_funding()'::regprocedure)) = 'e482bddfcdef5e0439baa9d5abb4821f'

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure);
  IF md5(d) <> '8c70cd52877a9097639378472afe66a4' THEN RAISE EXCEPTION 'Unexpected fn_cashier_promo_ticket_send(uuid,uuid,numeric,text) preimage'; END IF;
  d := replace(d, $old$where ct.metadata ->> 'idempotency_key' = v_key$old$,
$new$where ct.metadata ? 'idempotency_key' and ct.metadata ->> 'idempotency_key' = v_key$new$);
  d := replace(d, $old$or not (v_prior.transaction_type = 'tournament_ticket_issue'
               or (v_prior.transaction_type = 'promo_wallet_send'
                   and v_prior.metadata ->> 'destination' = 'tournament_ticket'))$old$,
$new$or v_prior.transaction_type is distinct from 'promo_wallet_send'
       or v_prior.metadata ->> 'destination' is distinct from 'tournament_ticket'$new$);
  d := replace(d, $old$'play_through_subject', true,$old$,
$new$'play_through_subject', true,
       'promo_chip_play', true,$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure)) IS DISTINCT FROM '637e4cfd181046280b0203fe0d8aa0d1' THEN
    RAISE EXCEPTION 'Unexpected fn_cashier_promo_ticket_send(uuid,uuid,numeric,text) postimage';
  END IF;

  d := pg_get_functiondef('public.fn_ca_find_cashier_entry_ticket_for(uuid,uuid)'::regprocedure);
  IF md5(d) <> '5c45c1f102d27025d4c1ceab7fc347fd' THEN RAISE EXCEPTION 'Unexpected fn_ca_find_cashier_entry_ticket_for(uuid,uuid) preimage'; END IF;
  d := replace(d, $old$'ticket_kind','cashier_entry_ticket');$old$,
$new$'ticket_kind','cashier_entry_ticket',
    'promo_chip_buy_in', EXISTS (
      SELECT 1 FROM public.chip_ledger l
       WHERE l.to_entity_id=v_tk.id AND l.to_type='escrow'
         AND l.from_type='promo_wallet' AND l.from_entity_id=v_tk.issued_by
         AND l.club_id=v_tk.club_id AND l.amount=v_tk.value
         AND l.category='ticket_issue' AND COALESCE(l.status,'posted')='posted'));$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_find_cashier_entry_ticket_for(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '4e661feabc06a4c723be153dd18b548b' THEN
    RAISE EXCEPTION 'Unexpected fn_ca_find_cashier_entry_ticket_for(uuid,uuid) postimage';
  END IF;

  d := pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure);
  IF md5(d) <> 'c607430665b9d26b7cdf343723b8d3b5' THEN RAISE EXCEPTION 'Unexpected fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid) preimage'; END IF;
  d := replace(d, $old$  v_redeem_ledger_id uuid;$old$,
$new$  v_redeem_ledger_id uuid;
  v_grant uuid;
  v_previous_receipt text := current_setting('app.ca_promo_ticket_receipt',true);$new$);
  d := replace(d, $old$    INSERT INTO public.chip_transactions($old$,
$new$    -- Scope the lookup to this issuer and club. Free text notes never fund an entry.
    SELECT ct.* INTO v_issue FROM public.chip_transactions ct
     WHERE ct.club_id=v_tk.club_id AND ct.from_user_id=v_tk.issued_by
       AND ct.transaction_type='promo_wallet_send'
       AND ct.metadata->>'destination'='tournament_ticket'
       AND ct.metadata->>'ticket_id'=v_tk.id::text
     LIMIT 1;
    IF (v_issue.id IS NOT NULL) IS DISTINCT FROM EXISTS (
      SELECT 1 FROM public.chip_ledger l
       WHERE l.to_entity_id=v_tk.id AND l.to_type='escrow'
         AND l.from_type='promo_wallet' AND l.from_entity_id=v_tk.issued_by
         AND l.club_id=v_tk.club_id AND l.amount=v_tk.value
         AND l.category='ticket_issue' AND COALESCE(l.status,'posted')='posted'
    ) THEN RAISE EXCEPTION 'promo_ticket_issue_ledger_mismatch'; END IF;
    IF v_issue.id IS NOT NULL AND (v_issue.amount IS DISTINCT FROM v_tk.value
       OR v_issue.to_user_id IS DISTINCT FROM v_uid) THEN
      RAISE EXCEPTION 'promo_ticket_receipt_mismatch';
    END IF;
    INSERT INTO public.chip_transactions($new$);
  d := replace(d, $old$'target_tournament_id',p_tournament_id,$old$,
$new$'target_tournament_id',p_tournament_id,
        'promo_chip_buy_in',v_issue.id IS NOT NULL,
        'ticket_issue_transaction_id',v_issue.id,$new$);
  d := replace(d, $old$    SELECT ct.* INTO v_issue
      FROM public.chip_transactions ct
     WHERE ct.transaction_type='promo_wallet_send'
       AND ct.metadata->>'destination'='tournament_ticket'
       AND ct.metadata->>'ticket_id'=v_tk.id::text
     LIMIT 1;
    IF FOUND THEN$old$,
$new$    IF v_issue.id IS NOT NULL THEN$new$);
  d := replace(d, $old$        PERFORM public.fn_ca_promo_play_through_record_grant($old$,
$new$        IF v_redeem_ledger_id IS NULL THEN RAISE EXCEPTION 'missing_promo_ticket_ledger'; END IF;
        v_grant := public.fn_ca_promo_play_through_record_grant($new$);
  d := replace(d, $old$          NULL
        );
      END IF;$old$,
$new$          NULL
        );
        IF v_grant IS NULL THEN RAISE EXCEPTION 'missing_promo_ticket_grant'; END IF;
      ELSIF v_issue.metadata->>'play_through_subject'='true' THEN
        RAISE EXCEPTION 'promo_ticket_enforcement_unavailable';
      END IF;$new$);
  d := replace(d, $old$    -- (b) The ordinary entry door, paid from that same wallet.$old$,
$new$    -- The receipt identifies this one grant during the synchronous ledger debit.
    PERFORM set_config('app.ca_promo_ticket_receipt',
      CASE WHEN v_grant IS NULL THEN '' ELSE v_receipt::text END,true);
    -- (b) The ordinary entry door, paid from that same wallet.$new$);
  d := replace(d, $old$    -- (c) The wallet nets$old$,
$new$    PERFORM set_config('app.ca_promo_ticket_receipt',COALESCE(v_previous_receipt,''),true);
    IF v_grant IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.ca_promo_event_principal_lots lot
      JOIN public.ca_promo_entry_fee_funding f ON f.charge_ledger_id=lot.charge_ledger_id
      WHERE lot.grant_id=v_grant AND lot.tournament_id=p_tournament_id
        AND lot.original_amount=v_tk.value AND f.promo_amount=v_tk.value
        AND f.charge_amount=v_tk.value AND f.user_id=v_uid AND f.club_id=v_tk.club_id
    ) THEN RAISE EXCEPTION 'promo_ticket_buy_in_not_fully_funded'; END IF;

    -- (c) The wallet nets$new$);
  d := replace(d, $old$'ticket_kind','cashier_entry_ticket','redeem_transaction_id',v_receipt,$old$,
$new$'ticket_kind','cashier_entry_ticket','redeem_transaction_id',v_receipt,
    'promo_chip_buy_in',v_issue.id IS NOT NULL,$new$);
  d := replace(d, $old$'ok',true,'replayed',true,'ticket_id',v_tk.id,$old$,
$new$'ok',true,'replayed',true,'ticket_id',v_tk.id,
        'promo_chip_buy_in',COALESCE((SELECT ct.metadata->>'promo_chip_buy_in'='true'
          FROM public.chip_transactions ct WHERE ct.id=v_receipt),false),$new$);
  d := replace(d, $old$      'Tournament Ticket Used For Entry',v_after_credit,$old$,
$new$      CASE WHEN v_issue.id IS NOT NULL THEN 'Promo Chip Buy-In' ELSE 'Tournament Ticket Used For Entry' END,v_after_credit,$new$);
  d := replace(d, $old$      'Tournament Ticket Used For Entry',v_after_credit);$old$,
$new$      CASE WHEN v_issue.id IS NOT NULL THEN 'Promo Chip Buy-In' ELSE 'Tournament Ticket Used For Entry' END,v_after_credit);$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '55f6da4fdfcf969770019086ca6c969e' THEN
    RAISE EXCEPTION 'Unexpected fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid) postimage';
  END IF;

  d := pg_get_functiondef('public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)'::regprocedure);
  IF md5(d) <> '06da96adafa45045f035fe1197418311' THEN RAISE EXCEPTION 'Unexpected fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric) preimage'; END IF;
  d := replace(d, $old$DECLARE l public.chip_ledger%ROWTYPE;$old$,
$new$DECLARE ticket_receipt uuid; ticket_grant uuid;
 l public.chip_ledger%ROWTYPE;$new$);
  d := replace(d, $old$  requested:=LEAST(locked,GREATEST(l.amount-GREATEST(p_before-locked,0),0));$old$,
$new$  IF p_kind='event' AND l.category='tournament_buyin' THEN
   ticket_receipt:=NULLIF(current_setting('app.ca_promo_ticket_receipt',true),'')::uuid;
  END IF;
  IF ticket_receipt IS NOT NULL THEN
   -- A context value alone is never proof. Require the holder's exact admission
   -- receipt, its live grant and the escrow release for this ticket.
   SELECT g.id INTO STRICT ticket_grant FROM public.chip_transactions r
   JOIN public.ca_promo_play_through_grants g
     ON g.source_ref='promo_ticket_redeem:'||(r.metadata->>'ticket_id')
   JOIN public.chip_ledger x ON x.id=g.source_ledger_id
   WHERE r.id=ticket_receipt AND r.transaction_type='tournament_ticket_redeem'
    AND r.metadata->>'reason'='tournament_entry' AND r.metadata->>'promo_chip_buy_in'='true'
    AND r.metadata->>'target_tournament_id'=p_entity::text AND l.to_entity_id=p_entity
    AND r.club_id=l.club_id AND r.to_user_id=l.from_entity_id AND r.amount=l.amount
    AND l.from_type='player_wallet' AND l.to_type='prize_liability'
    AND g.user_id=r.to_user_id AND g.club_id=r.club_id AND g.amount=r.amount
    AND g.source_kind='promo_ticket_redeem' AND g.id=ANY(active_ids)
    AND x.category='ticket_redeem' AND x.from_type='escrow'
    AND x.from_entity_id::text=r.metadata->>'ticket_id' AND x.to_type=l.from_type
    AND x.to_entity_id=r.to_user_id AND x.club_id=r.club_id AND x.amount=l.amount;
   active_ids:=ARRAY[ticket_grant];
   requested:=l.amount;
  ELSE
   requested:=LEAST(locked,GREATEST(l.amount-GREATEST(p_before-locked,0),0));
  END IF;$new$);
  d := replace(d, $old$ INSERT INTO public.ca_promo_funding_custody_receipts$old$,
$new$ IF ticket_receipt IS NOT NULL AND moved IS DISTINCT FROM l.amount THEN
  RAISE EXCEPTION 'incomplete_promo_ticket_principal';
 END IF;
 INSERT INTO public.ca_promo_funding_custody_receipts$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)'::regprocedure)) IS DISTINCT FROM 'd07ede85479193db67d8e78d12bd3222' THEN
    RAISE EXCEPTION 'Unexpected fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric) postimage';
  END IF;

  d := pg_get_functiondef('public.fn_ca_promo_integrity_on_funding()'::regprocedure);
  IF md5(d) <> '7cb592398a092fc475ed1ad6b0ba773c' THEN RAISE EXCEPTION 'Unexpected fn_ca_promo_integrity_on_funding() preimage'; END IF;
  d := replace(d, $old$ n:=public.fn_ca_promo_integrity_move$old$,
$new$ -- Never allocate an unrelated integrity hold on top of a fully funded entry.
 IF NEW.destination_kind='event' AND NEW.principal_moved=NEW.amount THEN n:=0; END IF;
 n:=public.fn_ca_promo_integrity_move$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_promo_integrity_on_funding()'::regprocedure)) IS DISTINCT FROM '4900c8110d01449f1de8cca15dbf368c' THEN
    RAISE EXCEPTION 'Unexpected fn_ca_promo_integrity_on_funding() postimage';
  END IF;

  d := pg_get_functiondef('public.fn_ca_promo_profit_on_funding()'::regprocedure);
  IF md5(d) <> '30b5ecfff192990faad350cfa005d7c3' THEN RAISE EXCEPTION 'Unexpected fn_ca_promo_profit_on_funding() preimage'; END IF;
  d := replace(d, $old$ FOR r IN SELECT x.*$old$,
$new$ -- Leave existing restricted winnings in place when principal paid the whole entry.
 IF NEW.destination_kind='event' AND NEW.principal_moved=NEW.amount THEN leftover:=0; END IF;
 FOR r IN SELECT x.*$new$);
  EXECUTE d;
  IF md5(pg_get_functiondef('public.fn_ca_promo_profit_on_funding()'::regprocedure)) IS DISTINCT FROM 'e482bddfcdef5e0439baa9d5abb4821f' THEN
    RAISE EXCEPTION 'Unexpected fn_ca_promo_profit_on_funding() postimage';
  END IF;
END $patch$;

-- @probe-exempt: public.fn_ca_promo_integrity_on_funding Trigger on funding receipts, executed by the native ticket fixture.
-- @probe-exempt: public.fn_ca_promo_profit_on_funding Trigger on funding receipts, executed by the native ticket fixture.
-- @probe-for: public.fn_cashier_promo_ticket_send
-- @probe-for: public.fn_ca_find_cashier_entry_ticket_for
-- @probe-for: public.fn_ca_use_cashier_entry_ticket
-- @probe-for: public.fn_ca_promo_fund_from_balance
DO $probe$
BEGIN
  IF public.fn_cashier_promo_ticket_send(NULL,NULL,NULL,NULL)->>'success' IS DISTINCT FROM 'false'
    OR public.fn_ca_find_cashier_entry_ticket_for(NULL,NULL)->>'ticket_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Invalid ticket request accepted';
  END IF;
  BEGIN
    PERFORM public.fn_ca_use_cashier_entry_ticket(NULL,NULL,NULL);
    RAISE EXCEPTION 'Null admission accepted';
  EXCEPTION WHEN null_value_not_allowed THEN
    IF SQLERRM <> 'tournament, ticket and beneficiary ids are required' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fn_ca_promo_fund_from_balance(gen_random_uuid(),100,'event',gen_random_uuid(),0);
    RAISE EXCEPTION 'Unknown charge accepted';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
