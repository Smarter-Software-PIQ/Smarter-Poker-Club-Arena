-- Owner authorization 2026-12-28 UTC, 01a2b362-c1f5-79f1-8d13-53fa599781d4.
-- This is new player promotion funding, not settlement of any past hand.
-- The retired bank funding routine has no counterparty. The current promo
-- send pays OUT of this wallet. Use the union treasury transfer convention
-- with one canonical leg and two immutable wallet receipts, no BBJ or rake.
-- Test by changing only v_probe to true in this DO block. The final exception
-- forces rollback after deferred accounting checks. Replays must match both
-- receipts and the original ledger identity. A partial or competing transfer
-- aborts. A live wallet can change between rehearsal and installation.
-- @live-proof: (SELECT count(*)=1 FROM public.chip_ledger l JOIN public.union_wallet_transactions d ON d.id=l.correlation_id JOIN public.union_wallet_transactions c ON c.id=md5(l.idempotency_key||':credit')::uuid WHERE l.idempotency_key='midway:bank-to-promo:01a2b362:90819' AND l.union_id='fade0000-0000-0000-0000-000000000001' AND l.from_entity_id=l.union_id AND l.to_entity_id=l.union_id AND l.from_type='union_bank' AND l.to_type='union_wallet' AND l.from_label='union_wallets.chip_balance' AND l.to_label='union_wallets.promo_wallet' AND l.category='treasury_transfer' AND l.amount=908.19 AND d.union_id=l.union_id AND c.union_id=l.union_id AND d.amount=l.amount AND c.amount=l.amount AND d.direction='debit' AND c.direction='credit' AND d.wallet='chip_balance' AND c.wallet='promo_wallet' AND c.balance_after=l.post_to_balance AND d.balance_after=l.post_from_balance AND l.pre_from_balance-l.post_from_balance=l.amount AND l.post_to_balance-l.pre_to_balance=l.amount)
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
DO $transfer$
DECLARE
  v_probe constant boolean := false;
  u constant uuid := 'fade0000-0000-0000-0000-000000000001';
  k constant text := 'midway:bank-to-promo:01a2b362:90819';
  amt constant numeric := 908.19;
  op constant uuid := md5(k||':debit')::uuid;
  note constant text := 'Midway Union main bank to player promotions. Owner allocation '||k;
  b numeric;
  p numeric;
  b1 numeric;
  p1 numeric;
  saved jsonb;
BEGIN
  PERFORM set_config('lock_timeout','1s',true);
  PERFORM pg_advisory_xact_lock(hashtextextended('union-wallet:'||u::text,0));
  IF NOT EXISTS(SELECT FROM public.unions WHERE id=u AND name='Midway Union') THEN
    -- A restored schema may share the hosted cluster name, but has no
    -- Midway accounts or historical supply. Never accept a partial identity.
    IF NOT EXISTS(SELECT FROM public.unions WHERE id=u OR name='Midway Union')
       AND NOT EXISTS(SELECT FROM public.union_wallets WHERE union_id=u)
       AND NOT EXISTS(SELECT FROM public.ca_supply_snapshots WHERE id=942) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'Midway Union missing';
  END IF;
  SELECT chip_balance,promo_wallet INTO STRICT b,p FROM public.union_wallets
   WHERE union_id=u FOR UPDATE;
  IF (SELECT count(*)=1 FROM public.chip_ledger l JOIN public.union_wallet_transactions d ON d.id=l.correlation_id JOIN public.union_wallet_transactions c ON c.id=md5(l.idempotency_key||':credit')::uuid WHERE l.idempotency_key='midway:bank-to-promo:01a2b362:90819' AND l.union_id='fade0000-0000-0000-0000-000000000001' AND l.from_entity_id=l.union_id AND l.to_entity_id=l.union_id AND l.from_type='union_bank' AND l.to_type='union_wallet' AND l.from_label='union_wallets.chip_balance' AND l.to_label='union_wallets.promo_wallet' AND l.category='treasury_transfer' AND l.amount=908.19 AND d.union_id=l.union_id AND c.union_id=l.union_id AND d.amount=l.amount AND c.amount=l.amount AND d.direction='debit' AND c.direction='credit' AND d.wallet='chip_balance' AND c.wallet='promo_wallet' AND c.balance_after=l.post_to_balance AND d.balance_after=l.post_from_balance AND l.pre_from_balance-l.post_from_balance=l.amount AND l.post_to_balance-l.pre_to_balance=l.amount) THEN RETURN; END IF;
  IF b IS NULL OR p IS NULL OR b<amt OR p<0 OR b='NaN'::numeric OR p='NaN'::numeric THEN
    RAISE EXCEPTION 'Midway balances invalid or insufficient';
  END IF;
  IF EXISTS(SELECT FROM public.chip_ledger WHERE from_entity_id=u AND from_type='union_bank'
    AND amount=amt AND created_at>='2026-12-28 04:23Z' AND to_label='union_wallets.promo_wallet') THEN
    RAISE EXCEPTION 'Possible competing allocation';
  END IF;

  -- Use the same single-leg subwallet convention as fn_spin_reserve_wallet_fund.
  saved := public.fn_ca_ledger_declaration_save(ARRAY['union_wallets']);
  PERFORM public.fn_ca_declare_ledger('treasury_transfer','union_bank',u,NULL,k,ARRAY['union_wallets']);
  UPDATE public.union_wallets
     SET chip_balance=chip_balance-amt, promo_wallet=promo_wallet+amt, updated_at=now()
   WHERE union_id=u AND chip_balance>=amt
   RETURNING chip_balance,promo_wallet INTO STRICT b1,p1;
  PERFORM public.fn_ca_ledger_declaration_restore(saved);
  IF (b1,p1) IS DISTINCT FROM (b-amt,p+amt) THEN RAISE EXCEPTION 'Transfer mismatch'; END IF;

  INSERT INTO public.chip_ledger
   (performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
    amount,category,union_id,description,idempotency_key,correlation_id,
    pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
  VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','union_bank',u,'union_wallets.chip_balance',
    'union_wallet',u,'union_wallets.promo_wallet',amt,'treasury_transfer',u,note,k,op,b,b1,p,p1);

  INSERT INTO public.union_wallet_transactions
    (id,union_id,wallet,direction,amount,balance_after,tx_type,notes)
  VALUES (op,u,'chip_balance','debit',amt,b1,'bank_to_promo',note),
         (md5(k||':credit')::uuid,u,'promo_wallet','credit',amt,p1,'bank_to_promo',note);
  IF NOT (SELECT count(*)=1 FROM public.chip_ledger l JOIN public.union_wallet_transactions d ON d.id=l.correlation_id JOIN public.union_wallet_transactions c ON c.id=md5(l.idempotency_key||':credit')::uuid WHERE l.idempotency_key='midway:bank-to-promo:01a2b362:90819' AND l.union_id='fade0000-0000-0000-0000-000000000001' AND l.from_entity_id=l.union_id AND l.to_entity_id=l.union_id AND l.from_type='union_bank' AND l.to_type='union_wallet' AND l.from_label='union_wallets.chip_balance' AND l.to_label='union_wallets.promo_wallet' AND l.category='treasury_transfer' AND l.amount=908.19 AND d.union_id=l.union_id AND c.union_id=l.union_id AND d.amount=l.amount AND c.amount=l.amount AND d.direction='debit' AND c.direction='credit' AND d.wallet='chip_balance' AND c.wallet='promo_wallet' AND c.balance_after=l.post_to_balance AND d.balance_after=l.post_from_balance AND l.pre_from_balance-l.post_from_balance=l.amount AND l.post_to_balance-l.pre_to_balance=l.amount) THEN RAISE EXCEPTION 'Missing paired receipts'; END IF;
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'ROLLBACK PROOF bank % -> % promo % -> % op %',b,b1,p,p1,op;
  END IF;
END
$transfer$;
COMMIT;
