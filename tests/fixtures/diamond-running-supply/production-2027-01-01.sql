-- Production's own text, from pg_get_functiondef on 2027-01-01: the six Diamond writers before the two
-- migrations that give them the running supply, which pin the md5 of each of these.

CREATE OR REPLACE FUNCTION public.fn_diamond_spin_book(p_owner uuid, p_club uuid, p_host uuid, p_kind text, p_player uuid, p_movement text, p_wide_amount bigint, p_operation text, p_description text, p_day date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
END $function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_spin_settle_day(p_owner uuid, p_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
 IF bucket.status='settled' THEN RETURN jsonb_build_object('ok',true,'replayed',true,'day',p_day,'net_diamonds',bucket.settled_net,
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
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_diamond_sweep_cash_rake(p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_house constant uuid := '00000000-0000-0000-0000-00000000d1a0';
  v_destination text;
  v_sweep uuid := gen_random_uuid();
  v_key text;
  v_total bigint := 0;
  v_rows bigint := 0;
  v_payers bigint := 0;
  v_p record;
  v_wallet bigint;
  v_label text;
  v_burned numeric;
  v_before numeric;
  v_after numeric := NULL;
  v_supply numeric;
  v_diff numeric;
  v_ids bigint[];
BEGIN
  v_destination := public.fn_ca_diamond_economic_text('cash_rake_destination','all');
  v_key := 'poker-cash-rake-sweep:'||v_sweep::text;

  -- Take the unswept rows under lock, oldest first. A second sweep running
  -- beside this one waits here and then finds nothing unswept, so the same
  -- Diamond is never swept twice.
  SELECT COALESCE(array_agg(s.id ORDER BY s.id), ARRAY[]::bigint[]) INTO v_ids FROM (
    SELECT a.id FROM public.ca_diamond_rake_accrual a
     WHERE a.swept_at IS NULL AND a.kind='rake'
     ORDER BY a.id
     FOR UPDATE OF a
  ) s;

  SELECT COALESCE(sum(amount),0), count(*), count(DISTINCT user_id)
    INTO v_total, v_rows, v_payers
    FROM public.ca_diamond_rake_accrual WHERE id = ANY(v_ids);
  IF v_rows = 0 THEN
    RETURN jsonb_build_object('ok',true,'amount',0,'rows',0,'destination',v_destination,
                              'sweep_id',v_sweep,'nothing_to_sweep',true);
  END IF;

  -- ONE REGISTER BURN PER PAYER PER SWEEP, AND NO WALLET JOURNAL ROW
  -- (20261007112751). The rake never sat in profiles.diamonds: it left the
  -- payer's arena custody when the hand settled, and the payer's cash-out is
  -- smaller by exactly that much, so the wallet journal already explains it.
  -- A wallet journal row here would record it a second time and leave
  -- the journal unable to explain the balance (13 wallets, 4,460 Diamonds, the
  -- first six sweeps). The register still retires it from the payer, which is
  -- the first half of R2: the register counts custody Diamonds as the player's.
  SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
    FROM public.ca_mint_ledger WHERE asset='diamonds';
  FOR v_p IN SELECT user_id, sum(amount) AS amount FROM public.ca_diamond_rake_accrual
              WHERE id = ANY(v_ids) GROUP BY user_id ORDER BY user_id LOOP
    SELECT COALESCE(diamonds,0), COALESCE(NULLIF(btrim(username), ''), full_name, id::text)
      INTO v_wallet, v_label FROM public.profiles WHERE id=v_p.user_id;
    v_supply := v_supply - v_p.amount;
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount,
       balance_before, balance_after, supply_after, reason)
    VALUES
      (v_key||':'||v_p.user_id::text, 'burn', 'diamonds', 'player', v_p.user_id,
       COALESCE(v_label, v_p.user_id::text), v_p.amount,
       COALESCE(v_wallet,0), COALESCE(v_wallet,0), v_supply,
       'Diamond cash-game rake retired from this player''s arena custody for the house ('
       ||COALESCE(p_reason,'cash rake sweep')||'). The wallet does not move: the rake left with the table stack.');
  END LOOP;

  -- THE REGISTER MUST HAVE RETIRED EXACTLY WHAT WE SWEPT, from the players
  -- themselves. The same assertion fn_poker_diamond_tournament_settle_fee makes
  -- about its fee, for the same reason: a crossing that only half happened is a
  -- supply break, and it is cheaper to refuse the sweep than to find it later.
  SELECT COALESCE(sum(m.amount),0) INTO v_burned FROM public.ca_mint_ledger m
   WHERE m.asset='diamonds' AND m.action='burn' AND m.holder_type='player'
     AND m.op_id LIKE v_key||':%';
  IF v_burned IS DISTINCT FROM v_total::numeric THEN
    RAISE EXCEPTION 'diamond_cash_rake_not_retired_from_players (% of %)', v_burned, v_total
      USING ERRCODE='P0404';
  END IF;

  IF v_destination = 'ca_diamond_house' THEN
    -- ONE HOUSE WRITE FOR THE WHOLE SWEEP (R4). This is the only place a
    -- Diamond cash rake locks ca_diamond_house row 1.
    INSERT INTO public.ca_diamond_house (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
    SELECT COALESCE(balance,0) INTO v_before FROM public.ca_diamond_house WHERE id=1 FOR UPDATE;
    UPDATE public.ca_diamond_house SET balance=COALESCE(balance,0)+v_total, updated_at=now()
      WHERE id=1 RETURNING balance INTO v_after;
    SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
      FROM public.ca_mint_ledger WHERE asset='diamonds';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount,
       balance_before, balance_after, supply_after, reason)
    VALUES
      (v_key, 'mint', 'diamonds', 'house', c_house, 'the house', v_total, v_before, v_after,
       v_supply+v_total,
       'Diamond cash-game rake banked to the house from the players'' contributions ('
       ||v_rows::text||' hand legs, '||v_payers::text||' payers), B11');
  ELSIF v_destination <> 'retired_from_supply' THEN
    RAISE EXCEPTION 'diamond_cash_rake_destination_has_no_storage:%', v_destination
      USING ERRCODE='22023';
  END IF;

  UPDATE public.ca_diamond_rake_accrual a
     SET swept_at=now(), sweep_id=v_sweep
   WHERE a.id = ANY(v_ids);

  -- THE IDENTITY IS WHOLE AFTERWARDS. Players unchanged, the arena float down by
  -- the swept amount, the house up by it, and the register's two legs cancel.
  SELECT difference INTO v_diff FROM public.fn_ca_diamond_register_vs_supply();
  IF v_diff IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'the Diamond identity is not whole after the cash rake sweep (difference %)', v_diff
      USING ERRCODE='P0404';
  END IF;

  RETURN jsonb_build_object('ok',true,'amount',v_total,'rows',v_rows,'payers',v_payers,
                            'destination',v_destination,'sweep_id',v_sweep,
                            'house_balance_after',v_after);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_journal_profile_deletion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reason text := NULLIF(current_setting('app.ledger_maintenance', true), '');
  v_archived integer := 0;
  v_baseline timestamptz;
  v_attributed numeric := 0;
  v_burn numeric;
BEGIN
  BEGIN
    INSERT INTO public.ca_profile_deletions
      (profile_id, username, is_horse, diamonds, diamond_balance, profile_created_at)
    VALUES
      (OLD.id, OLD.username, OLD.is_horse, OLD.diamonds, OLD.diamond_balance, OLD.created_at);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_profile_deletions could not record deletion of % (%): %',
      OLD.id, OLD.username, SQLERRM;
  END;

  BEGIN
    INSERT INTO public.ca_diamond_journal_archive
      (id, user_id, type, amount, balance_after, description, reference_id, created_at,
       transaction_type, source, metadata, counterparty, issuance_class,
       deleted_profile_id, deletion_reason)
    SELECT t.id, t.user_id, t.type, t.amount, t.balance_after, t.description,
           t.reference_id, t.created_at, t.transaction_type, t.source, t.metadata,
           t.counterparty, t.issuance_class, OLD.id, v_reason
      FROM public.diamond_transactions t
     WHERE t.user_id = OLD.id
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS v_archived = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_diamond_journal_archive could not preserve the journal of % (%): %',
      OLD.id, OLD.username, SQLERRM;
  END;

  -- A balance that leaves with the account has left supply, and so has
  -- anything the register still attributes to the holder. GREATEST is never
  -- less than the balance this trigger burned before 2026-09-05, so the
  -- healthy case is unchanged; it also retires a seed the harness zeroed
  -- outside the journal (18 certification accounts stranded 500 each).
  BEGIN
    SELECT min(created_at) INTO v_baseline
      FROM public.ca_mint_ledger WHERE asset = 'diamonds' AND origin = 'baseline';
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
      INTO v_attributed
      FROM public.ca_mint_ledger
     WHERE asset = 'diamonds' AND holder_type = 'player' AND holder_id = OLD.id
       AND (v_baseline IS NULL OR created_at >= v_baseline);
  EXCEPTION WHEN OTHERS THEN
    v_attributed := 0;
  END;

  v_burn := GREATEST(COALESCE(OLD.diamonds, 0), COALESCE(v_attributed, 0));

  IF v_burn > 0 THEN
    BEGIN
      INSERT INTO public.ca_mint_ledger
        (op_id, action, asset, holder_type, holder_id, holder_label, amount,
         balance_before, balance_after, supply_after, reason, performed_by)
      VALUES
        ('deletion:' || OLD.id::text, 'burn', 'diamonds', 'player', OLD.id, OLD.username,
         v_burn, COALESCE(OLD.diamonds, 0), 0,
         COALESCE(public.fn_ca_mint_supply('diamonds'), 0) - v_burn,
         'profile deleted (retirement recorded by trigger, docs/DIAMOND-ACCOUNTING-STANDARD.md DR5): '
           || 'balance ' || COALESCE(OLD.diamonds, 0)::text
           || ', registered attribution ' || COALESCE(v_attributed, 0)::text
           || ', retired ' || v_burn::text,
         NULL)
      ON CONFLICT (op_id) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'ca_mint_ledger could not record the retirement burn of % (% diamonds): %',
        OLD.id, v_burn, SQLERRM;
    END;
  END IF;

  IF COALESCE(OLD.diamonds, 0) > 0 THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident(
        'DR5:deleted_with_balance',
        CASE WHEN COALESCE(v_reason, '') LIKE 'certification-cleanup:%'
               OR public.fn_ca_is_fixture_account(OLD.id) THEN 'info' ELSE 'warning' END,
        OLD.id, OLD.diamonds, 'profiles DELETE',
        jsonb_build_object('is_horse', OLD.is_horse, 'username', OLD.username,
                           'journal_rows_archived', v_archived,
                           'registered_attribution', v_attributed,
                           'retired', v_burn,
                           'ledger_maintenance', v_reason));
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_poker_diamond_tournament_drain(p_tournament_id uuid, p_bank text, p_amount bigint, p_reason text, p_destination_account text, p_journal_for uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left bigint := p_amount; v_take bigint; v_c record; v_lot record; v_loss bigint;
  v_drained jsonb := '[]'::jsonb; v_req uuid; v_journal uuid; v_wallet bigint; v_name text;
  v_register text; v_label text; v_supply numeric;
  v_ticket uuid; v_ticket_payout uuid;
BEGIN
  IF p_tournament_id IS NULL OR p_bank NOT IN ('prize','fee','bounty') OR p_amount IS NULL OR p_amount < 1 OR p_reason IS NULL
     OR p_destination_account IS NULL OR length(btrim(p_destination_account))=0 THEN
    RAISE EXCEPTION 'invalid_diamond_tournament_drain' USING ERRCODE='22023';
  END IF;
  -- A ticket transfer is neither a wallet credit nor a house burn. Its
  -- destination must be the exact already-authored immutable prize contract.
  IF p_destination_account LIKE 'ticket_escrow:%' THEN
    IF p_journal_for IS NOT NULL OR p_bank IS DISTINCT FROM 'prize'
       OR p_destination_account !~ '^ticket_escrow:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'DIAMOND_VALUE_TICKET_DRAIN_CONTRACT_INVALID' USING ERRCODE='P0404';
    END IF;
    v_ticket:=substring(p_destination_account FROM 15)::uuid;
    SELECT p.id INTO v_ticket_payout
      FROM public.tournament_tickets t JOIN public.tournament_payouts p
        ON p.tournament_id=t.source_satellite_id AND p.user_id=t.holder_id
     WHERE t.id=v_ticket AND t.status='issued' AND t.redemption_mode='tournament_entry_only'
       AND t.source_satellite_id=p_tournament_id AND t.value=p_amount
       AND p.amount=t.value AND p.source='satellite_ticket'
       AND p.metadata->>'ticket_id'=t.id::text
       AND p.metadata->>'ticket_contract'='same_value_entry_v1'
       AND p.metadata->>'asset'='diamonds'
       AND public.fn_poker_diamond_tournament(p_tournament_id)
       AND p_reason='poker-value-ticket-issue:'||t.id::text
     FOR UPDATE OF t;
    IF v_ticket_payout IS NULL THEN
      RAISE EXCEPTION 'DIAMOND_VALUE_TICKET_DRAIN_BACKING_UNPROVEN' USING ERRCODE='P0404';
    END IF;
    IF EXISTS(SELECT 1 FROM public.poker_diamond_tournament_ledger WHERE idempotency_key=p_reason)
       OR EXISTS(SELECT 1 FROM public.poker_diamond_tournament_ledger e
         JOIN public.poker_diamond_movements m ON m.request_id=uuid_in(md5(p_reason||':'||e.custody_id::text)::cstring)
         WHERE e.tournament_id=p_tournament_id AND e.custody_id IS NOT NULL
           AND e.kind IN ('entry','rebuy','reentry','addon','spin_underwrite','overlay')) THEN
      RAISE EXCEPTION 'DIAMOND_VALUE_TICKET_ALREADY_ISSUED' USING ERRCODE='P0404';
    END IF;
  END IF;
  IF public.fn_poker_diamond_tournament_custody(p_tournament_id) < p_amount THEN
    RAISE EXCEPTION 'diamond_tournament_custody_short' USING ERRCODE='P0404';
  END IF;
  SELECT t.name INTO v_name FROM public.tournaments t WHERE t.id=p_tournament_id;
  SET CONSTRAINTS public.zzz_diamond_entry_custody_is_the_entry IMMEDIATE;
  FOR v_c IN
    SELECT c.id, c.user_id, c.balance, c.arena_id,
           (SELECT COALESCE(sum(CASE WHEN p_bank='prize' THEN l.prize_part
                                     WHEN p_bank='bounty' THEN l.bounty_part
                                     ELSE l.fee_part END),0)
              FROM public.poker_diamond_tournament_ledger l
             WHERE l.custody_id=c.id AND l.kind IN ('entry','rebuy','reentry','addon','spin_underwrite','overlay'))
         - (SELECT COALESCE(sum(m.amount),0) FROM public.poker_diamond_movements m
             WHERE m.custody_id=c.id AND m.action='release'
               AND m.request->>'action'='tournament_drain' AND m.request->>'bank'=p_bank) AS held
      FROM public.poker_diamond_custody c
     WHERE c.purpose='tournament_entry' AND c.target_id=p_tournament_id AND c.state<>'released' AND c.balance > 0
     ORDER BY c.created_at, c.id
     FOR UPDATE OF c
  LOOP
    EXIT WHEN v_left = 0;
    CONTINUE WHEN v_c.held <= 0;
    v_take := LEAST(v_left, v_c.held, v_c.balance);
    -- The lots this row holds are consumed for what leaves it, oldest first,
    -- exactly as fn_poker_diamond_settle_cash_hand consumes a lost stack.
    v_loss := v_take;
    FOR v_lot IN
      SELECT l.id, r.amount-r.consumed AS held, greatest(l.issued-l.consumed-l.refunded,0) AS outstanding
        FROM public.poker_diamond_lot_reservations r
        JOIN public.diamond_purchase_lots l ON l.id=r.lot_id
       WHERE r.custody_id=v_c.id AND r.released_at IS NULL
       ORDER BY l.created_at, l.id FOR UPDATE OF l, r
    LOOP
      EXIT WHEN v_loss = 0;
      IF v_lot.held > 0 THEN
        UPDATE public.diamond_purchase_lots
           SET arena_reserved=arena_reserved-LEAST(v_loss,v_lot.held),
               consumed=consumed+LEAST(LEAST(v_loss,v_lot.held),v_lot.outstanding)::integer
         WHERE id=v_lot.id;
        UPDATE public.poker_diamond_lot_reservations SET consumed=consumed+LEAST(v_loss,v_lot.held)
         WHERE custody_id=v_c.id AND lot_id=v_lot.id;
        v_loss := v_loss - LEAST(v_loss,v_lot.held);
      END IF;
    END LOOP;
    -- The journal row the movement carries: the recipient's credit for a
    -- prize or a bounty, which moved that recipient's wallet.
    --
    -- A HOUSE-BOUND DRAIN (a fee, a Spin surplus, a guarantee overlay return)
    -- MOVES NO WALLET, SO IT WRITES NO WALLET JOURNAL ROW (20261007132503).
    -- The Diamonds left the player's wallet once, when the entry was bought
    -- (that arena_deposit row is the wallet's record of it); here they leave
    -- custody for the house. A diamond_transactions row would record the same
    -- Diamonds leaving the wallet a second time, and from 13:03 UTC on
    -- 2026-10-07 it did (four tournament_fee rows, 800 Diamonds). The register
    -- still retires them from the player, because it counts custody Diamonds as
    -- the player's: that burn is written here directly, with the wallet
    -- unchanged on both sides, exactly as fn_ca_diamond_sweep_cash_rake writes
    -- the cash rake (20261007112751).
    IF p_journal_for IS NOT NULL THEN
      v_journal := p_journal_for;
      v_register := NULL;
    ELSIF v_ticket IS NOT NULL THEN
      -- Supply remains player-owned ticket escrow; no wallet or mint row.
      v_journal := NULL;
      v_register := NULL;
    ELSE
      v_journal := NULL;
      v_register := p_reason||':'||v_c.id::text;
      SELECT COALESCE(diamonds,0), COALESCE(NULLIF(btrim(username),''), full_name, id::text)
        INTO v_wallet, v_label FROM public.profiles WHERE id=v_c.user_id;
      IF v_supply IS NULL THEN
        SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
          FROM public.ca_mint_ledger WHERE asset='diamonds';
      END IF;
      v_supply := v_supply - v_take;
      INSERT INTO public.ca_mint_ledger
        (op_id, action, asset, holder_type, holder_id, holder_label, amount,
         balance_before, balance_after, supply_after, reason)
      VALUES
        (v_register, 'burn', 'diamonds', 'player', v_c.user_id, COALESCE(v_label, v_c.user_id::text), v_take,
         COALESCE(v_wallet,0), COALESCE(v_wallet,0), v_supply,
         CASE WHEN p_bank='prize' AND p_reason LIKE 'poker-guarantee-overlay-return:%'
              THEN 'Diamond guarantee overlay returned from this player''s entry custody to the house: '||COALESCE(v_name,'tournament')
              WHEN p_bank='prize'
              THEN 'Diamond Spin surplus returned from this player''s entry custody to the house: '||COALESCE(v_name,'spin')
              ELSE 'Tournament entry fee retired from this player''s entry custody for the house: '||COALESCE(v_name,'tournament') END
         ||'. The wallet does not move: the Diamonds left it when the entry was bought.');
    END IF;
    -- The movement first, then the balance: P0814 (an entry holds exactly its
    -- movements) is checked at the end of this UPDATE, not at commit, because
    -- a row drained twice in one settlement (the fee, then a prize) would
    -- otherwise present its first version against the final movement sum.
    v_req := uuid_in(md5(p_reason||':'||v_c.id::text)::cstring);
    INSERT INTO public.poker_diamond_movements(request_id,custody_id,user_id,action,amount,
      source_account,destination_account,wallet_journal_id,request,receipt)
    VALUES (v_req,v_c.id,v_c.user_id,'release',v_take,'arena_custody:'||v_c.id,p_destination_account,v_journal,
      jsonb_build_object('action','tournament_drain','bank',p_bank,'reason',p_reason,'custody_id',v_c.id,'amount',v_take)
        || CASE WHEN v_ticket IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
             'delivery','satellite_value_ticket','ticket_contract','same_value_entry_v1',
             'ticket_id',v_ticket,'payout_id',v_ticket_payout) END,
      jsonb_build_object('success',true,'custody_id',v_c.id,'amount',v_take,'custody_balance',v_c.balance-v_take,'journal_id',v_journal,
                         'register_op_id',v_register));
    UPDATE public.poker_diamond_custody SET balance=balance-v_take WHERE id=v_c.id;
    v_drained := v_drained || jsonb_build_object('custody_id',v_c.id,'user_id',v_c.user_id,'amount',v_take,'journal_id',v_journal,
                                                 'register_op_id',v_register,'request_id',v_req);
    v_left := v_left - v_take;
  END LOOP;
  SET CONSTRAINTS public.zzz_diamond_entry_custody_is_the_entry DEFERRED;
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'diamond_tournament_custody_short' USING ERRCODE='P0404';
  END IF;
  RETURN v_drained;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_poker_diamond_spin_draw(p_tournament_id uuid, p_launch_id uuid, p_lease_generation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  c_house constant uuid := '00000000-0000-0000-0000-00000000d1a0';
  v_t public.tournaments%ROWTYPE;
  v_k public.poker_diamond_spin_contracts%ROWTYPE;
  v_source public.poker_diamond_spin_reserve_source%ROWTYPE;
  v_saved public.spin_draw_receipts%ROWTYPE;
  v_c public.poker_diamond_custody%ROWTYPE;
  v_p record; v_e record; v_x record; v_d jsonb; v_tier jsonb;
  v_entrants jsonb; v_count bigint; v_distinct bigint; v_rows_held bigint;
  v_b bigint; v_collected bigint; v_worst bigint; v_cover bigint;
  v_total numeric := 0; v_roll numeric; v_acc numeric := 0; v_pick numeric; v_tiers integer;
  v_cents numeric; v_prize bigint; v_residue numeric; v_underwrite bigint := 0; v_surplus bigint := 0;
  v_held_before numeric; v_held_after numeric; v_supply numeric;
  v_share bigint; v_rest bigint; v_take bigint; v_i integer := 0; v_wallet bigint; v_req uuid;
  v_label text; v_register text; v_registers text[] := ARRAY[]::text[]; v_running numeric;
  v_registered numeric; v_legs jsonb := '[]'::jsonb; v_drained jsonb;
  v_blinds jsonb; v_payouts jsonb; v_manifest jsonb; v_hash text; v_receipt jsonb; v_stamped integer;
  v_played_recovery boolean := false; v_recovery jsonb;
BEGIN
  IF p_tournament_id IS NULL OR p_launch_id IS NULL OR p_lease_generation IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_launch_request');
  END IF;
  -- fn_spin_draw_and_settle_atomic proved the lease, the incomplete launch
  -- receipt of this launch and the maintenance freeze, and holds the receipt
  -- and the parent; this arm is reached from there and from nowhere else.
  SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR NOT public.fn_poker_diamond_tournament(p_tournament_id) THEN
    RAISE EXCEPTION 'diamond_asset_required' USING ERRCODE='23514';
  END IF;
  IF v_t.variant IS DISTINCT FROM 'spin' OR upper(COALESCE(v_t.tournament_type,'')) <> 'SPIN'
     OR v_t.max_players IS DISTINCT FROM 3 OR v_t.format_contract IS DISTINCT FROM 'spin-v1'
     OR COALESCE(v_t.buy_in_amount, 0) < 1 OR v_t.buy_in_amount <> trunc(v_t.buy_in_amount)
     OR COALESCE(v_t.buy_in_fee, 0) <> 0 OR COALESCE(v_t.bounty_amount, 0) <> 0
     OR v_t.status IS DISTINCT FROM 'REGISTERING' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_spin_contract');
  END IF;
  v_b := v_t.buy_in_amount::bigint;
  v_collected := 3 * v_b;
  SELECT * INTO v_k FROM public.poker_diamond_spin_contracts k WHERE k.tournament_id = p_tournament_id;
  IF NOT FOUND OR v_k.buy_in IS DISTINCT FROM v_b OR v_k.starting_chips IS DISTINCT FROM v_t.starting_chips
     OR v_k.rule_sha256 IS DISTINCT FROM encode(extensions.digest(v_k.rule_manifest::text, 'sha256'), 'hex') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_contract_missing');
  END IF;

  -- The field: three distinct identities, read in the chip authority's order.
  SELECT count(*), count(DISTINCT p.user_id),
         jsonb_agg(jsonb_build_object('registration_id', p.id, 'user_id', p.user_id) ORDER BY p.user_id, p.id)
    INTO v_count, v_distinct, v_entrants
    FROM public.tournament_players p
   WHERE p.tournament_id = p_tournament_id AND p.status IN ('registered', 'playing');
  -- A DEALT SPIN MAY HAVE ONE PROVEN BUSTED AND VACATED ORIGINAL SEAT, as the
  -- chip authority rules. fn_prove_played_spin_launch_recovery (its Diamond
  -- arm: the three entries in custody, the committed draw and its banks) must
  -- prove the original three paid identities, a persisted hand, two exact
  -- live seats and all three bought stacks conserved; then the field is the
  -- original three, the bust included, and the committed receipt below
  -- replays. A fresh two-player field proves nothing and is refused.
  IF v_count = 2 THEN
    v_recovery := public.fn_prove_played_spin_launch_recovery(p_tournament_id);
    IF COALESCE((v_recovery->>'ok')::boolean, false) THEN
      v_played_recovery := true;
      SELECT count(*), count(DISTINCT p.user_id),
             jsonb_agg(jsonb_build_object('registration_id', p.id, 'user_id', p.user_id) ORDER BY p.user_id, p.id)
        INTO v_count, v_distinct, v_entrants
        FROM public.tournament_players p
       WHERE p.tournament_id = p_tournament_id AND p.status IN ('playing', 'eliminated');
    END IF;
  END IF;
  IF v_count <> 3 OR v_distinct <> 3 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'spin_field_unproven');
  END IF;

  -- A committed result is the answer: a new owner or a newer binary cannot
  -- reroll it or rewrite it, and nothing moves twice.
  SELECT * INTO v_saved FROM public.spin_draw_receipts r WHERE r.tournament_id = p_tournament_id;
  IF FOUND THEN
    IF v_saved.launch_id IS DISTINCT FROM p_launch_id OR v_saved.entrants IS DISTINCT FROM v_entrants THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'spin_receipt_roster_mismatch');
    END IF;
    RETURN v_saved.receipt || jsonb_build_object('replay', true);
  END IF;

  -- Each of the three holds exactly one whole entry of the buy-in, active, in
  -- its own custody, and the event has moved nothing but entries and refunds.
  IF EXISTS (SELECT 1 FROM public.poker_diamond_tournament_ledger l
              WHERE l.tournament_id = p_tournament_id AND l.kind NOT IN ('entry', 'refund')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'spin_paid_entry_unproven');
  END IF;
  FOR v_p IN SELECT p.id, p.user_id FROM public.tournament_players p
              WHERE p.tournament_id = p_tournament_id
                AND (p.status IN ('registered', 'playing')
                     OR (v_played_recovery AND p.status = 'eliminated'))
              ORDER BY p.user_id, p.id LOOP
    SELECT count(*) INTO v_rows_held FROM public.poker_diamond_custody c
     WHERE c.user_id = v_p.user_id AND c.purpose = 'tournament_entry'
       AND c.target_id = p_tournament_id AND c.state <> 'released';
    IF v_rows_held <> 1 THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'spin_paid_entry_unproven');
    END IF;
    SELECT c.* INTO v_c FROM public.poker_diamond_custody c
     WHERE c.user_id = v_p.user_id AND c.purpose = 'tournament_entry'
       AND c.target_id = p_tournament_id AND c.state <> 'released'
     FOR UPDATE;
    IF v_c.state IS DISTINCT FROM 'active' OR v_c.balance IS DISTINCT FROM v_b
       OR v_c.entry_key IS DISTINCT FROM 'entry:' || v_p.id::text
       OR (SELECT count(*) FROM public.poker_diamond_tournament_ledger l WHERE l.custody_id = v_c.id) <> 1
       OR NOT EXISTS (SELECT 1 FROM public.poker_diamond_tournament_ledger l
                       WHERE l.custody_id = v_c.id AND l.kind = 'entry' AND l.user_id = v_p.user_id
                         AND l.registration_id = v_p.id AND l.amount = v_b AND l.prize_part = v_b
                         AND l.bounty_part = 0 AND l.fee_part = 0) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'spin_paid_entry_unproven');
    END IF;
  END LOOP;
  SELECT * INTO v_e FROM public.fn_poker_diamond_tournament_escrow(p_tournament_id);
  IF v_e.prize_balance IS DISTINCT FROM v_collected::numeric OR v_e.bounty_balance <> 0 OR v_e.fee_balance <> 0
     OR public.fn_poker_diamond_tournament_custody(p_tournament_id) IS DISTINCT FROM v_collected THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'spin_entry_escrow_unproven');
  END IF;

  -- The reserve: the authorized source, the cap it was authorized with, and a
  -- balance that covers the whole pinned table. All or nothing: a Diamond Spin
  -- never draws from a table with tiers locked out, so what was advertised is
  -- what is drawn from. Nothing has moved yet, so each refusal is an answer.
  SELECT * INTO v_source FROM public.poker_diamond_spin_reserve_source WHERE id = 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_reserve_source_not_authorized');
  END IF;
  v_worst := v_k.worst_excess;
  v_cover := v_k.required_cover;
  IF v_worst > v_source.max_underwrite_per_spin THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_reserve_over_its_authorized_cap',
      'worst_excess', v_worst, 'max_underwrite_per_spin', v_source.max_underwrite_per_spin);
  END IF;
  INSERT INTO public.ca_diamond_house (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
  SELECT COALESCE(h.balance, 0) INTO v_held_before FROM public.ca_diamond_house h WHERE h.id = 1 FOR UPDATE;
  IF COALESCE(v_held_before, 0) < v_cover THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_reserve_cannot_cover_the_table',
      'required_cover', v_cover, 'source_balance', COALESCE(v_held_before, 0));
  END IF;

  -- THE DRAW: one roll of the database's own cryptographic generator over the
  -- pinned table, the arithmetic fn_spin_draw_multiplier rolls with. The
  -- engine's compiled manifest is not an input.
  SELECT COALESCE(sum((t.value->>'freq')::numeric), 0), count(*)
    INTO v_total, v_tiers FROM jsonb_array_elements(v_k.rule_manifest->'tiers') t;
  v_roll := (('x' || encode(extensions.gen_random_bytes(6), 'hex'))::bit(48)::bigint)::numeric
            / 281474976710656::numeric * v_total;
  FOR v_x IN SELECT t.value, t.ordinality FROM jsonb_array_elements(v_k.rule_manifest->'tiers') WITH ORDINALITY t
              ORDER BY t.ordinality LOOP
    v_acc := v_acc + (v_x.value->>'freq')::numeric;
    IF v_roll < v_acc THEN v_pick := (v_x.value->>'multiplier')::numeric; v_tier := v_x.value; EXIT; END IF;
  END LOOP;
  IF v_pick IS NULL THEN
    v_tier := v_k.rule_manifest->'tiers'->(jsonb_array_length(v_k.rule_manifest->'tiers') - 1);
    v_pick := (v_tier->>'multiplier')::numeric;
  END IF;

  -- THE POOL AT THE UNIT: the multiplier times the buy-in floored to a whole
  -- Diamond, and every leg below is computed from that floored pool, so a
  -- residue could only ever stay with the source. The contract admitted only
  -- tables with none; it is proved here before anything moves.
  v_cents := v_pick * v_b * 100;
  v_prize := public.fn_ca_unit_floor_cents(trunc(v_cents)::bigint, 100) / 100;
  v_residue := v_cents - v_prize * 100;
  IF v_residue <> 0 OR v_prize < 1 THEN
    RAISE EXCEPTION 'diamond_spin_prize_not_whole_at_the_unit: %x at % Diamonds leaves % cents', v_pick, v_b, v_residue
      USING ERRCODE='P0404';
  END IF;

  IF v_prize > v_collected THEN
    -- THE SOURCE UNDERWRITES the pool above the three entries, into the
    -- event's custody before it may launch: a house burn on the register, and
    -- a player-side register mint for each custody share it lands in, split
    -- as evenly as whole Diamonds allow (the remainder to the earliest entries).
    v_underwrite := v_prize - v_collected;
    UPDATE public.ca_diamond_house SET balance = balance - v_underwrite, updated_at = now()
     WHERE id = 1 RETURNING balance INTO v_held_after;
    SELECT COALESCE(SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END), 0) INTO v_supply
      FROM public.ca_mint_ledger m WHERE m.asset = 'diamonds';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount, balance_before, balance_after, supply_after, reason)
    VALUES
      ('poker-spin-underwrite:' || p_tournament_id::text, 'burn', 'diamonds', 'house', c_house, 'the house',
       v_underwrite, v_held_before, v_held_after, v_supply - v_underwrite,
       'Diamond Spin prize pool underwritten from the house into the event custody ('
       || COALESCE(v_t.name, 'spin') || ', ' || v_pick || 'x), DR14 (poker_spin_underwrite)');
    SET CONSTRAINTS public.zzz_diamond_entry_custody_is_the_entry IMMEDIATE;
    v_running := v_supply - v_underwrite;
    v_share := v_underwrite / 3;
    v_rest := v_underwrite % 3;
    FOR v_c IN SELECT c.* FROM public.poker_diamond_custody c
                WHERE c.purpose = 'tournament_entry' AND c.target_id = p_tournament_id AND c.state = 'active'
                ORDER BY c.created_at, c.id FOR UPDATE LOOP
      v_i := v_i + 1;
      v_take := v_share + CASE WHEN v_i <= v_rest THEN 1 ELSE 0 END;
      CONTINUE WHEN v_take = 0;
      -- The wallet does not move: the share lands in custody and is paid out
      -- only as a prize. SO IT WRITES NO WALLET JOURNAL ROW (20261007132503);
      -- the register counts custody Diamonds as the player's, so the share is
      -- minted to the player there, directly, with the wallet unchanged on
      -- both sides. Not the earn ledger either (a prize pool is not a reward
      -- any daily cap may shorten).
      SELECT COALESCE(pr.diamonds, 0), COALESCE(NULLIF(btrim(pr.username), ''), pr.full_name, pr.id::text)
        INTO v_wallet, v_label FROM public.profiles pr WHERE pr.id = v_c.user_id;
      v_register := 'poker-spin-underwrite:' || p_tournament_id::text || ':' || v_c.id::text;
      v_running := v_running + v_take;
      INSERT INTO public.ca_mint_ledger
        (op_id, action, asset, holder_type, holder_id, holder_label, amount, balance_before, balance_after, supply_after, reason)
      VALUES (v_register, 'mint', 'diamonds', 'player', v_c.user_id, COALESCE(v_label, v_c.user_id::text), v_take,
        v_wallet, v_wallet, v_running,
        'Diamond Spin prize pool underwritten by the house into this player''s entry custody: ' || COALESCE(v_t.name, 'spin')
          || ' drew ' || v_pick || 'x. Paid out only as prizes; the wallet does not move.');
      v_registers := v_registers || v_register;
      v_req := uuid_in(md5('poker-spin-underwrite:' || p_tournament_id::text || ':' || v_c.id::text)::cstring);
      -- The movement first, then the balance (P0814 is checked at the update).
      INSERT INTO public.poker_diamond_movements(request_id, custody_id, user_id, action, amount,
        source_account, destination_account, wallet_journal_id, request, receipt)
      VALUES (v_req, v_c.id, v_c.user_id, 'reserve', v_take, 'house:' || c_house::text, 'arena_custody:' || v_c.id::text,
        NULL,
        jsonb_build_object('action', 'spin_underwrite', 'bank', 'prize', 'tournament_id', p_tournament_id,
                           'custody_id', v_c.id, 'amount', v_take),
        jsonb_build_object('success', true, 'custody_id', v_c.id, 'amount', v_take,
                           'custody_balance', v_c.balance + v_take, 'journal_id', NULL, 'register_op_id', v_register));
      UPDATE public.poker_diamond_custody SET balance = balance + v_take WHERE id = v_c.id;
      INSERT INTO public.poker_diamond_tournament_ledger(tournament_id, arena_id, user_id, custody_id, kind, amount,
        prize_part, bounty_part, fee_part, idempotency_key, wallet_journal_id, request)
      VALUES (p_tournament_id, v_t.club_id, v_c.user_id, v_c.id, 'spin_underwrite', v_take, v_take, 0, 0,
        'poker-spin-underwrite:' || p_tournament_id::text || ':' || v_c.id::text, NULL,
        jsonb_build_object('kind', 'spin_underwrite', 'multiplier', v_pick, 'source', 'house', 'request_id', v_req,
                           'register_op_id', v_register));
      v_legs := v_legs || jsonb_build_array(jsonb_build_object('custody_id', v_c.id, 'user_id', v_c.user_id,
                  'amount', v_take, 'journal_id', NULL, 'register_op_id', v_register, 'leg', 'spin_underwrite'));
    END LOOP;
    SET CONSTRAINTS public.zzz_diamond_entry_custody_is_the_entry DEFERRED;
    SELECT COALESCE(sum(m.amount), 0) INTO v_registered FROM public.ca_mint_ledger m
     WHERE m.asset = 'diamonds' AND m.action = 'mint' AND m.holder_type = 'player'
       AND m.op_id = ANY (v_registers);
    IF v_registered IS DISTINCT FROM v_underwrite::numeric THEN
      RAISE EXCEPTION 'diamond_spin_underwrite_not_registered_to_players (% of %)', v_registered, v_underwrite
        USING ERRCODE='P0404';
    END IF;
  ELSIF v_prize < v_collected THEN
    -- THE SURPLUS RETURNS to the source: the entries above the pool leave the
    -- prize bank through the drain (each player's share retired from that
    -- player in the register by the drain itself, with no wallet journal row:
    -- the wallet paid it once, at the entry; 20261007132503) and the house is
    -- minted exactly that, as the Phase 8 fee settlement banks a fee.
    v_surplus := v_collected - v_prize;
    v_drained := public.fn_poker_diamond_tournament_drain(p_tournament_id, 'prize', v_surplus,
                   'poker-spin-surplus:' || p_tournament_id::text, 'house', NULL);
    SELECT COALESCE(sum(m.amount), 0) INTO v_registered FROM public.ca_mint_ledger m
     WHERE m.asset = 'diamonds' AND m.action = 'burn' AND m.holder_type = 'player'
       AND m.op_id IN (SELECT d->>'register_op_id' FROM jsonb_array_elements(v_drained) d);
    IF v_registered IS DISTINCT FROM v_surplus::numeric THEN
      RAISE EXCEPTION 'diamond_spin_surplus_not_retired_from_players (% of %)', v_registered, v_surplus
        USING ERRCODE='P0404';
    END IF;
    UPDATE public.ca_diamond_house SET balance = balance + v_surplus, updated_at = now()
     WHERE id = 1 RETURNING balance INTO v_held_after;
    SELECT COALESCE(SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END), 0) INTO v_supply
      FROM public.ca_mint_ledger m WHERE m.asset = 'diamonds';
    INSERT INTO public.ca_mint_ledger
      (op_id, action, asset, holder_type, holder_id, holder_label, amount, balance_before, balance_after, supply_after, reason)
    VALUES
      ('poker-spin-surplus:' || p_tournament_id::text, 'mint', 'diamonds', 'house', c_house, 'the house',
       v_surplus, v_held_before, v_held_after, v_supply + v_surplus,
       'Diamond Spin entries above the drawn prize pool returned from the event custody to the house ('
       || COALESCE(v_t.name, 'spin') || ', ' || v_pick || 'x), DR14 (poker_spin_surplus)');
    FOR v_d IN SELECT d.value FROM jsonb_array_elements(v_drained) d LOOP
      INSERT INTO public.poker_diamond_tournament_ledger(tournament_id, arena_id, user_id, custody_id, kind, amount,
        prize_part, bounty_part, fee_part, idempotency_key, wallet_journal_id, request)
      VALUES (p_tournament_id, v_t.club_id, (v_d->>'user_id')::uuid, (v_d->>'custody_id')::uuid, 'spin_surplus',
        (v_d->>'amount')::bigint, (v_d->>'amount')::bigint, 0, 0,
        'poker-spin-surplus:' || p_tournament_id::text || ':' || (v_d->>'custody_id'), NULL,
        jsonb_build_object('kind', 'spin_surplus', 'multiplier', v_pick, 'destination', 'house',
                           'request_id', v_d->>'request_id', 'register_op_id', v_d->>'register_op_id'));
      v_legs := v_legs || jsonb_build_array(v_d || jsonb_build_object('leg', 'spin_surplus'));
    END LOOP;
  ELSE
    v_held_after := v_held_before;
  END IF;

  -- The banks and the custody agree, at the drawn pool, whole.
  SELECT * INTO v_e FROM public.fn_poker_diamond_tournament_escrow(p_tournament_id);
  IF v_e.prize_balance IS DISTINCT FROM v_prize::numeric OR v_e.bounty_balance <> 0 OR v_e.fee_balance <> 0
     OR public.fn_poker_diamond_tournament_custody(p_tournament_id) IS DISTINCT FROM v_prize THEN
    RAISE EXCEPTION 'diamond_tournament_escrow_disagrees_with_custody' USING ERRCODE='P0404';
  END IF;
  -- An escrow shadow already open follows the legs, as a chip draw's does.
  IF EXISTS (SELECT 1 FROM public.tournament_escrow x WHERE x.tournament_id = p_tournament_id) THEN
    PERFORM public.fn_ca_escrow_apply(p_tournament_id, 'diamond spin reserve',
      p_reserve_out => v_surplus, p_reserve_in => v_underwrite);
  END IF;

  -- THE RECEIPT, in the chip receipt's shape (the engine reads both with one
  -- reader, readFundedSpinDraw), frozen with the code that drew it.
  v_blinds := v_tier->'blind_structure';
  v_payouts := v_tier->'payout_structure';
  v_manifest := v_k.rule_manifest || jsonb_build_object(
    'contract_sha256', v_k.rule_sha256,
    'draw_function_md5', md5(pg_get_functiondef('public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)'::regprocedure)));
  v_hash := encode(extensions.digest(v_manifest::text, 'sha256'), 'hex');
  v_receipt := jsonb_build_object(
    'ok', true, 'replay', false, 'asset', 'diamonds', 'unit_cents', 100,
    'money_path', 'fn_poker_diamond_spin_draw',
    'tournament_id', p_tournament_id, 'launch_id', p_launch_id,
    'multiplier', v_pick, 'prize_pool', v_prize, 'buy_in', v_b, 'starting_chips', v_t.starting_chips,
    'blind_structure', v_blinds, 'payout_structure', v_payouts, 'locked', '[]'::jsonb, 'entrants', v_entrants,
    'rule_manifest', v_manifest, 'rule_sha256', v_hash, 'rule_provenance', 'at_draw',
    'collected', v_collected, 'house_rake', 0, 'underwrite', v_underwrite, 'surplus', v_surplus, 'residue', 0,
    'pool_covered', v_prize, 'operator_shortfall', 0, 'custody_legs', v_legs,
    'reserve_source', v_source.source_account,
    'source_balance_before', v_held_before, 'source_balance_after', v_held_after,
    'draw_inputs', jsonb_build_object('roll', v_roll, 'total_freq', v_total, 'eligible_count', v_tiers,
      'required_cover', v_cover, 'worst_excess', v_worst,
      'max_underwrite_per_spin', v_source.max_underwrite_per_spin, 'reserve_ruling', v_source.ruling));
  INSERT INTO public.spin_draw_receipts(tournament_id, launch_id, lease_generation,
    rule_manifest, rule_sha256, entrants, receipt)
  VALUES (p_tournament_id, p_launch_id, p_lease_generation, v_manifest, v_hash, v_entrants, v_receipt);

  -- The tournament row is the contract the engine, the ladder trigger and the
  -- launch proof read back, stamped in this transaction and read back exactly.
  UPDATE public.tournaments
     SET spin_multiplier   = v_pick,
         prize_pool        = v_prize,
         spin_locked_tiers = '[]'::jsonb,
         blind_structure   = v_blinds::text,
         payout_structure  = v_payouts::text
   WHERE id = p_tournament_id;
  GET DIAGNOSTICS v_stamped = ROW_COUNT;
  IF v_stamped <> 1 OR NOT EXISTS (
       SELECT 1 FROM public.tournaments t
        WHERE t.id = p_tournament_id
          AND t.spin_multiplier IS NOT DISTINCT FROM v_pick
          AND t.prize_pool IS NOT DISTINCT FROM v_prize::numeric
          AND t.spin_locked_tiers IS NOT DISTINCT FROM '[]'::jsonb) THEN
    RAISE EXCEPTION 'Spin % tournament contract did not read back exactly', p_tournament_id USING ERRCODE = 'P0404';
  END IF;
  RETURN v_receipt;
END $function$;
