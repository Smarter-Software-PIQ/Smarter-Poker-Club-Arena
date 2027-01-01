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
