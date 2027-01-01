CREATE OR REPLACE FUNCTION public.fn_diamond_spin_settle_day(p_owner uuid,p_day date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE bucket public.diamond_spin_days;paid jsonb;notice uuid:=gen_random_uuid();target_club uuid;
 total numeric;movement_total bigint;v_net bigint;v_reference text;
 v_bps integer:=public.fn_diamond_spin_profit_burn_bps();v_burn bigint;v_credit bigint;v_burn_op text;v_supply numeric;v_chips numeric;
BEGIN
 IF NOT public.fn_is_service_context() THEN RAISE EXCEPTION 'Daily Diamond Settlement Is Service Managed' USING ERRCODE='42501'; END IF;
 IF p_owner IS NULL OR p_day IS NULL OR p_day>=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date THEN
  RAISE EXCEPTION 'Only A Closed Chicago Business Day Can Settle'; END IF;
 PERFORM 1 FROM public.profiles WHERE id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'The Diamond Spin Owner Wallet Is Missing'; END IF;
 SELECT * INTO bucket FROM public.diamond_spin_days WHERE owner_id=p_owner AND day=p_day FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',true,'empty',true,'day',p_day); END IF;
 IF bucket.status='settled' THEN RETURN v_rules || jsonb_build_object('ok',true,'replayed',true,'day',p_day,'net_diamonds',bucket.settled_net,
  'profit_burn',bucket.profit_burn,'profit_burn_bps',bucket.profit_burn_bps,'credited_net',bucket.credited_net,
  'wallet_transaction_id',bucket.wallet_transaction_id,'notification_id',bucket.notification_id); END IF;
 IF public.fn_platform_frozen() THEN RAISE EXCEPTION 'Diamond Settlement Is Paused For Maintenance'; END IF;
 PERFORM public.fn_wheel_repay_owner_advance(p_owner,p_day);
 SELECT * INTO STRICT bucket FROM public.diamond_spin_days WHERE owner_id=p_owner AND day=p_day;
 SELECT COALESCE(sum(amount),0),count(*) INTO total,movement_total FROM public.diamond_spin_movements WHERE owner_id=p_owner AND day=p_day;
 IF total IS DISTINCT FROM bucket.pending_diamonds OR movement_total IS DISTINCT FROM bucket.movement_count THEN
  RAISE EXCEPTION 'Diamond Spin Statement Does Not Match Its Movements'; END IF;
 v_net:=bucket.pending_diamonds::bigint;
 v_burn:=public.fn_diamond_spin_profit_burn(v_net,v_bps);
 v_credit:=v_net-v_burn;
 v_reference:='diamond-spin-day:'||p_owner||':'||p_day;
 v_burn_op:='diamond-spin-burn:'||p_owner||':'||p_day;
 -- Release exactly this day's balance before the canonical wallet writer checks
 -- other days' reserves. All state, register, wallet, statement and notification
 -- commit together. A placeholder transaction ID is replaced below in the same
 -- transaction; no externally visible half-settlement is possible.
 UPDATE public.diamond_spin_days SET status='settling',pending_diamonds=0,settled_net=v_net,
  profit_burn_bps=v_bps,profit_burn=v_burn,
  settled_at=clock_timestamp(),wallet_transaction_id=CASE WHEN v_credit<>0 THEN notice END,notification_id=notice
  WHERE owner_id=p_owner AND day=p_day;
 IF v_burn>0 THEN
  -- The platform's share of a profitable day leaves custody and reaches no
  -- wallet: it is retired in the canonical Mint register, exactly as consumed
  -- inventory already is, so the supply falls by the burn and nothing is burned
  -- by omission. UNIQUE(op_id) makes a second burn for the same day impossible.
  SELECT public.fn_ca_mint_supply('diamonds')-v_burn INTO v_supply;
  INSERT INTO public.ca_mint_ledger(op_id,action,asset,holder_type,holder_id,holder_label,amount,
   balance_before,balance_after,supply_after,reason,performed_by,performed_by_label)
  VALUES(v_burn_op,'burn','diamonds','player',p_owner,
   COALESCE((SELECT username FROM public.profiles WHERE id=p_owner),p_owner::text),v_burn,
   v_net,v_credit,v_supply,format('Diamond Spins Daily Profit Burn (%s%%) For %s',v_bps/100,p_day),
   auth.uid(),COALESCE((SELECT username FROM public.profiles WHERE id=auth.uid()),auth.uid()::text));
 END IF;
 IF v_credit<>0 THEN
  paid:=public.add_diamonds_to_balance(p_owner,v_credit,'transfer',
    'Diamond Spins Daily Net Settlement For '||p_day,v_reference,p_owner);
  IF COALESCE((paid->>'success')::boolean,false) IS NOT TRUE THEN
   RAISE EXCEPTION 'Diamond Spin Settlement Failed: %',COALESCE(paid->>'error','unknown'); END IF;
 END IF;
 SELECT club_id INTO target_club FROM public.diamond_spin_movements WHERE owner_id=p_owner AND day=p_day ORDER BY created_at,id LIMIT 1;
 -- One statement a day, in the app only: '_push' keeps it out of push_outbox
 -- (owner ruling 2026-09-21 R17). The ledger is the record.
 v_chips:=public.fn_diamond_spin_chip_payouts(p_owner,p_day);
 INSERT INTO public.notifications(id,user_id,type,title,message,data,action_url,link)
 VALUES(notice,p_owner,'diamond_spin_settlement','Diamond Spins Daily Statement',
  public.fn_diamond_spin_statement_message(p_day,
   bucket.entry_diamonds+bucket.bonus_diamonds+bucket.mint_entry_diamonds,v_chips,
   bucket.diamond_prizes,bucket.throwables+bucket.time_banks+bucket.rabbit_hunts+bucket.other_expenses,
   v_net,v_bps,v_burn,v_credit),
  jsonb_build_object('day',p_day,'timezone','America/Chicago','net_diamonds',v_net,'profit_burn',v_burn,'profit_burn_bps',v_bps,
   'credited_net',v_credit,'club_id',target_club,'wallet_transaction_id',paid->>'transaction_id','burn_op_id',CASE WHEN v_burn>0 THEN v_burn_op END,
   'statement_version',2,'diamonds_collected',bucket.entry_diamonds+bucket.bonus_diamonds+bucket.mint_entry_diamonds,
   'chip_payouts',v_chips,'diamond_prizes',bucket.diamond_prizes,
   'inventory_cost_diamonds',bucket.throwables+bucket.time_banks+bucket.rabbit_hunts+bucket.other_expenses,
   '_push','ledger_only'),
  '/hub/club-arena/clubs/'||target_club||'/diamond-games-operations',
  '/hub/club-arena/clubs/'||target_club||'/diamond-games-operations');
 -- The legal open-to-settled transition is performed once by the actual writer;
 -- finalized receipts are never updated afterward (trigger recognizes this local phase).
 UPDATE public.diamond_spin_days SET status='settled',wallet_transaction_id=(paid->>'transaction_id')::uuid
 WHERE owner_id=p_owner AND day=p_day;
 RETURN jsonb_build_object('ok',true,'day',p_day,'net_diamonds',v_net,'profit_burn',v_burn,'profit_burn_bps',v_bps,'credited_net',v_credit,
  'wallet_transaction_id',paid->>'transaction_id','notification_id',notice);
END $$;
