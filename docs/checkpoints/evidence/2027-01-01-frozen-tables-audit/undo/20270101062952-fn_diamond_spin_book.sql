CREATE OR REPLACE FUNCTION public.fn_diamond_spin_book(p_owner uuid,p_club uuid,p_host uuid,p_kind text,p_player uuid,
 p_movement text,p_wide_amount integer,p_operation text,p_description text,p_day date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE d date;prior public.diamond_spin_movements;bucket public.diamond_spin_days;
 balance_now numeric;liability numeric;incoming numeric;h record;move_id uuid;v_supply numeric;
BEGIN
 IF p_owner IS NULL OR p_player IS NULL OR p_wide_amount IS NULL OR p_wide_amount=0 OR p_operation IS NULL THEN
  RAISE EXCEPTION 'Invalid Diamond Spin Movement'; END IF;
 SELECT COALESCE(diamonds,0) INTO balance_now FROM public.profiles WHERE id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'The Diamond Spin Owner Wallet Is Missing'; END IF;
 SELECT * INTO prior FROM public.diamond_spin_movements WHERE operation_id=p_operation;
 IF prior.id IS NOT NULL THEN
  IF (prior.owner_id,prior.club_id,prior.host_id,prior.host_kind,prior.player_id,prior.kind,prior.amount,prior.description)
     IS DISTINCT FROM (p_owner,p_club,p_host,p_kind,p_player,p_movement,p_wide_amount,p_description)
     OR (p_day IS NOT NULL AND p_day IS DISTINCT FROM prior.day) THEN
   RAISE EXCEPTION 'That Diamond Spin Movement Does Not Match Its Receipt'; END IF;
  RETURN jsonb_build_object('success',true,'idempotent',true,'movement_id',prior.id,'day',prior.day);
 END IF;
 SELECT * INTO h FROM public.fn_wheel_host(p_club);
 IF h.host_id IS DISTINCT FROM p_host OR h.host_kind IS DISTINCT FROM p_kind
  OR public.fn_diamond_game_owner(p_host,p_kind) IS DISTINCT FROM p_owner THEN

  IF p_movement<>'diamond_prize' OR p_day IS NULL OR NOT (
   EXISTS(SELECT 1 FROM public.wheel_prize_financing f JOIN public.wheel_card_awards a ON a.id=f.award_id
    WHERE f.owner_id=p_owner AND f.day=p_day AND f.player_id=p_player AND f.club_id=p_club AND f.host_id=p_host
      AND a.host_kind=p_kind AND a.status='picked' AND f.owner_cash=-p_wide_amount
      AND p_operation='wheel-cards:'||f.award_id||':custody' AND p_description='Diamond Spins: Diamonds Cards')
   OR (p_operation='wheel-credit-repayment:'||p_owner||':'||p_day AND p_description='Diamond Spins Owner Advance Repayment'
     AND EXISTS(SELECT 1 FROM public.wheel_owner_credit_repayments c WHERE c.owner_id=p_owner AND c.day=p_day AND c.amount=-p_wide_amount)
     AND EXISTS(SELECT 1 FROM public.diamond_spin_movements m WHERE m.owner_id=p_owner AND m.day=p_day
       AND m.player_id=p_player AND m.club_id=p_club AND m.host_id=p_host AND m.host_kind=p_kind))
  ) THEN RAISE EXCEPTION 'Diamond Spin Custody Does Not Match The Current Host Owner'; END IF;
 END IF;
 d:=COALESCE(p_day,(clock_timestamp() AT TIME ZONE 'America/Chicago')::date);
 IF d>(clock_timestamp() AT TIME ZONE 'America/Chicago')::date THEN RAISE EXCEPTION 'Future Diamond Spin Booking Is Invalid'; END IF;
 INSERT INTO public.diamond_spin_days(owner_id,day) VALUES(p_owner,d) ON CONFLICT DO NOTHING;
 SELECT * INTO bucket FROM public.diamond_spin_days WHERE owner_id=p_owner AND day=d FOR UPDATE;
 IF bucket.status<>'open' THEN RAISE EXCEPTION 'That Diamond Spin Day Is Already Settled'; END IF;
 SELECT COALESCE(sum(GREATEST(-pending_diamonds,0)),0),COALESCE(sum(GREATEST(pending_diamonds,0)),0)
  INTO liability,incoming FROM public.diamond_spin_days WHERE owner_id=p_owner AND day<>d AND status='open';
 IF balance_now<liability+GREATEST(-(bucket.pending_diamonds+p_wide_amount),0) THEN
  RAISE EXCEPTION 'The Owner Must Fund This Diamond Spin Prize'; END IF;
 IF balance_now+incoming+GREATEST(bucket.pending_diamonds+p_wide_amount,0)>9223372036854775807 THEN
  RAISE EXCEPTION 'The Diamond Spin Wallet Has Reached Its Settlement Capacity'; END IF;
 INSERT INTO public.diamond_spin_movements(operation_id,owner_id,day,club_id,host_id,host_kind,player_id,kind,amount,description)
 VALUES(p_operation,p_owner,d,p_club,p_host,p_kind,p_player,p_movement,p_wide_amount,p_description) RETURNING id INTO move_id;
 UPDATE public.diamond_spin_days SET pending_diamonds=pending_diamonds+p_wide_amount,movement_count=movement_count+1,
 entry_diamonds=entry_diamonds+CASE WHEN p_movement='entry' THEN p_wide_amount ELSE 0 END,
 bonus_diamonds=bonus_diamonds+CASE WHEN p_movement='bonus' THEN p_wide_amount ELSE 0 END,
 mint_entry_diamonds=mint_entry_diamonds+CASE WHEN p_movement='mint_entry' THEN p_wide_amount ELSE 0 END,
 diamond_prizes=diamond_prizes-CASE WHEN p_movement='diamond_prize' THEN p_wide_amount ELSE 0 END,
 throwables=throwables-CASE WHEN p_movement='throwable' THEN p_wide_amount ELSE 0 END,
 time_banks=time_banks-CASE WHEN p_movement='time_bank' THEN p_wide_amount ELSE 0 END,
 rabbit_hunts=rabbit_hunts-CASE WHEN p_movement='rabbit_hunt' THEN p_wide_amount ELSE 0 END,
 other_expenses=other_expenses-CASE WHEN p_movement='other_expense' THEN p_wide_amount ELSE 0 END
 WHERE owner_id=p_owner AND day=d;
 IF p_movement IN('throwable','time_bank','rabbit_hunt','other_expense') THEN
  -- Actual consumption retires custody diamonds in the same canonical Mint
  -- register used by the existing inventory debit, without an owner wallet spam leg.
  SELECT public.fn_ca_mint_supply('diamonds')+p_wide_amount INTO v_supply;
  INSERT INTO public.ca_mint_ledger(op_id,action,asset,holder_type,holder_id,holder_label,amount,
   balance_before,balance_after,supply_after,reason,performed_by,performed_by_label)
  VALUES('diamond-spin-custody:'||move_id,'burn','diamonds','player',p_owner,
   COALESCE((SELECT username FROM public.profiles WHERE id=p_owner),p_owner::text),-p_wide_amount,
   bucket.pending_diamonds,bucket.pending_diamonds+p_wide_amount,v_supply,'Diamond Spin Inventory: '||p_description,
   auth.uid(),COALESCE((SELECT username FROM public.profiles WHERE id=auth.uid()),auth.uid()::text));
 END IF;
 RETURN jsonb_build_object('success',true,'movement_id',move_id,'day',d,'pending_diamonds',bucket.pending_diamonds+p_wide_amount);
END $$;
