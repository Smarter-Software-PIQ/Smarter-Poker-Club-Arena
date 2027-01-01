-- Production's own function bodies, unchanged (pg_get_functiondef), read 2027-01-01.
-- md5 atomic_credit_wallet_and_log(uuid,numeric,text,text,uuid,uuid,uuid,text) b50e966db1b932ca567464ba81b319f3
CREATE OR REPLACE FUNCTION public.atomic_credit_wallet_and_log(p_user_id uuid, p_amount numeric, p_category text DEFAULT 'credit'::text, p_description text DEFAULT ''::text, p_table_id uuid DEFAULT NULL::uuid, p_hand_id uuid DEFAULT NULL::uuid, p_related_entity_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_club_id uuid;
  v_inserted integer;
  v_new_balance numeric;
  v_has_club boolean;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO wallet_credit_idempotency (key, user_id, amount)
    VALUES (p_idempotency_key, p_user_id, p_amount)
    ON CONFLICT (key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN RETURN true; END IF;
  END IF;

  -- ZERO-DRIFT phase 5: tournament stacks are play chips and never cash
  -- out to a wallet. Blocked here exactly as in atomic_table_cashout.
  IF p_table_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.tables t WHERE t.id = p_table_id AND t.tournament_id IS NOT NULL) THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'atomic_credit_wallet_and_log:tournament_mint_blocked', 'unauthorized_adjustment', 'info',
      'tourney-cashout-blocked:' || to_char(now(), 'YYYY-MM-DD'),
      p_amount, 0, p_amount, 'ledger', 'tables', p_table_id, NULL,
      NULL, p_table_id, NULL, NULL, NULL, NULL, NULL,
      'a tournament-table stack was about to credit a real wallet via atomic_credit_wallet_and_log - blocked. Tournament chips are play chips. This now blocks EVERY category, not just cashout; the category the caller used is in the metadata.',
      NULL, jsonb_build_object('user_id', p_user_id, 'amount', p_amount, 'category', p_category));
    RETURN true;
  END IF;

  /* ZERO-DRIFT (2026-08-31): tell the club_members ledger writer what this
     credit IS. 'cashout' maps to the table_cashout flow off the felt. */
  PERFORM set_config('app.ledger_category',
    CASE WHEN p_category IN ('cashout') THEN 'table_cashout'
         WHEN p_category IN ('buyin','rake','commission','transfer','rakeback',
                             'settlement','tournament_buyin','tournament_prize',
                             'bounty','refund','addon','rebuy','promo')
              THEN p_category
         ELSE 'player_funding' END, true);
  IF p_table_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_counterparty', 'table_stack', true);
    PERFORM set_config('app.ledger_counterparty_entity', p_table_id::text, true);
  END IF;

  IF p_table_id IS NOT NULL THEN
    -- Hot cashout path: check active seat first so PostgreSQL uses the partial
    -- active-seat index; fall back to historical seats only when the seat was
    -- already vacated (e.g. resolve_pending_addon after seat exit).
    SELECT ts.club_id INTO v_club_id
      FROM table_seats ts
     WHERE ts.table_id = p_table_id
       AND ts.user_id = p_user_id
       AND ts.left_at IS NULL
     ORDER BY ts.joined_at DESC
     LIMIT 1;
    IF v_club_id IS NULL THEN
      SELECT ts.club_id INTO v_club_id
        FROM table_seats ts
       WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id
       ORDER BY ts.joined_at DESC LIMIT 1;
    END IF;
  END IF;
  IF v_club_id IS NULL THEN
    -- A caller that KNOWS which club a credit belongs to says so in
    -- app.ledger_club_id. Rakeback earned at a club is paid into THAT
    -- club's wallet, not into whichever club the player joined first.
    -- Unset - which is every existing caller - is the old behaviour
    -- exactly, because fn_player_home_club ignores a NULL hint.
    v_club_id := public.fn_player_home_club(p_user_id,
      NULLIF(current_setting('app.ledger_club_id', true), '')::uuid);
  END IF;

  IF v_club_id IS NOT NULL THEN
    PERFORM public.fn_ensure_club_wallet(p_user_id, v_club_id);
    UPDATE club_members
       SET chip_balance = COALESCE(chip_balance,0) + p_amount, updated_at = now()
     WHERE user_id = p_user_id AND club_id = v_club_id
     RETURNING chip_balance INTO v_new_balance;
    IF NOT FOUND THEN
      -- A credit is not complete unless its destination balance was written.
      -- Abort before journal rows or a caller's cashout/seat exit can commit.
      RAISE EXCEPTION 'CLUB_CREDIT_DESTINATION_MISSING: player %, club %', p_user_id, v_club_id
        USING ERRCODE = '23503';
    END IF;
  ELSE
    SELECT EXISTS (SELECT 1 FROM club_members m WHERE m.user_id = p_user_id) INTO v_has_club;
    IF v_has_club THEN
      RAISE EXCEPTION 'No club wallet resolves for Club Arena credit to player %', p_user_id;
    END IF;
    UPDATE wallets SET balance = COALESCE(balance,0) + p_amount, updated_at = now()
     WHERE user_id = p_user_id AND wallet_type = 'PLAYER'
     RETURNING balance INTO v_new_balance;
    IF NOT FOUND THEN
      INSERT INTO wallets (user_id, wallet_type, balance, locked_balance)
      VALUES (p_user_id, 'PLAYER', p_amount, 0)
      ON CONFLICT (user_id, wallet_type) DO UPDATE
        SET balance = wallets.balance + p_amount, updated_at = now()
      RETURNING balance INTO v_new_balance;
    END IF;
  END IF;

  IF p_category = 'cashout' THEN
    INSERT INTO wallet_transactions (user_id, wallet_type, type, amount, category,
                                     description, table_id, balance_after)
    VALUES (p_user_id, 'PLAYER', 'credit', p_amount, 'cashout',
            COALESCE(NULLIF(p_description, ''), 'Cash-out to club wallet'),
            p_table_id, v_new_balance);
  END IF;

  IF v_club_id IS NOT NULL THEN
    INSERT INTO chip_transactions (club_id, to_user_id, amount, transaction_type,
                                   notes, table_id, metadata)
    VALUES (v_club_id, p_user_id, p_amount, p_category,
            COALESCE(NULLIF(p_description, ''), 'Wallet credit'), p_table_id,
            CASE WHEN p_category = 'cashout'
                 THEN jsonb_build_object('mirrored_to_wallet', true)
                 ELSE '{}'::jsonb END);
  END IF;

  RETURN true;
END;
$function$;

-- md5 atomic_seat_cashout_locked(uuid,uuid,integer,text) 2a304dc320e7d2383bd9d8cd3494da9f
CREATE OR REPLACE FUNCTION public.atomic_seat_cashout_locked(p_user_id uuid, p_table_id uuid, p_seat_number integer DEFAULT NULL::integer, p_leave_mode text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_seat      record;
  v_stack     numeric;
  v_key       text;
  v_credited  boolean := false;
  v_seat_rows integer;
  v_tournament uuid;
  v_tournament_status text;
  v_engine    boolean;
  v_mode      text;
  v_admin_forced boolean;
  v_enforce   boolean;
  v_chk       jsonb;
  v_receipt   jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    RETURN public.fn_poker_diamond_cashout(p_user_id,p_table_id,p_seat_number);
  END IF;
  v_engine := coalesce(public.fn_caller_is_engine(),false);
  v_mode := CASE WHEN p_leave_mode IN ('voluntary', 'forced') THEN p_leave_mode
                 WHEN p_leave_mode = 'vpip_evicted' THEN 'forced' ELSE NULL END;
  v_admin_forced := (v_mode = 'forced')
                    AND COALESCE(current_setting('app.cash_exit_authority', true), '') = 'club_admin';

  IF NOT v_engine AND NOT v_admin_forced
     AND (auth.uid() IS NULL OR ( auth.uid() <> p_user_id)) THEN
    RAISE EXCEPTION 'Cannot cash out for another user';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text, 0));

  SELECT t.tournament_id INTO v_tournament FROM tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CASHOUT_TABLE_NOT_FOUND' USING ERRCODE = '22023';
  END IF;
  IF v_tournament IS NOT NULL THEN
    SELECT upper(COALESCE(tr.status::text, ''))
      INTO v_tournament_status
      FROM tournaments tr
     WHERE tr.id = v_tournament
       FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM tables WHERE id = p_table_id FOR NO KEY UPDATE;
  END IF;

  IF p_seat_number IS NOT NULL THEN
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id
       AND seat_number = p_seat_number AND left_at IS NULL
     FOR UPDATE; -- @lifecycle-exclusive-lock: pre-existing seat cashout occupancy lock on vacating table_seats row
  ELSE
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL
     ORDER BY joined_at DESC
     LIMIT 1
     FOR UPDATE; -- @lifecycle-exclusive-lock: pre-existing seat cashout occupancy lock on vacating table_seats row
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'stack', 0, 'reason', 'no_active_seat');
  END IF;

  -- Active tournament playing participants never cash out or vacate their live
  -- seat via cash-out doors; tournament departures sit out and blind off until
  -- elimination or tournament completion.
  IF v_tournament IS NOT NULL
     AND COALESCE(v_tournament_status, '') IN (
       'RUNNING', 'FINAL_TABLE', 'PAUSED', 'HAND_FOR_HAND', 'LATE_REG', 'BREAK'
     )
     AND EXISTS (
       SELECT 1
         FROM public.tournament_players tp
        WHERE tp.tournament_id = v_tournament
          AND tp.user_id = p_user_id
          AND tp.status::text = 'playing'
          AND COALESCE(tp.chips, 0) > 0
     ) THEN
    RAISE EXCEPTION
      'TOURNAMENT_PLAYER_STILL_ACTIVE: cannot cash out or vacate live seat for playing tournament participant (tournament %, player %, seat %)',
      v_tournament, p_user_id, v_seat.seat_number
      USING ERRCODE = '55000';
  END IF;

  IF v_tournament IS NULL THEN
    PERFORM 1
      FROM public.lightning_pool_session ps
     WHERE ps.anchor_seat_id = v_seat.id
       AND ps.exited_at IS NULL
     ORDER BY ps.id
     FOR UPDATE;

    PERFORM 1
      FROM smarter_private.lightning_top_up_intents tui
     WHERE tui.table_id = p_table_id
       AND tui.user_id = p_user_id
       AND tui.status = 'pending'
     ORDER BY tui.created_at, tui.request_id
     FOR UPDATE;
  END IF;

  IF v_tournament IS NULL AND (
    v_seat.stack IS NULL OR
    v_seat.stack::text IN ('NaN', 'Infinity', '-Infinity') OR
    v_seat.stack < 0 OR v_seat.stack <> trunc(v_seat.stack, 2)
  ) THEN
    RAISE EXCEPTION 'CASHOUT_INVALID_STACK' USING ERRCODE = '22003';
  END IF;
  v_stack := v_seat.stack;

  v_enforce := v_tournament IS NULL
               AND ((NOT v_engine AND NOT v_admin_forced) OR (v_engine AND v_mode = 'voluntary'));
  IF v_enforce THEN
    v_chk := public.fn_cash_leave_check(p_user_id, p_table_id);
    IF NOT COALESCE((v_chk->>'allowed')::boolean, true) THEN
      RAISE EXCEPTION 'LEAVE_LOCKED:%', COALESCE(v_chk->>'stay_remaining_ms', '0')
        USING HINT = 'Leave available when the stay clock reaches zero';
    END IF;
  END IF;

  v_key := 'cashout:occupancy:' || v_seat.occupancy_id::text;

  IF v_tournament IS NOT NULL THEN
    v_stack := 0;
    v_credited := false;
  ELSIF v_stack > 0 THEN
    PERFORM public.atomic_credit_wallet_and_log(
      p_user_id, v_stack, 'cashout', 'Cash-out from table',
      p_table_id, NULL, NULL, v_key
    );
    v_credited := true;
  END IF;

  UPDATE table_seats
     SET left_at = NOW(), leave_pending = false
   WHERE table_id = p_table_id AND user_id = p_user_id
     AND seat_number = v_seat.seat_number AND left_at IS NULL;
  GET DIAGNOSTICS v_seat_rows = ROW_COUNT;

  IF v_seat_rows = 0 THEN
    RAISE EXCEPTION
      'Cash-out could not vacate the locked seat (table %, player %, seat %)',
      p_table_id, p_user_id, v_seat.seat_number;
  END IF;

  IF v_tournament IS NULL THEN
    PERFORM public.fn_cash_session_close(
      p_user_id, p_table_id, v_stack,
      CASE WHEN v_mode = 'voluntary' THEN 'voluntary'
           WHEN p_leave_mode = 'vpip_evicted' THEN 'vpip_evicted'
           WHEN v_admin_forced THEN 'kicked'
           ELSE 'system' END);
  END IF;

  UPDATE tables
     SET current_players = (
       SELECT count(*) FROM table_seats
        WHERE table_id = p_table_id AND left_at IS NULL)
   WHERE id = p_table_id;

  v_receipt := jsonb_build_object(
    'ok', true, 'stack', v_stack, 'credited', v_credited,
    'seat_number', v_seat.seat_number, 'idempotency_key', v_key,
    'tournament_table', v_tournament IS NOT NULL,
    'occupancy_id',v_seat.occupancy_id,'user_id',p_user_id,'table_id',p_table_id);
  INSERT INTO public.seat_cashout_receipts
    (occupancy_id,user_id,table_id,seat_id,seat_number,receipt)
  VALUES(v_seat.occupancy_id,p_user_id,p_table_id,v_seat.id,v_seat.seat_number,v_receipt);
  RETURN v_receipt;
END;
$function$;

-- md5 atomic_table_addon_before_maintenance_announcement_gate(uuid,uuid,numeric,boolean,text) 759ef7ab5460fb308518eea003b7b5a5
CREATE OR REPLACE FUNCTION public.atomic_table_addon_before_maintenance_announcement_gate(p_user_id uuid, p_table_id uuid, p_amount numeric, p_apply_to_seat boolean DEFAULT true, p_idempotency_key text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_rebuy_minimum numeric;
  v_original_ledger uuid; v_original_wallet uuid; v_original_pending uuid; v_new_balance numeric; v_claimed integer; v_seat_club uuid; v_seat_rows integer;
        v_stack numeric; v_max numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Add-on amount must be positive';
  END IF;

  IF auth.uid() IS NOT NULL AND auth.uid() <> p_user_id THEN
    RAISE EXCEPTION 'Cannot add on for another user';
  END IF;

  PERFORM set_config('app.ledger_category', 'addon', true);
  PERFORM set_config('app.ledger_counterparty', 'table_stack', true);
  PERFORM set_config('app.ledger_counterparty_entity', COALESCE(p_table_id::text, ''), true);

  SELECT ts.club_id, ts.stack INTO v_seat_club, v_stack
    FROM table_seats ts
   WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Player not seated at this table'; END IF;

  -- A zero stack must buy back in for at least 40BB, never a short add-on.
  SELECT greatest(coalesce(t.min_buy_in,0), coalesce(t.big_blind,0)*40)
    INTO v_rebuy_minimum FROM public.tables t WHERE t.id=p_table_id;
  IF v_rebuy_minimum IS NULL OR v_rebuy_minimum<=0 THEN
    RAISE EXCEPTION 'Cash rebuy minimum unavailable' USING ERRCODE='22023';
  END IF;
  IF coalesce(v_stack,0)=0 AND p_amount<v_rebuy_minimum THEN
    RAISE EXCEPTION 'BUYIN_BELOW_MINIMUM: Insufficient chips for rebuy. Minimum is % chips (40BB or table minimum).', v_rebuy_minimum USING ERRCODE='22023';
  END IF;

  /* CHIP CONTINUITY (A0.17, I2): the table maximum is a hard ceiling in the
     database as well as in the engine. Between hands the chips land on the
     seat here; mid-hand resolve_pending_addon already caps at delivery. */
  IF p_apply_to_seat THEN
    SELECT t.max_buy_in INTO v_max FROM tables t WHERE t.id = p_table_id;
    IF v_max IS NOT NULL AND v_max > 0 AND COALESCE(v_stack, 0) + p_amount > v_max THEN
      RAISE EXCEPTION 'BUYIN_ABOVE_MAX: add-on of % would take the stack above the table maximum (%)', p_amount, v_max;
    END IF;
  END IF;

  IF v_seat_club IS NULL THEN
    v_seat_club := public.fn_seat_club_for_user(p_user_id, p_table_id, NULL);
  END IF;
  IF v_seat_club IS NULL THEN
    RAISE EXCEPTION 'No club wallet resolves for this add-on';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    INSERT INTO table_addon_idempotency (key, user_id, table_id, amount, applied_to_seat)
    VALUES (p_idempotency_key, p_user_id, p_table_id, p_amount, p_apply_to_seat)
    ON CONFLICT (key) DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed = 0 THEN
      SELECT chip_balance INTO v_new_balance FROM club_members
       WHERE user_id = p_user_id AND club_id = v_seat_club;
      RETURN v_new_balance;
    END IF;
  END IF;

  PERFORM public.fn_ensure_club_wallet(p_user_id, v_seat_club);

  PERFORM set_config('app.cash_original_debit_ledger','',true);
  UPDATE club_members
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE user_id = p_user_id AND club_id = v_seat_club AND chip_balance >= p_amount
   RETURNING chip_balance INTO v_new_balance;
  v_original_ledger:=NULLIF(current_setting('app.cash_original_debit_ledger',true),'')::uuid;
  IF v_new_balance IS NULL THEN
    RAISE EXCEPTION 'Insufficient club chips for add-on (club %)', v_seat_club;
  END IF;

  IF p_apply_to_seat THEN
    UPDATE table_seats SET stack = stack + p_amount
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL;
    GET DIAGNOSTICS v_seat_rows = ROW_COUNT;
    IF v_seat_rows = 0 THEN
      RAISE EXCEPTION
        'Add-on of % could not be applied: seat vacated mid-add-on (table %, player %)',
        p_amount, p_table_id, p_user_id;
    END IF;
    -- CHIP CONTINUITY: chips landed on the seat -> baseline rises with them.
    PERFORM public.fn_cash_session_add_baseline(p_user_id, p_table_id, p_amount);
  ELSE
    INSERT INTO table_pending_addons (table_id, user_id, amount)
    VALUES (p_table_id, p_user_id, p_amount) RETURNING id INTO v_original_pending;
  END IF;

  INSERT INTO wallet_transactions
    (user_id, wallet_type, type, amount, category, description, table_id, balance_after)
    VALUES (p_user_id, 'PLAYER', 'debit', p_amount, 'addon',
            'Table add-on (club wallet)', p_table_id, v_new_balance) RETURNING id INTO v_original_wallet;

  PERFORM public.fn_cash_record_original_funding('addon',p_idempotency_key::text,p_user_id,p_table_id,
    v_original_ledger,v_original_wallet,v_seat_club,p_amount,v_new_balance,v_original_pending);

  RETURN v_new_balance;
END;
$function$;

-- md5 atomic_table_buyin_before_maintenance_announcement_gate(uuid,uuid,integer,numeric,boolean,uuid,uuid) 6ce3b241e8c5e90b9022bd96ab36e2d8
CREATE OR REPLACE FUNCTION public.atomic_table_buyin_before_maintenance_announcement_gate(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_amount numeric, p_auto_rebuy boolean DEFAULT false, p_club_id uuid DEFAULT NULL::uuid, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_original_ledger uuid; v_original_wallet uuid; v_original_pending uuid;
  v_is_template boolean;
  v_vip_only boolean;
  v_is_vip boolean;
  v_staff boolean;
  v_floor numeric;
  v_effective_min numeric;
  v_max_players integer;
  v_seats_taken integer;
  v_holds integer := 0;
  v_moves integer := 0;
  v_new_balance NUMERIC;
  v_club_id UUID;
  v_union_id UUID;
  v_ban_id UUID;
  v_min_buy_in NUMERIC;
  v_max_buy_in NUMERIC;
  v_tournament_id UUID;
  v_active_tables INT;
  v_seat_club UUID;
  v_max_tables CONSTANT INT := 4;
BEGIN
  PERFORM set_config('app.money_path', 'atomic_table_buyin', true); -- CHIP STANDARD C2: sanctioned seat creator (trg_ca_guard_seat_creation)
    -- THE ONLY IDEMPOTENCY GUARD IN THIS FUNCTION. Do not add a second one.
    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.transaction_idempotency_keys (key, user_id, action, amount)
        VALUES (p_idempotency_key, p_user_id, 'atomic_table_buyin', p_amount) ON CONFLICT (key) DO NOTHING;
        IF NOT FOUND THEN
            RETURN;
        END IF;
    END IF;
  -- ── A DEAD SESSION MOVES NO MONEY (Dan 2026-09-03) ────────────────────
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again'
      USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR ( auth.uid() <> p_user_id)) THEN
    RAISE EXCEPTION 'Cannot buy in for another user';
  END IF;

  /* ZERO-DRIFT (2026-08-31): declare the ledger context so the wallet debit
     journals as a buy-in against the table, not an anonymous adjustment. */
  PERFORM set_config('app.ledger_category', 'buyin', true);
  PERFORM set_config('app.ledger_counterparty', 'table_stack', true);
  PERFORM set_config('app.ledger_counterparty_entity', COALESCE(p_table_id::text, ''), true);

  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text, 0));

  SELECT t.club_id, c.union_id, t.min_buy_in, t.max_buy_in, COALESCE(t.max_players, 0),
         COALESCE(t.is_vip_only, false), COALESCE(t.is_template, false), t.tournament_id
    INTO v_club_id, v_union_id, v_min_buy_in, v_max_buy_in, v_max_players,
         v_vip_only, v_is_template, v_tournament_id
    FROM tables t LEFT JOIN clubs c ON c.id = t.club_id
   WHERE t.id = p_table_id LIMIT 1;

  IF v_is_template THEN
    RAISE EXCEPTION 'IS_TEMPLATE: this is a saved table template, not a live game';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Invalid buy-in amount';
  END IF;
  IF v_min_buy_in IS NOT NULL AND v_min_buy_in > 0 AND p_amount < v_min_buy_in THEN
    RAISE EXCEPTION 'Buy-in below table minimum (min %)', v_min_buy_in;
  END IF;
  IF v_tournament_id IS NULL THEN
    v_floor := public.fn_cash_rejoin_floor(p_user_id, p_table_id);
  END IF;
  IF v_max_buy_in IS NOT NULL AND v_max_buy_in > 0
     AND p_amount > GREATEST(v_max_buy_in, COALESCE(v_floor, 0)) THEN
    RAISE EXCEPTION 'Buy-in above table maximum (max %)', v_max_buy_in;
  END IF;

  /* CHIP CONTINUITY (2026-09-04, I7): the rejoin floor. Keyed on club +
     variant + sb + bb, never on this table, so it follows the player to any
     table of the same game in this club and to no other game (A0.7-A0.10).
     effective_min = min(table.max, max(table.min, required)). This replaces
     the per-table opt-in column block that stood here. */
  IF v_tournament_id IS NULL THEN
    v_floor := public.fn_cash_rejoin_floor(p_user_id, p_table_id);
    IF v_floor IS NOT NULL THEN
      v_effective_min := GREATEST(COALESCE(v_min_buy_in, 0), v_floor);
      -- A full returning stack is allowed above the ordinary maximum.
      IF p_amount < v_effective_min THEN
        RAISE EXCEPTION 'BUYIN_BELOW_FLOOR: minimum buy-in for this game right now is %', v_effective_min
          USING HINT = 'The minimum for this game is higher for you at the moment.';
      END IF;
    END IF;
  END IF;

  IF v_club_id IS NOT NULL THEN
    SELECT id INTO v_ban_id FROM blacklists
     WHERE user_id = p_user_id
       AND (expires_at IS NULL OR expires_at > now())
       AND (club_id = v_club_id OR (v_union_id IS NOT NULL AND union_id = v_union_id))
     LIMIT 1;
    IF v_ban_id IS NOT NULL THEN
      RAISE EXCEPTION 'Banned from this club';
    END IF;
  END IF;

  IF v_vip_only THEN
    SELECT COALESCE(p.is_vip, false)
           AND (p.vip_expires_at IS NULL OR p.vip_expires_at > now())
      INTO v_is_vip
      FROM profiles p WHERE p.id = p_user_id LIMIT 1;

    IF NOT COALESCE(v_is_vip, false) AND v_club_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM club_members cm
         WHERE cm.club_id = v_club_id AND cm.user_id = p_user_id
           AND cm.role IN ('owner', 'co_owner', 'admin', 'manager', 'agent')
      ) OR EXISTS (
        SELECT 1 FROM clubs c WHERE c.id = v_club_id AND c.owner_id = p_user_id
      ) INTO v_staff;
    END IF;

    IF NOT COALESCE(v_is_vip, false) AND NOT COALESCE(v_staff, false) THEN
      RAISE EXCEPTION 'VIP_ONLY: this table is open to VIP members only'
        USING HINT = 'VIP membership is required to take a seat at this table.';
    END IF;
  END IF;

  DECLARE v_nit jsonb;
  BEGIN
    /* THE DOOR ASKS ONLY WHAT IT ACTS ON (2026-10-01). This door refuses on
       career_vpip and on no other answer fn_nit_check gives, and the
       maintain branch it ignored read the player's whole hand history in
       the game (7.7 s and 14.5 s cold for two horses, 8,767 page reads).
       fn_nit_career_check is the same career statement over the same rows. */
    v_nit := public.fn_nit_career_check(p_table_id, p_user_id);
    IF (v_nit->>'ok')::boolean = false AND v_nit->>'reason' = 'career_vpip' THEN
      RAISE EXCEPTION 'NIT_GAME: this table needs a career VPIP of at least %, and yours is % over % hands',
        v_nit->>'required', v_nit->>'vpip', v_nit->>'hands'
        USING HINT = 'The host has set a minimum voluntarily-put-in-pot rate for this game.';
    END IF;
  END;

  IF EXISTS (SELECT 1 FROM table_seats
              WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL) THEN
    RAISE EXCEPTION 'Player already seated at this table';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('table_seat:' || p_table_id::text, 0));

  IF v_max_players > 0 AND p_seat_number > v_max_players THEN
    RAISE EXCEPTION 'TABLE_SIZE: seat % does not exist at this table (% max)',
      p_seat_number, v_max_players;
  END IF;

  IF v_max_players > 0 THEN
    SELECT COUNT(*) INTO v_seats_taken
      FROM table_seats
     WHERE table_id = p_table_id AND left_at IS NULL;
    IF v_seats_taken >= v_max_players THEN
      RAISE EXCEPTION 'TABLE_SIZE: table is full (% of % seats taken)',
        v_seats_taken, v_max_players;
    END IF;

    SELECT COUNT(*) INTO v_holds
      FROM public.table_waitlist w
     WHERE w.table_id = p_table_id
       AND w.status = 'notified'
       AND w.user_id <> p_user_id
       AND COALESCE(w.hold_expires_at, w.notified_at + interval '60 seconds') > now();
    -- A FULL-RING FEEDER START HOLDS ITS CHAIRS (Dan 2026-11-08): the
    -- chairs the last two players left on Main 1 stay empty until the feeder
    -- has handedness - 2 players. They count as held here, exactly as a
    -- waitlist hold does, so a direct buy-in cannot take one. And while a
    -- full-ring game has a feeder, a Main's open chair belongs to the
    -- must-move list: a newcomer sits at the feeder (a chair the list itself
    -- offered this player, a live hold of theirs, is still theirs).
    v_holds := v_holds + coalesce((SELECT fs.held FROM public.cash_cluster_feeder_starts fs
                                    WHERE fs.main_table_id = p_table_id), 0);
    IF public.fn_cash_main_chair_is_the_lists(p_table_id)
       AND NOT EXISTS (SELECT 1 FROM public.table_waitlist own
                        WHERE own.table_id = p_table_id AND own.user_id = p_user_id
                          AND own.status = 'notified'
                          AND COALESCE(own.hold_expires_at, own.notified_at + interval '60 seconds') > now()) THEN
      RAISE EXCEPTION 'SEAT_RESERVED: this seat goes to the next player on the must-move list'
        USING HINT = 'Tap Join Game to take a seat at the feeder table.';
    END IF;
    -- THE DOOR HONOURS THE CHAIR THE GAME PROMISED (2026-09-10). A pending
    -- must-move / break / balance / seat-change plan into this table is a
    -- reservation everywhere else (fn_cash_game_open_seats, the planner, the
    -- lobby); a linked swap row is not (both chairs are occupied). Counted
    -- here exactly as fn_cash_game_open_seats counts it, never against the
    -- player it is for.
    SELECT COUNT(*) INTO v_moves
      FROM public.cash_seat_moves m
     WHERE m.to_table_id = p_table_id
       AND m.state = 'pending'
       AND m.swap_move_id IS NULL
       AND m.player_id <> p_user_id;
    IF v_seats_taken + v_holds >= v_max_players THEN
      RAISE EXCEPTION 'SEAT_RESERVED: the open seat is held for the next player on the waiting list'
        USING HINT = 'Join the waitlist to get the next seat in order.';
    END IF;
    IF v_seats_taken + v_holds + v_moves >= v_max_players THEN
      RAISE EXCEPTION 'SEAT_RESERVED: the open seat is held for a player the game is moving here'
        USING HINT = 'Tap Join Game for the next open chair.';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_active_tables
    FROM table_seats ts JOIN tables t ON t.id = ts.table_id
   WHERE ts.user_id = p_user_id AND ts.left_at IS NULL
     AND t.tournament_id IS NULL AND t.status NOT IN ('closed','deleted');
  IF v_active_tables >= v_max_tables THEN
    RAISE EXCEPTION 'TABLE_CAP_REACHED: already seated at % cash tables (max %)', v_active_tables, v_max_tables;
  END IF;

  v_seat_club := public.fn_seat_club_for_user(p_user_id, p_table_id, p_club_id);
  IF v_seat_club IS NULL THEN
    RAISE EXCEPTION 'No club wallet resolves for this player at this table'
      USING HINT = 'The player must hold a membership in a club that belongs to this game''s union.';
  END IF;

  PERFORM public.fn_ensure_club_wallet(p_user_id, v_seat_club);

  PERFORM set_config('app.cash_original_debit_ledger','',true);
  UPDATE club_members
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE user_id = p_user_id AND club_id = v_seat_club AND chip_balance >= p_amount
   RETURNING chip_balance INTO v_new_balance;
  v_original_ledger:=NULLIF(current_setting('app.cash_original_debit_ledger',true),'')::uuid;

  IF v_new_balance IS NULL THEN
    RAISE EXCEPTION 'Insufficient club chips for buy-in (club %)', v_seat_club;
  END IF;

  DELETE FROM table_seats
   WHERE table_id = p_table_id AND seat_number = p_seat_number AND left_at IS NOT NULL;

  INSERT INTO table_seats (table_id, seat_number, user_id, stack, status, auto_rebuy, club_id)
       VALUES (p_table_id, p_seat_number, p_user_id, p_amount, 'active', p_auto_rebuy, v_seat_club);

  /* THE TABLE WITH ITS CHAIR (20261123024433). The new chair's table row is
     locked here, before the wallet journal below upserts the table's shared
     reporting rows. A human buyer already holds it at this point (the
     insert's zz_note_human_seat_seen trigger updates the table); a horse
     buyer took it only at the current_players UPDATE at the end, after those
     rows, while a cash-out takes the table before its money. Every buyer now
     takes it in the same place. Never before the insert: a buyer waiting
     there for a leaving chair's row holds no table lock. */
  PERFORM 1 FROM tables WHERE id = p_table_id FOR NO KEY UPDATE;

  -- CHIP CONTINUITY: the session opens with the seat. baseline = this buy-in.
  PERFORM public.fn_cash_session_open(p_user_id, p_table_id, p_amount);

  UPDATE public.table_waitlist
     SET status = 'seated'
   WHERE table_id = p_table_id
     AND user_id = p_user_id
     AND status IN ('waiting', 'notified');

  INSERT INTO wallet_transactions
    (user_id, wallet_type, type, amount, category, description, table_id, balance_after)
    VALUES (p_user_id, 'PLAYER', 'debit', p_amount, 'buyin',
            'Cash game buy-in (club wallet)', p_table_id, v_new_balance) RETURNING id INTO v_original_wallet;

  PERFORM public.fn_cash_record_original_funding('buyin',p_idempotency_key::text,p_user_id,p_table_id,
    v_original_ledger,v_original_wallet,v_seat_club,p_amount,v_new_balance,v_original_pending);

  UPDATE tables
     SET current_players = (SELECT COUNT(*) FROM table_seats
                             WHERE table_id = p_table_id AND left_at IS NULL)
   WHERE id = p_table_id;
END;
$function$;

-- md5 atomic_table_buyin(uuid,uuid,integer,numeric,boolean,uuid,uuid) 8f615cd06b04f629599a58f22d700846
CREATE OR REPLACE FUNCTION public.atomic_table_buyin(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_amount numeric, p_auto_rebuy boolean DEFAULT false, p_club_id uuid DEFAULT NULL::uuid, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_request jsonb;
  v_replay jsonb;
  v_paying uuid;
BEGIN
  IF p_amount IS NULL
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Chips Move In Hundredths At Most' USING ERRCODE = '22003';
  END IF;

  PERFORM pg_advisory_xact_lock_shared(530090, 1);

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again'
      USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_caller_is_engine()
     AND (auth.uid() IS NULL OR auth.uid() <> p_user_id) THEN
    RAISE EXCEPTION 'Cannot buy in for another user' USING ERRCODE = '42501';
  END IF;

  v_request := jsonb_build_object(
    'door', 'atomic_table_buyin',
    'user_id', p_user_id,
    'table_id', p_table_id,
    'seat_number', p_seat_number,
    'amount', p_amount,
    'auto_rebuy', p_auto_rebuy,
    'club_id', p_club_id
  );
  v_replay := public.fn_claim_entry_purchase_receipt(
    'cash_transaction', p_idempotency_key::text, v_request
  );
  IF NOT COALESCE((v_replay->>'claimed')::boolean, false) THEN
    RETURN;
  END IF;
  IF p_idempotency_key IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.transaction_idempotency_keys k
     WHERE k.key = p_idempotency_key
  ) THEN
    RAISE EXCEPTION
      'IDEMPOTENCY_RECEIPT_UNBOUND: this historical cash key does not prove its table and seat'
      USING ERRCODE = '55000';
  END IF;

  IF public.fn_entry_purchases_frozen() THEN
    RAISE EXCEPTION
      'PLATFORM_FROZEN: scheduled maintenance has closed cash buy-ins; no chips moved'
      USING ERRCODE = '55006', HINT = 'Retry after the maintenance break has ended.';
  END IF;
  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    PERFORM public.fn_poker_diamond_buyin(p_user_id,p_table_id,p_seat_number,
      p_amount,p_auto_rebuy,p_club_id,p_idempotency_key);
  ELSE
    v_paying := public.fn_ca_cash_paying_club(p_user_id, p_table_id, p_club_id, p_amount);
    IF NOT public.fn_caller_is_engine() THEN
      PERFORM public.fn_ca_promo_assert_stake_cap(COALESCE(v_paying, p_club_id), p_user_id, p_table_id);
    END IF;
    PERFORM public.atomic_table_buyin_before_maintenance_announcement_gate(
      p_user_id, p_table_id, p_seat_number, p_amount, p_auto_rebuy,
      COALESCE(v_paying, p_club_id), p_idempotency_key
    );
  END IF;
  PERFORM public.fn_record_entry_purchase_receipt(
    'cash_transaction',
    p_idempotency_key::text,
    v_request,
    jsonb_build_object('completed', true)
  );
END;
$function$;

-- md5 fn_audit_actor_role(uuid,uuid) 9a3d78a571e7c12ebeb9168ea8bc1e69
CREATE OR REPLACE FUNCTION public.fn_audit_actor_role(p_club_id uuid, p_actor uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.clubs c
                 WHERE c.id = p_club_id AND c.owner_id = p_actor) THEN 'owner'
    ELSE COALESCE(
      (SELECT CASE cm.role
                WHEN 'owner'       THEN 'owner'
                WHEN 'co_owner'    THEN 'co_owner'
                WHEN 'admin'       THEN 'admin'
                WHEN 'super_agent' THEN 'super_agent'
                WHEN 'agent'       THEN 'agent'
                WHEN 'sub_agent'   THEN 'sub_agent'
                WHEN 'player'      THEN 'player'
                ELSE 'system'
              END
         FROM public.club_members cm
        WHERE cm.club_id = p_club_id AND cm.user_id = p_actor
        LIMIT 1),
      'system')
  END;
$function$;

-- md5 fn_ca_autoledger() ceb53c916648f025bdae6fe0e03e5e8b
CREATE OR REPLACE FUNCTION public.fn_ca_autoledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  spec text; col text; acct text;
  o jsonb; nn jsonb;
  d numeric; oldv numeric; newv numeric;
  cat text; cp text; cpid uuid; cplbl text;
  v_club uuid; v_union uuid; v_entity uuid; v_guc_club uuid;
  actor uuid;
  v_st text; v_msg text;
BEGIN
  IF current_setting('app.ledger_autoskip_' || TG_TABLE_NAME, true) = '1' THEN
    RETURN NEW;
  END IF;

  o  := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  nn := to_jsonb(NEW);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');
  cp  := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN cpid := NULL;
  END;
  /* THE COUNTERPARTY NAMES ITS COLUMN (2026-10-04). A union wallet holds six
     balances and a promo bank lives on three kinds of owner, so the side this
     trigger writes for a declared union_wallet or promo_wallet counterparty
     carries the column the caller declared on app.ledger_counterparty_label.
     A label that cannot belong to the declared counterparty is not written:
     a stale declaration never names the wrong account. */
  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'bbj_pool' AND cplbl = 'bbj_pools.main_balance' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;
  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  /* THE JOURNAL LEG NAMES THE CLUB THE MONEY LANDED IN (2026-09-20).
     union_wallets and unions are the only autoledgered tables with no
     club_id column - `nn ? 'club_id'` is key EXISTENCE, so a table
     that has the column takes the arm above even when it is NULL. Before
     today every leg journalled from those two was written club-less, and
     fn_chip_drift_since_baseline filters movements on club_id IS NOT
     NULL while counting the balance they explain, so correctly paid
     union-hosted prizes were reported as member drift.
     A payer that knows the club declares it on
     app.ledger_autoledger_club_id, transaction-scoped, and clears it
     beside the autoskips. It is deliberately NOT app.ledger_club_id:
     that name is taken and decides which club a WALLET credit is paid
     into (atomic_credit_wallet_and_log, atomic_deduct_wallet_and_log,
     log_wallet_transaction), so borrowing it would let a rakeback
     close's club leak onto a union leg and would move real money when
     cleared. Read through an exception guard exactly as cpid is above:
     a malformed value must never abort a chip movement. */
  BEGIN
    v_guc_club := NULLIF(current_setting('app.ledger_autoledger_club_id', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN v_guc_club := NULL;
  END;
  v_club := CASE
    WHEN TG_TABLE_NAME = 'clubs' THEN (nn->>'id')::uuid
    WHEN nn ? 'club_id' THEN NULLIF(nn->>'club_id','')::uuid
    ELSE v_guc_club END;
  v_union := CASE
    WHEN TG_TABLE_NAME = 'unions' THEN (nn->>'id')::uuid
    WHEN nn ? 'union_id' THEN NULLIF(nn->>'union_id','')::uuid
    ELSE NULL END;
  v_entity := CASE
    WHEN TG_TABLE_NAME = 'agents' THEN NULLIF(nn->>'user_id','')::uuid
    WHEN TG_TABLE_NAME = 'club_members' THEN NULLIF(nn->>'user_id','')::uuid
    ELSE COALESCE(NULLIF(nn->>'id','')::uuid, v_club, v_union) END;

  FOR i IN 0 .. TG_NARGS - 1 LOOP
    spec := TG_ARGV[i];
    col  := split_part(spec, '=', 1);
    acct := split_part(spec, '=', 2);
    oldv := COALESCE(NULLIF(o->>col,'')::numeric, 0);
    newv := COALESCE(NULLIF(nn->>col,'')::numeric, 0);
    d := round(newv - oldv, 2);
    CONTINUE WHEN d = 0;
    /* THE AUTOLEDGER NEVER JOURNALS AN ACCOUNT TO ITSELF (2026-10-15). A leg
       whose counterparty is this very account, unlabelled, is from and to the
       same account (2026-10-06 15:42 KF player to three club treasuries;
       2026-09-17 16:39/16:41 treasury to promo). It nets to zero in every
       tally, so it is not written. A bbj_pool, a union_wallet and a promo bank
       off a club hold more than one column under one key, and their bare
       self-legs are the only record of which column moved: kept. */
    CONTINUE WHEN cp = acct AND cpid IS NOT DISTINCT FROM v_entity AND cplbl IS NULL
              AND acct NOT IN ('bbj_pool', 'union_wallet')
              AND (acct <> 'promo_wallet' OR TG_TABLE_NAME = 'clubs');

    BEGIN
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, union_id, description,
         pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
      VALUES (actor,
        CASE WHEN d > 0 THEN cp   ELSE acct END,
        CASE WHEN d > 0 THEN cpid ELSE v_entity END,
        CASE WHEN d > 0 THEN cplbl ELSE TG_TABLE_NAME || '.' || col END,
        CASE WHEN d > 0 THEN acct ELSE cp END,
        CASE WHEN d > 0 THEN v_entity ELSE cpid END,
        CASE WHEN d > 0 THEN TG_TABLE_NAME || '.' || col ELSE cplbl END,
        abs(d), cat, v_club, v_union,
        'auto-ledgered ' || TG_TABLE_NAME || '.' || col || ' delta ' || d::text,
        CASE WHEN d < 0 THEN oldv END, CASE WHEN d < 0 THEN newv END,
        CASE WHEN d > 0 THEN oldv END, CASE WHEN d > 0 THEN newv END);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;
  END LOOP;

  RETURN NEW;
END $function$;

-- md5 fn_ca_bank_pending_wallet_returns(uuid,timestamp with time zone) 8bb53fdb93facbac63cc9afd24da7d6d
CREATE OR REPLACE FUNCTION public.fn_ca_bank_pending_wallet_returns(p_table_id uuid, p_deadline timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 k record;
 v_lock_timeout text := current_setting('lock_timeout');
 v_state text; v_msg text; v_res jsonb;
 v_items jsonb := '[]'::jsonb;
BEGIN
 FOR k IN SELECT w.club_id, w.user_id, w.kind FROM public.hand_wallet_return_pending w
           WHERE w.table_id = p_table_id ORDER BY w.created_at, w.club_id, w.user_id, w.kind LOOP
  v_state := NULL; v_msg := NULL;
  EXIT WHEN p_deadline IS NOT NULL AND clock_timestamp() >= p_deadline;
  BEGIN
   PERFORM 1 FROM public.hand_wallet_return_pending w
    WHERE w.table_id = p_table_id AND w.club_id = k.club_id AND w.user_id = k.user_id AND w.kind = k.kind
      FOR UPDATE SKIP LOCKED;
   IF FOUND THEN
    PERFORM set_config('lock_timeout', greatest(1, least(250,
      COALESCE(floor(extract(epoch FROM p_deadline - clock_timestamp()) * 1000)::int, 250)))::text || 'ms', true);
    IF k.kind = 'horse_split_late_credit' THEN
     v_res := jsonb_build_object('amount', public.fn_ca_horse_split_return_now(k.club_id, k.user_id));
    ELSE
     v_res := public.fn_ca_deleted_wallet_bank_return_nowait(k.club_id, k.user_id,
              CASE WHEN k.kind = 'deleted_agent_wallet' THEN 'agent_wallet' ELSE 'player_wallet' END);
    END IF;
    DELETE FROM public.hand_wallet_return_pending w
     WHERE w.table_id = p_table_id AND w.club_id = k.club_id AND w.user_id = k.user_id AND w.kind = k.kind;
    v_items := v_items || jsonb_build_object('kind', k.kind, 'user_id', k.user_id, 'status', 'banked', 'result', v_res);
   END IF;
  EXCEPTION
   WHEN lock_not_available THEN v_state := 'busy';
   WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  END;
  PERFORM set_config('lock_timeout', v_lock_timeout, true);
  IF v_state = 'busy' THEN
   v_items := v_items || jsonb_build_object('kind', k.kind, 'user_id', k.user_id, 'status', 'busy');
  ELSIF v_state IS NOT NULL THEN
   UPDATE public.hand_wallet_return_pending w
      SET attempts = w.attempts + 1, last_attempt_at = clock_timestamp(), last_error = left(v_state || ': ' || v_msg, 500)
    WHERE w.table_id = p_table_id AND w.club_id = k.club_id AND w.user_id = k.user_id AND w.kind = k.kind;
   v_items := v_items || jsonb_build_object('kind', k.kind, 'user_id', k.user_id, 'status', 'refused', 'error', v_msg);
  END IF;
 END LOOP;
 RETURN jsonb_build_object(
  'status', CASE WHEN EXISTS (SELECT 1 FROM public.hand_wallet_return_pending w WHERE w.table_id = p_table_id)
                 THEN 'pending' ELSE 'banked' END,
  'table_id', p_table_id, 'items', v_items);
END;
$function$;

-- md5 fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) 2eb458ce27b0116d2f7ad4603ca719dd
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL::uuid, p_settlement_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_t text;
BEGIN
  -- validate against the LIVE vocabulary so this can never lag a CHECK change
  IF p_category IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_category_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_category || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: category % is not in the ledger vocabulary - add it to chip_ledger_category_check FIRST, then declare it', p_category;
  END IF;
  IF p_counterparty IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_from_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_counterparty || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: counterparty % is not in the ledger vocabulary - add it to the from/to type CHECKs FIRST, then declare it', p_counterparty;
  END IF;

  PERFORM set_config('app.ledger_category', p_category, true);
  PERFORM set_config('app.ledger_counterparty', p_counterparty, true);
  PERFORM set_config('app.ledger_counterparty_entity',
                     COALESCE(p_counterparty_entity::text, ''), true);
  /* A COUNTERPARTY NAMES ITS COLUMN, AND A NEW DECLARATION FORGETS THE LAST
     ONE'S (2026-10-04). A union wallet holds six balances; the caller whose
     counterparty is one of them names it on app.ledger_counterparty_label
     after this call, and fn_ca_autoledger writes it on that side. */
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  IF p_settlement_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_settlement', p_settlement_id::text, true);
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM set_config('app.ledger_idempotency_key', p_idempotency_key, true);
  END IF;
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_autoskip_tables LOOP
      IF v_t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_declare_ledger: bad autoskip table name %', v_t;
      END IF;
      PERFORM set_config('app.ledger_autoskip_' || v_t, '1', true);
    END LOOP;
  END IF;
END $function$;

-- md5 fn_ca_deleted_wallet_credit() 4acb7a0bd725dd2b8704872d4843ab5a
CREATE OR REPLACE FUNCTION public.fn_ca_deleted_wallet_credit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF TG_TABLE_NAME NOT IN ('club_members','agents') THEN
  RAISE EXCEPTION 'fn_ca_deleted_wallet_credit_wrong_table: %', TG_TABLE_NAME USING ERRCODE='55000';
 END IF;
 -- Only the trusted owning stage may hold a pass-through credit until its
 -- original transfer and final net-balance assertions have completed. Each
 -- stage flushes these exact pinned recipients before returning success.
 -- A browser-set GUC or an unrelated row never defers. Since 20261022 weekly
 -- commission is credited to agent wallets, so the commission stage's pinned
 -- agent-wallet recipients defer exactly as its member wallets did.
 IF TG_TABLE_NAME='agents' AND public.fn_caller_is_engine() IS TRUE
  AND nullif(current_setting('app.accounting_routing_context',true),'') IS NOT NULL
  AND current_setting('app.deleted_wallet_routing_stage',true)='commission'
  AND to_regclass('pg_temp._routed_nodes') IS NOT NULL THEN
  IF EXISTS(SELECT FROM pg_temp._routed_nodes n WHERE n.club_id=NEW.club_id AND n.user_id=NEW.user_id) THEN RETURN NEW; END IF;
 END IF;
 IF TG_TABLE_NAME='club_members' AND public.fn_caller_is_engine() IS TRUE
  AND nullif(current_setting('app.accounting_routing_context',true),'') IS NOT NULL THEN
  IF current_setting('app.deleted_wallet_routing_stage',true)='commission'
   AND to_regclass('pg_temp._routed_nodes') IS NOT NULL THEN
   IF EXISTS(SELECT FROM pg_temp._routed_nodes n WHERE n.club_id=NEW.club_id AND n.user_id=NEW.user_id) THEN RETURN NEW; END IF;
  ELSIF current_setting('app.deleted_wallet_routing_stage',true)='rakeback'
   AND to_regclass('pg_temp._routed_player_wallets') IS NOT NULL THEN
   IF EXISTS(SELECT FROM pg_temp._routed_player_wallets w WHERE w.club_id=NEW.club_id AND w.user_id=NEW.user_id) THEN RETURN NEW; END IF;
  END IF;
 END IF;
 IF EXISTS (SELECT 1 FROM public.profiles WHERE id=NEW.user_id AND status='deleted') THEN
  -- A HAND NEVER WAITS ON THE CLUB BANK (20261118161644): the bank row is
  -- taken NOWAIT; inside a hand a busy bank stores the return for the table's
  -- own post-commit continuation (fn_ca_bank_pending_wallet_returns).
  PERFORM public.fn_ca_deleted_wallet_return_or_defer(NEW.club_id,NEW.user_id,CASE WHEN TG_TABLE_NAME='agents' THEN 'agent_wallet' ELSE 'player_wallet' END);
 END IF;
 RETURN NEW;
END;
$function$;

-- md5 fn_ca_hand_context_table() 662209dcfcd13bdf02d53cfd3397427f
CREATE OR REPLACE FUNCTION public.fn_ca_hand_context_table()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_table uuid;
BEGIN
 IF current_setting('app.ledger_category', true) = 'settlement'
    AND current_setting('app.ledger_counterparty', true) = 'table_stack'
    AND current_setting('app.ledger_idempotency_key', true) LIKE 'late_seat_settle:%'
    AND current_setting('app.ledger_counterparty_entity', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
  RETURN current_setting('app.ledger_counterparty_entity', true)::uuid;
 END IF;
 SELECT c.table_id INTO v_table
   FROM public.hand_atomic_commits c
  WHERE c.post_commit_payload IS NOT NULL AND c.post_commit_completed_at IS NULL
    AND hashtextextended('hand-post-commit:' || c.table_id::text, 0) IN (
      SELECT (l.classid::bigint << 32) | l.objid::bigint
        FROM pg_catalog.pg_locks l
       WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1 AND l.granted)
  ORDER BY c.hand_number
  LIMIT 1;
 RETURN v_table;
END;
$function$;

-- md5 fn_ca_horse_assigned_club(uuid) 29b860def017b65c1430a93fcb24abb5
CREATE OR REPLACE FUNCTION public.fn_ca_horse_assigned_club(p_horse uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.club_id FROM public.ca_horse_club_assignments a WHERE a.horse_id = p_horse;
$function$;

-- md5 fn_ca_horse_split_phase() a920620ca7b2436b37942bdf7ddbc521
CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_phase()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT s.phase FROM public.ca_horse_club_split_state s WHERE s.singleton), 'inactive');
$function$;

-- md5 fn_ca_house_board_allows_automation(uuid) a95046f6df38e34b5650f7e762b12c8f
CREATE OR REPLACE FUNCTION public.fn_ca_house_board_allows_automation(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- DERIVED FIRST: the platform club is the house board, and always will be, without anybody
  -- remembering to add it to a list. This is the half that cannot rot.
  SELECT COALESCE((SELECT c.is_platform FROM public.clubs c WHERE c.id = p_club_id), false)
     -- LEGACY, AND IT IS DEBT: four chip house boards that predate clubs.is_platform and carry no
     -- flag of their own. Give them one and these four lines delete themselves.
     OR p_club_id = ANY (ARRAY[
          'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,   -- Club JAQK
          'a0000000-0000-0000-0000-000000000001'::uuid,   -- SHARK CLUB
          'fade0000-0000-0000-0000-000000000001'::uuid,   -- Midway Union
          '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid    -- Deep Stack Society
        ]);
$function$;

-- md5 fn_ca_ledger_declaration_restore(jsonb) ead8093832ebe1845217bbe91ba81361
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_restore(p_saved jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT key, value FROM jsonb_each_text(COALESCE(p_saved, '{}'::jsonb)) LOOP
    IF r.key !~ '^app\.ledger_(category|counterparty|counterparty_entity|counterparty_label|autoskip_[a-z_]+)$' THEN
      RAISE EXCEPTION 'fn_ca_ledger_declaration_restore: % is not a ledger declaration setting', r.key;
    END IF;
    PERFORM set_config(r.key, COALESCE(r.value, ''), true);
  END LOOP;
END $function$;

-- md5 fn_ca_ledger_declaration_save(text[]) a11c4a4d59384037d4fdc62a1c9ba899
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_save(p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v jsonb;
  t text;
BEGIN
  v := jsonb_build_object(
    'app.ledger_category',            COALESCE(current_setting('app.ledger_category', true), ''),
    'app.ledger_counterparty',        COALESCE(current_setting('app.ledger_counterparty', true), ''),
    'app.ledger_counterparty_entity', COALESCE(current_setting('app.ledger_counterparty_entity', true), ''),
    'app.ledger_counterparty_label',  COALESCE(current_setting('app.ledger_counterparty_label', true), ''));
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH t IN ARRAY p_autoskip_tables LOOP
      IF t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_ledger_declaration_save: bad autoskip table name %', t;
      END IF;
      v := v || jsonb_build_object('app.ledger_autoskip_' || t,
                                   COALESCE(current_setting('app.ledger_autoskip_' || t, true), ''));
    END LOOP;
  END IF;
  RETURN v;
END $function$;

-- md5 fn_ca_reserved_certification_identity(uuid) 121842de76d99553452a24665f246292
CREATE OR REPLACE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND (p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
         OR p.email LIKE 'club-create-cert-%@smarter-poker.invalid')
       AND NOT COALESCE(p.is_horse, false)
       AND NOT COALESCE(p.is_admin, false)
  )
$function$;

-- md5 fn_caller_is_engine() d9a70f1d932538025e656bfe2b4d091d
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;

-- md5 fn_cash_big_win_hands_remaining(integer,integer,boolean,numeric) 1e93d3aa851aca2642832d84691c3f9c
CREATE OR REPLACE FUNCTION public.fn_cash_big_win_hands_remaining(p_required integer, p_played integer, p_ack boolean, p_stack numeric)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN coalesce(p_ack, false) AND coalesce(p_required, 0) > coalesce(p_played, 0)
                   AND coalesce(p_stack, 0) > 0
              THEN p_required - coalesce(p_played, 0) ELSE 0 END;
$function$;

-- md5 fn_cash_game_scope_of_table(uuid) 5f6084511d13d3db65ec12752bbe97ec
CREATE OR REPLACE FUNCTION public.fn_cash_game_scope_of_table(p_table_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
           WHEN t.cluster_id IS NOT NULL THEN 'cluster:' || t.cluster_id::text
           ELSE COALESCE(NULLIF(t.seat_game_scope, ''), 'table:' || t.id::text)
         END
    FROM public.tables t
   WHERE t.id = p_table_id;
$function$;

-- md5 fn_cash_hit_run_hands_remaining(integer,integer,boolean,boolean,numeric,numeric) d74cc252eb7cce9a255b5a7537aad1a6
CREATE OR REPLACE FUNCTION public.fn_cash_hit_run_hands_remaining(p_required integer, p_played integer, p_completed boolean, p_ack boolean, p_stack numeric, p_baseline numeric)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN coalesce(p_ack, false) AND NOT coalesce(p_completed, false)
                   AND coalesce(p_required, 0) > 0
                   AND coalesce(p_played, 0) < p_required
                   AND coalesce(p_stack, 0) > coalesce(p_baseline, 0)
              THEN p_required - coalesce(p_played, 0) ELSE 0 END;
$function$;

-- md5 fn_cash_hourly_table_admit(uuid,uuid) d94245e40d1c48e29a55437a030e84d5
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admit(p_table_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE t public.tables%ROWTYPE; n integer; cap integer; human boolean; empty boolean;
 funded_move boolean; releases_source boolean; neutral_swap boolean; policy_enabled boolean;
 called boolean; own_seating boolean; reserved integer:=0; unpaced boolean;
 now_at timestamptz:=clock_timestamp(); pace public.cash_hourly_table_starts%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.tables WHERE id=p_table_id;
 IF NOT FOUND OR t.tournament_id IS NOT NULL OR coalesce(t.is_spins,false) THEN RETURN; END IF;
 policy_enabled:=public.fn_cash_hourly_table_enabled();
 -- A first human seat and boundary close share this lock. Existing stack,
 -- settlement and departure updates bypass this function in the caller.
 SELECT * INTO t FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
 IF policy_enabled AND (t.status='closed' OR t.lifecycle='closed') THEN
  RAISE EXCEPTION 'cash_hourly_table_closed' USING ERRCODE='42501'; END IF;
 -- The original atomic swap temporarily clears BOTH old chairs first. Its
 -- reciprocal, ready, unexpired plans prove a headcount-neutral exchange;
 -- never mistake that temporary empty state for a newly started game.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.cash_seat_moves m JOIN public.cash_seat_moves partner
 ON partner.id=m.swap_move_id AND partner.swap_move_id=m.id
 WHERE m.player_id=p_user_id AND m.to_table_id=t.id AND m.game_id=t.cluster_id
 AND partner.game_id=m.game_id AND partner.from_table_id=m.to_table_id
 AND partner.to_table_id=m.from_table_id AND partner.player_id<>m.player_id
 AND m.state='pending' AND partner.state='pending'
 AND m.ready_at IS NOT NULL AND partner.ready_at IS NOT NULL
 AND m.expires_at>now_at AND partner.expires_at>now_at) INTO neutral_swap;
 IF neutral_swap THEN RETURN; END IF;
 SELECT NOT EXISTS(SELECT 1 FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)
 INTO empty;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN
  IF empty AND EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse IS FALSE) THEN
   INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,true)
   ON CONFLICT(table_id) DO UPDATE SET human_started=true;
  END IF;
  RETURN;
 END IF;
 IF empty THEN
  INSERT INTO public.cash_hourly_table_origins(table_id,human_started)
  VALUES(p_table_id, public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id))
  ON CONFLICT(table_id) DO UPDATE SET human_started=EXCLUDED.human_started;
 END IF;
 -- Origin follows actual first seating across cold starts/older rollbacks;
 -- capacity and arrival restrictions still remain inactive for that leader.
 IF NOT policy_enabled THEN RETURN; END IF;
 -- EVERY CASH DOOR HONOURS THE HUMAN WAIT (20261202040731).
 SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
 OR public.fn_cash_table_holds_its_human(p_table_id, now_at)
 OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id) INTO human;
 -- One-way funded moves into established games keep their ordinary behavior.
 -- An assembling game still admits one arrival per window, whoever funds it.
 -- The original one-way executor inserts before releasing its source chair.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id
 AND src.cluster_id=t.cluster_id AND src.tournament_id IS NULL AND NOT coalesce(src.is_spins,false))
 INTO funded_move;
 IF funded_move AND NOT empty
 AND NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_starts WHERE table_id=t.id)
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=t.id AND s.left_at IS NULL AND p.is_horse) THEN RETURN; END IF;
 SELECT coalesce(funded_move,false) AND EXISTS(
 SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id AND src.cluster_id=t.cluster_id
 AND NOT EXISTS(SELECT 1 FROM public.table_seats other WHERE other.table_id=src.id
 AND other.left_at IS NULL AND other.id<>s.id)) INTO releases_source;
 -- THE GAME'S OWN SEATING IS NOT PACED (20261123013241). A name the list called
 -- to THIS table (a live hold fn_offer_open_seat wrote) and a sanctioned move
 -- inside the game (must-move, a feeder start's bump, a break) are the game's
 -- own seating, already spaced by the game itself: one name per table at a
 -- time, a move at a hand boundary. The 2-4 minute arrival and start clocks
 -- space the fleet's own unsolicited purchases; refusing a called name lapsed
 -- its sixty-second hold and took it off the list, and refusing a bump
 -- abandoned the feeder. The table cap still applies to both.
 SELECT EXISTS(SELECT 1 FROM public.table_waitlist h WHERE h.table_id=p_table_id AND h.user_id=p_user_id
 AND h.status='notified' AND coalesce(h.hold_expires_at,h.notified_at+interval '60 seconds')>now_at) INTO called;
 own_seating:=coalesce(funded_move,false) OR called;
 -- A GAME HORSES START SEATS ITS FIRST FIFTEEN AT ONCE (Dan 2026-12-18,
 -- 20261218170931): the 2-4 minute rule is only in place when a person
 -- starts a game. See fn_cash_horse_start_unpaced.
 unpaced:=public.fn_cash_horse_start_unpaced(p_table_id,p_user_id);
 IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 -- EVERY CASH DOOR HONOURS POOL PACKING (20261202040731): stale cycle
 -- admissions cannot anchor a Horse onto a sparser Lightning pool table.
 IF NOT coalesce(funded_move,false) AND public.fn_lightning_pool_prefers_another_table(p_table_id) THEN
  RAISE EXCEPTION 'cash_hourly_lightning_pool_prefers_fuller' USING ERRCODE='42501'; END IF;
 IF NOT human THEN
  SELECT table_cap INTO STRICT cap FROM public.fn_cash_hourly_table_range();
  SELECT count(*) INTO n FROM public.fn_cash_hourly_table_capacity_census();
  -- AN OPENING FEEDER HOLDS ITS SLOT (20261123013241). The opener admitted it on
  -- the census plus every empty opening feeder (fn_cash_hourly_feeder_admissible);
  -- a new start counts the same reservations, other than its own table, so an
  -- unrelated start cannot take the slot before the feeder's first player sits.
  IF empty THEN
   SELECT count(*) INTO reserved FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)
      AND tb.id<>p_table_id;
  END IF;
  IF (empty AND n+reserved-CASE WHEN releases_source THEN 1 ELSE 0 END>=cap) THEN
   -- A MORE PLAYED GAME TAKES THE SLOT OF A LESS PLAYED ONE (20261129225316):
   -- the worst kept Horse-only table then ranks past the cap and closes at its
   -- own hand boundary.
   IF NOT coalesce((SELECT pl.yields FROM public.fn_cash_hourly_slot_plan() pl
                     WHERE pl.table_id=p_table_id AND NOT pl.occupied), false) THEN
    RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  ELSIF NOT empty AND public.fn_cash_hourly_table_excess(p_table_id) THEN
   RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  IF empty THEN
   -- A feeder the opener admitted starts with its first called name or bump;
   -- that start still restarts the floor clock for every other start.
   IF NOT unpaced AND NOT (own_seating AND t.cluster_id IS NOT NULL AND t.role='feeder')
      AND EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_open_at>now_at) THEN
    RAISE EXCEPTION 'cash_hourly_table_start_paced' USING ERRCODE='42501'; END IF;
   UPDATE public.cash_hourly_table_pacing SET next_open_at=greatest(next_open_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE scope='floor' AND NOT unpaced;
  END IF;
 END IF;
 -- Every NEW game builds its Horse seats individually over 2-4 minute gaps.
 -- A human who starts an empty table grants only THAT table the cap exception.
 -- Once established, ordinary replenishment keeps its existing behavior.
 IF NOT unpaced AND (empty OR NOT EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
                        WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse)) THEN
  INSERT INTO public.cash_hourly_table_starts(table_id,started_at,next_horse_at)
  VALUES(p_table_id,now_at,'-infinity') ON CONFLICT(table_id) DO NOTHING;
 END IF;
 SELECT * INTO pace FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
 IF FOUND AND NOT unpaced THEN
  IF pace.next_horse_at>now_at AND NOT own_seating THEN
   RAISE EXCEPTION 'cash_hourly_horse_arrival_paced' USING ERRCODE='42501'; END IF;
  IF (SELECT count(*) FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)+1>=t.max_players THEN
   DELETE FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
  ELSE
   UPDATE public.cash_hourly_table_starts SET next_horse_at=greatest(next_horse_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE table_id=p_table_id;
  END IF;
 END IF;
END;
$function$;

-- md5 fn_cash_leave_check(uuid,uuid) 8a953425dda80f98a78c720e2c683d63
CREATE OR REPLACE FUNCTION public.fn_cash_leave_check(p_user_id uuid, p_table_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The time stay clock stays retired (owner 2026-10-26). What holds a
  -- voluntary leave is every hand owed (owner 2026-11-06, 2026-11-11): the
  -- hit-and-run count and the count after a +250 BB win, the larger of the
  -- two. Each keeps its own exemption: a voluntary leave asked for BEFORE
  -- that obligation began (still pending, this exact occupancy) is the leave
  -- of a player who was free to go when they asked, and is honoured.
  SELECT jsonb_build_object(
    'allowed', greatest(x.hr_left, x.bw_left) = 0,
    'stay_remaining_ms', 0,
    'hands_remaining', greatest(x.hr_left, x.bw_left),
    'hit_run_hands_remaining', x.hr_left,
    'big_win_hands_remaining', x.bw_left,
    'hands_reason', CASE WHEN x.hr_left > 0 AND x.bw_left > 0 THEN 'both'
                         WHEN x.bw_left > 0 THEN 'big_win'
                         WHEN x.hr_left > 0 THEN 'hit_run' END)
  FROM (
    SELECT CASE WHEN coalesce(y.asked_before_hr, false) THEN 0 ELSE coalesce(y.hr_left, 0) END AS hr_left,
           CASE WHEN coalesce(y.asked_before_bw, false) THEN 0 ELSE coalesce(y.bw_left, 0) END AS bw_left
      FROM (SELECT 1) AS one
      LEFT JOIN LATERAL (
        SELECT public.fn_cash_hit_run_hands_remaining(s.hr_hands_required, s.hr_hands_played,
                 s.hr_completed, s.hr_engine_ack, ts.stack, s.baseline) AS hr_left,
               public.fn_cash_big_win_hands_remaining(s.hr_big_win_required, s.hr_big_win_played,
                 s.hr_engine_ack, ts.stack) AS bw_left,
               (coalesce(ts.leave_pending, false) AND s.hr_started_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.seat_departure_requests d
                   WHERE d.occupancy_id = ts.occupancy_id AND d.user_id = ts.user_id
                     AND d.table_id = ts.table_id AND d.seat_number = ts.seat_number
                     AND d.leave_mode = 'voluntary' AND d.created_at <= s.hr_started_at)) AS asked_before_hr,
               (coalesce(ts.leave_pending, false) AND s.hr_big_win_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.seat_departure_requests d
                   WHERE d.occupancy_id = ts.occupancy_id AND d.user_id = ts.user_id
                     AND d.table_id = ts.table_id AND d.seat_number = ts.seat_number
                     AND d.leave_mode = 'voluntary' AND d.created_at <= s.hr_big_win_at)) AS asked_before_bw
          FROM public.cash_player_session s
          JOIN public.table_seats ts ON ts.table_id = s.table_id AND ts.user_id = s.player_id
                                    AND ts.left_at IS NULL
         WHERE s.player_id = p_user_id AND s.scope_type = 'table' AND s.scope_id = p_table_id
           AND s.closed_at IS NULL
         ORDER BY s.opened_at DESC LIMIT 1) AS y ON true
  ) AS x;
$function$;

-- md5 fn_cash_record_original_funding(text,text,uuid,uuid,uuid,uuid,uuid,numeric,numeric,uuid) 6d6075585c4b97d42a33d2759a858c1d
CREATE OR REPLACE FUNCTION public.fn_cash_record_original_funding(p_kind text, p_key text, p_user uuid, p_table uuid, p_ledger uuid, p_wallet uuid, p_club uuid, p_amount numeric, p_after numeric, p_pending uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.table_seats%ROWTYPE; l public.chip_ledger%ROWTYPE;
 c public.clubs%ROWTYPE; v_id uuid;g jsonb;gift boolean:=false;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 SELECT * INTO STRICT s FROM public.table_seats WHERE table_id=p_table AND user_id=p_user AND left_at IS NULL FOR SHARE;
 SELECT * INTO STRICT c FROM public.clubs WHERE id=p_club;
 IF p_kind='horse_funding' AND l.metadata->>'door'='fn_horse_seat_from_treasury' THEN
  g:=smarter_private.original_treasury_gift_evidence(p_ledger);
  gift:=COALESCE(g->>'status'='proven' AND g->>'user_id'=p_user::text AND g->>'table_id'=p_table::text
   AND g->>'seat_id'=s.id::text AND g->>'occupancy_id'=s.occupancy_id::text
   AND (g->>'seat_joined_at')::timestamptz=s.joined_at AND g->>'earning_club'=p_club::text
   AND g->>'sponsor_bank_club'=l.from_entity_id::text AND g->>'operation_key'=p_key
   AND (g->>'amount')::numeric=p_amount AND (g->>'bank_balance_after')::numeric=p_after AND p_pending IS NULL,false);
  IF NOT gift THEN RAISE EXCEPTION 'Original treasury seat gift proof required' USING ERRCODE='23514';END IF;
 END IF;
 IF s.occupancy_id IS NULL OR s.joined_at IS NULL
  OR c.asset IS DISTINCT FROM 'chips' OR (l.club_id IS DISTINCT FROM p_club AND NOT gift)
  OR l.amount IS DISTINCT FROM p_amount OR l.to_type IS DISTINCT FROM 'table_stack'
  OR l.to_entity_id IS DISTINCT FROM p_table OR l.category IS DISTINCT FROM p_kind
  OR l.from_type IS DISTINCT FROM (CASE WHEN p_kind='horse_funding' THEN 'club_treasury' ELSE 'player_wallet' END)
  OR (l.from_entity_id IS DISTINCT FROM (CASE WHEN p_kind='horse_funding' THEN p_club ELSE p_user END) AND NOT gift)
 THEN RAISE EXCEPTION 'Original cash funding debit identity mismatch' USING ERRCODE='23514'; END IF;
 IF p_kind<>'horse_funding' AND NOT EXISTS(SELECT 1 FROM public.wallet_transactions w
  WHERE w.id=p_wallet AND w.user_id=p_user AND w.table_id=p_table AND w.type='debit'
    AND w.category=p_kind AND w.amount=p_amount AND w.balance_after=p_after) THEN
  RAISE EXCEPTION 'Original cash funding wallet journal mismatch' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.cash_participant_funding_receipts(operation_kind,operation_key,user_id,table_id,
  seat_id,occupancy_id,seat_joined_at,source_ledger_id,wallet_transaction_id,account_type,
  account_entity_id,funding_club_id,funding_union_id,asset,amount,balance_before,balance_after,pending_addon_id)
 VALUES(p_kind,p_key,p_user,p_table,s.id,s.occupancy_id,s.joined_at,l.id,p_wallet,l.from_type,
  l.from_entity_id,p_club,c.union_id,c.asset,p_amount,p_after+p_amount,p_after,p_pending) RETURNING id INTO v_id;
 PERFORM public.fn_ca_promo_apply_original_cash_funding(v_id);
 RETURN v_id;
END $function$;

-- md5 fn_cash_rejoin_floor(uuid,uuid) 19cbae7dbb4dfafd6a78a8c972197ec5
CREATE OR REPLACE FUNCTION public.fn_cash_rejoin_floor(p_user_id uuid, p_table_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_barred timestamptz;
  v_floor numeric;
  v_scope text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = p_table_id AND t.tournament_id IS NULL) THEN
    RETURN NULL;
  END IF;
  v_scope := public.fn_cash_game_scope_of_table(p_table_id);
  IF v_scope IS NULL THEN RETURN NULL; END IF;

  SELECT max(c.barred_until), max(c.required_stack)
    INTO v_barred, v_floor
    FROM public.cash_rejoin_constraints c
   WHERE c.player_id  = p_user_id
     AND c.game_scope = v_scope
     AND c.expires_at > now();
  IF v_barred IS NOT NULL AND v_barred > now() THEN
    RAISE EXCEPTION 'VPIP_BARRED:%', ceil(extract(epoch FROM (v_barred - now())))::integer
      USING ERRCODE = 'check_violation',
            HINT = 'Removed for low VPIP: no seat in this game until the bar lifts.';
  END IF;
  RETURN v_floor;
END;
$function$;

-- md5 fn_cash_session_close(uuid,uuid,numeric,text) 88be33ab47141bb183ee125c410c6cc0
CREATE OR REPLACE FUNCTION public.fn_cash_session_close(p_user_id uuid, p_table_id uuid, p_stack numeric, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_s public.cash_player_session%ROWTYPE; v_window integer := 7200000; v_bar_window constant integer := 3600000; v_exp timestamptz; v_c public.cash_rejoin_constraints%ROWTYPE; v_now timestamptz := clock_timestamp();
  v_scope text; v_prior_left_at timestamptz; v_prior_floor numeric;
BEGIN
  SELECT t.club_id, t.game_variant, t.small_blind, t.big_blind, t.tournament_id
    INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN; END IF;

  -- 2026-11-18: the constraint belongs to this cash game, never to a stakes level.
  v_scope := public.fn_cash_game_scope_of_table(p_table_id);

  UPDATE public.cash_player_session
     SET closed_at = v_now, closed_reason = COALESCE(p_reason, 'leave'), final_stack = CASE WHEN p_stack IS NULL THEN NULL ELSE round(greatest(p_stack, 0), 2) END, final_stack_captured_at = CASE WHEN p_stack IS NULL THEN NULL ELSE v_now END, financial_capture_status = CASE WHEN p_stack IS NULL THEN 'partial' ELSE 'exact' END, close_table_id = p_table_id
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id AND closed_at IS NULL
   RETURNING * INTO v_s;
  v_window := 7200000; -- Owner direction: two hours from this cashout.

  -- Serialize concurrent cash-outs for the same player and game scope so two
  -- leaves cannot race into inserting duplicate unexpired rejoin rows.
  IF v_scope IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cash_rejoin:' || p_user_id::text || ':' || v_scope, 0));
  END IF;

  -- BOOTED FOR LOW VPIP = BARRED FROM THIS GAME FOR ONE HOUR (Dan 2026-12-02;
  -- two hours from 2026-09-05 until then). The no-rathole floor below keeps
  -- its own two-hour v_window.
  IF p_reason = 'vpip_evicted' AND v_scope IS NOT NULL AND v_t.club_id IS NOT NULL
     AND v_t.game_variant IS NOT NULL AND v_t.small_blind IS NOT NULL AND v_t.big_blind IS NOT NULL THEN
    v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);
    SELECT * INTO v_c FROM public.cash_rejoin_constraints c
     WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
     ORDER BY c.expires_at DESC LIMIT 1
     FOR UPDATE;
    IF FOUND THEN
      v_prior_left_at := v_c.left_at;
      UPDATE public.cash_rejoin_constraints
         SET barred_until = GREATEST(COALESCE(barred_until, v_exp), v_exp),
             expires_at   = GREATEST(expires_at, v_exp),
             left_at      = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    ELSE
      INSERT INTO public.cash_rejoin_constraints
        (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, barred_until, game_scope)
      VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
              0.01, v_now, v_exp, p_table_id, v_exp, v_scope);
    END IF;
  END IF;

  IF v_scope IS NULL OR v_t.club_id IS NULL OR v_t.game_variant IS NULL
     OR v_t.small_blind IS NULL OR v_t.big_blind IS NULL THEN RETURN; END IF;

  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
   WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
   ORDER BY c.expires_at DESC LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    v_prior_left_at := COALESCE(v_prior_left_at, v_c.left_at);
    SELECT max(c2.required_stack) INTO v_prior_floor
      FROM public.cash_rejoin_constraints c2
     WHERE c2.player_id = p_user_id AND c2.game_scope = v_scope AND c2.expires_at > v_now;
  END IF;

  IF COALESCE(p_stack, 0) <= 0 THEN
    IF FOUND AND v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
      IF v_c.barred_until IS NOT NULL AND v_c.barred_until > v_now THEN
        UPDATE public.cash_rejoin_constraints
           SET required_stack  = 0.01,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      ELSE
        UPDATE public.cash_rejoin_constraints
           SET expires_at      = v_now,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      END IF;
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    END IF;
    RETURN;
  END IF;

  v_exp := v_now + make_interval(secs => v_window / 1000.0);

  IF FOUND THEN
    IF v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = p_stack,
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    ELSE
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = GREATEST(required_stack, p_stack),
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    END IF;
  ELSE
    INSERT INTO public.cash_rejoin_constraints
      (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, game_scope)
    VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
            p_stack, v_now, v_exp, p_table_id, v_scope);
  END IF;
END;
$function$;

-- md5 fn_cash_session_open(uuid,uuid,numeric) d87dc2d38e49792c8ca8f8a5b69c0407
CREATE OR REPLACE FUNCTION public.fn_cash_session_open(p_user_id uuid, p_table_id uuid, p_buy_in numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_id uuid; v_stay integer := 600000; v_rejoin integer := 7200000; v_snap jsonb;
  v_prev record; v_basis numeric;
BEGIN
  SELECT t.id, t.club_id, t.game_variant, t.small_blind, t.big_blind, t.tournament_id, t.cluster_id,
         t.max_buy_in
    INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN NULL; END IF;

  -- A game's snapshot may RAISE the two clocks (never lower: CHECK floors on
  -- the session row and the create function both refuse it).
  IF v_t.cluster_id IS NOT NULL THEN
    SELECT g.ruleset_snapshot INTO v_snap FROM public.cash_games g WHERE g.id = v_t.cluster_id;
    IF v_snap IS NOT NULL THEN
      v_stay   := GREATEST(600000,  coalesce((v_snap->>'stay_clock_min')::integer, 10) * 60000);
      v_rejoin := GREATEST(7200000, coalesce((v_snap->>'rejoin_window_min')::integer, 120) * 60000);
    END IF;
  END IF;

  IF p_buy_in IS NOT NULL THEN
    UPDATE public.cash_player_session
       SET closed_at = clock_timestamp(), closed_reason = 'stale_on_reopen'
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;

  -- START BASIS (20261111174148, scoped per game 2026-12-02): the opening buy-in,
  -- never above the table maximum. A re-entry inside the rejoin window for this
  -- same cash game (cluster or standalone table) keeps the basis of the session
  -- it re-enters from without leaking across separate games at the same stakes.
  SELECT s.* INTO v_prev FROM public.cash_player_session s
   WHERE s.player_id = p_user_id
     AND (
       (v_t.cluster_id IS NOT NULL AND s.cluster_id = v_t.cluster_id)
       OR (v_t.cluster_id IS NULL AND s.cluster_id IS NULL AND s.table_id = p_table_id)
     )
     AND s.closed_at IS NOT NULL
     AND s.closed_at > clock_timestamp() - make_interval(secs => coalesce(s.rejoin_window_ms, 7200000) / 1000.0)
   ORDER BY s.closed_at DESC LIMIT 1;
  v_basis := GREATEST(COALESCE(p_buy_in, 0), 0);
  IF coalesce(v_t.max_buy_in, 0) > 0 THEN v_basis := least(v_basis, v_t.max_buy_in); END IF;
  IF v_prev.id IS NOT NULL AND v_prev.start_basis IS NOT NULL THEN v_basis := v_prev.start_basis; END IF;

  INSERT INTO public.cash_player_session
    (player_id, club_id, scope_type, scope_id, table_id, cluster_id, variant, sb, bb, baseline,
     stay_clock_ms, rejoin_window_ms, stay_remaining_ms, stay_running, stay_last_tick_at, opened_at,
     start_basis)
  VALUES
    (p_user_id, v_t.club_id, 'table', p_table_id, p_table_id, v_t.cluster_id, v_t.game_variant,
     v_t.small_blind, v_t.big_blind, GREATEST(COALESCE(p_buy_in, 0), 0),
     v_stay, v_rejoin, v_stay, false, clock_timestamp(), clock_timestamp(),
     v_basis)
  ON CONFLICT (player_id, scope_type, scope_id) WHERE closed_at IS NULL DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.cash_player_session
     WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
       AND closed_at IS NULL;
  END IF;
  RETURN v_id;
END;
$function$;

-- md5 fn_cashier_member_is_active(uuid,uuid) 2cabb4a5d0eb8e1cbb32d25cf4c4fa34
CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS (
  SELECT 1 FROM public.club_members m WHERE m.club_id=p_club AND m.user_id=p_user
   AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=m.user_id AND p.status='deleted')
   AND coalesce(m.status,'active') IN ('active','approved')
   AND (coalesce(m.role,'player') NOT IN ('super_agent','agent','sub_agent')
    OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id=m.club_id
     AND a.user_id=m.user_id AND a.status='active'))
 )
$function$;

-- md5 fn_cashout_seat_occupancy(uuid,uuid,integer,uuid,text) 1bca7e9465c62d4d862bf9dedbdfd2a6
CREATE OR REPLACE FUNCTION public.fn_cashout_seat_occupancy(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_occupancy_id uuid, p_leave_mode text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_tournament uuid;
  v_seat record;
  v_previous public.seat_cashout_receipts%ROWTYPE;
  v_result jsonb;
  v_effective_mode text;
  v_previous_authority text;
BEGIN
  IF p_user_id IS NULL OR p_table_id IS NULL OR p_seat_number IS NULL
     OR p_occupancy_id IS NULL THEN
    RAISE EXCEPTION 'CASHOUT_OCCUPANCY_REQUIRED' USING ERRCODE = '22023';
  END IF;
  -- The engine owns the live-hand boundary. Knowing an occupancy UUID or
  -- owning the seat cannot authorize a direct browser cashout mid-hand.
  IF NOT coalesce(public.fn_caller_is_engine(),false) THEN
    RAISE EXCEPTION 'Engine authority required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text,0));
  SELECT * INTO v_previous FROM public.seat_cashout_receipts
   WHERE occupancy_id = p_occupancy_id;
  IF FOUND THEN
    IF v_previous.user_id <> p_user_id OR v_previous.table_id <> p_table_id
       OR v_previous.seat_number <> p_seat_number THEN
      RAISE EXCEPTION 'CASHOUT_OCCUPANCY_SCOPE_MISMATCH' USING ERRCODE = '22023';
    END IF;
    RETURN v_previous.receipt;
  END IF;

  SELECT tournament_id INTO v_tournament FROM public.tables WHERE id=p_table_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CASHOUT_TABLE_NOT_FOUND' USING ERRCODE = '22023';
  END IF;
  IF v_tournament IS NOT NULL THEN
    PERFORM 1 FROM public.tournaments WHERE id=v_tournament FOR NO KEY UPDATE;
  END IF;
  -- Diamond hands lock table -> wallet -> seat. Retain that order for exits.
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    PERFORM 1 FROM public.tables WHERE id=p_table_id FOR UPDATE;
    PERFORM 1 FROM public.profiles WHERE id=p_user_id FOR UPDATE;
  ELSIF v_tournament IS NULL THEN
    /* THE TABLE BEFORE THE SEAT (20261123024433). A chip cash table's row
       is locked before the seat, in the mode the cash-out's current_players
       UPDATE takes. The manifest, a table close and the diamond exit above
       all take the table first; taking it after the seat deadlocked with
       the manifest (2026-11-22 22:35 UTC) and, through the shared reporting
       row, with a buy-in (21:04 UTC). Tournaments keep game, then seat. */
    PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
  END IF;
  SELECT id,seat_number,occupancy_id INTO v_seat FROM public.table_seats
   WHERE occupancy_id=p_occupancy_id AND table_id=p_table_id AND user_id=p_user_id
     AND seat_number=p_seat_number AND left_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CASHOUT_STALE_OCCUPANCY' USING ERRCODE = '22023';
  END IF;

  -- This lock and the canonical function's locks are in the same transaction.
  -- A concurrent seat replacement cannot cross the identity check.
  v_effective_mode := p_leave_mode;
  -- A forced request survives restart and cannot leak onto a later occupancy.
  IF p_leave_mode IS DISTINCT FROM 'vpip_evicted' AND EXISTS (SELECT 1 FROM public.seat_departure_requests
    WHERE occupancy_id=p_occupancy_id AND user_id=p_user_id AND table_id=p_table_id
      AND seat_number=p_seat_number AND leave_mode='forced') THEN
    v_effective_mode := 'forced';
  END IF;
  -- Classification is derived from retained, occupancy-bound authority.
  -- Never inherit another operation's transaction-local admin marker.
  v_previous_authority := current_setting('app.cash_exit_authority',true);
  PERFORM set_config('app.cash_exit_authority',
    CASE WHEN v_effective_mode='forced' AND EXISTS(
      SELECT 1 FROM public.seat_admin_departure_authorizations
       WHERE occupancy_id=p_occupancy_id AND user_id=p_user_id
         AND table_id=p_table_id AND seat_number=p_seat_number)
    THEN 'club_admin' ELSE '' END,true);
  v_result := public.atomic_seat_cashout_locked(
    p_user_id,p_table_id,p_seat_number,v_effective_mode);
  PERFORM set_config('app.cash_exit_authority',coalesce(v_previous_authority,''),true);
  IF v_result->>'ok' IS DISTINCT FROM 'true'
     OR v_result->>'reason' IS NOT NULL
     OR (v_result->>'seat_number')::integer IS DISTINCT FROM p_seat_number
     OR v_result->>'idempotency_key' IS DISTINCT FROM 'cashout:occupancy:'||p_occupancy_id::text THEN
    RAISE EXCEPTION 'CASHOUT_UNCONFIRMED_OUTCOME' USING ERRCODE = '22023';
  END IF;
  -- The canonical transaction writes this receipt for every ingress.
  -- The wrapper owns request identity and replay, never a second receipt write.
  RETURN v_result;
END;
$function$;

-- md5 fn_claim_entry_purchase_receipt(text,text,jsonb) 4a10a4e1cfd2794046a6cb8ad1463de6
CREATE OR REPLACE FUNCTION public.fn_claim_entry_purchase_receipt(p_key_domain text, p_idempotency_key text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_request jsonb;
  v_response jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) = 0 THEN
    RETURN jsonb_build_object('claimed', true);
  END IF;

  INSERT INTO public.entry_purchase_idempotency_receipts
    (key_domain, idempotency_key, request)
  VALUES (p_key_domain, p_idempotency_key, p_request)
  ON CONFLICT (key_domain, idempotency_key) DO NOTHING
  RETURNING request, response INTO v_request, v_response;
  IF FOUND THEN
    -- Same original successful claim; the marker is transaction-local proof
    -- for the treasury common leaf, including old outer bodies queued at entry.
    IF p_key_domain='horse_funding' AND p_request->>'door'='fn_horse_seat_from_treasury' THEN
      PERFORM set_config('app.original_treasury_entry_claim',jsonb_build_object(
       'domain',p_key_domain,'key',p_idempotency_key,'request_md5',md5(p_request::text),
       'transaction_id',pg_current_xact_id()::text)::text,true);
    END IF;
    RETURN jsonb_build_object('claimed', true);
  END IF;

  /* The unique-index wait above cannot observe an uncommitted placeholder.
     A committed placeholder without a response means some code violated the
     same-transaction contract, so it is corruption-not permission to rerun
     a money core. */
  SELECT r.request, r.response
    INTO STRICT v_request, v_response
    FROM public.entry_purchase_idempotency_receipts r
   WHERE r.key_domain = p_key_domain
     AND r.idempotency_key = p_idempotency_key;
  IF v_request IS DISTINCT FROM p_request THEN
    RAISE EXCEPTION
      'IDEMPOTENCY_KEY_REUSED: % key is already bound to a different entry purchase',
      p_key_domain
      USING ERRCODE = '22023';
  END IF;
  IF v_response IS NULL THEN
    RAISE EXCEPTION
      'INCOMPLETE_IDEMPOTENCY_RECEIPT: % key was committed without its response',
      p_key_domain
      USING ERRCODE = '55000';
  END IF;
  RETURN jsonb_build_object('claimed', false, 'response', v_response);
END;
$function$;

-- md5 fn_club_bank_role(uuid,uuid) 36d48c9e935b77e4410075a482194dab
CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_club_id IS NULL THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.owner_id = coalesce(p_user_id, auth.uid())
    ) THEN 'owner'
    ELSE (
      SELECT m.role
        FROM public.club_members m
       WHERE m.club_id = p_club_id
         AND m.user_id = coalesce(p_user_id, auth.uid())
         AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
       LIMIT 1
    )
  END
$function$;

-- md5 fn_club_members_ledger_writer() 68030454cdb78329bb6c41eabe8bff24
CREATE OR REPLACE FUNCTION public.fn_club_members_ledger_writer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_original_ledger uuid;
  d     numeric;
  actor uuid;
  cat   text;
  tid   uuid;
  st    text;
  msg   text;
  cp    text;
  cpid  uuid;
  cplbl text;
BEGIN
  /* THE AUTOSKIP CONTRACT IS ONE CONTRACT (2026-09-09). Every other journal
     writer on this platform stands down when the caller sets
     app.ledger_autoskip_<table>, because the caller is writing the leg itself
     with the period, the key and the metadata that only it knows. This writer
     never learned that clause. So a settlement that suppressed the clubs
     trigger and wrote its own named leg still got an anonymous twin from this
     side, and the movement reached the journal twice: on 2026-09-09 round 2
     moved 20,377.49 of commission and recorded 40,754.98 of legs. Standing
     down here is what makes one movement, one leg true for the busiest
     balance column on the platform. */
  IF current_setting('app.ledger_autoskip_club_members', true) = '1' THEN
    RETURN NEW;
  END IF;

  d := COALESCE(NEW.chip_balance, 0) - COALESCE(OLD.chip_balance, 0);

  IF d = 0 THEN
    RETURN NEW;
  END IF;

  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');

  /* RAKEBACK IS NOT JOURNALLED FROM HERE (2026-09-21). This trigger takes the
     category from app.ledger_category and the counterparty from
     app.ledger_counterparty, and it knows no period, certificate, payout row,
     settlement run or document. On 2026-09-14 that produced 420 anonymous
     rakeback legs moving 84,041.00 into 420 player wallets with no invoice, no
     receipt and no run to tie them to. Rakeback is paid by
     public.fn_settle_accounting_rakeback_stage, which stands this journal down
     with app.ledger_autoskip_club_members and writes its own leg carrying all
     of those facts. A caller that reaches this line with rakeback declared is
     by construction a caller that has none of them, so it refuses instead of
     minting an anonymous twin. The 420 historical rows are left exactly as
     they are. */
  IF cat = 'rakeback' THEN
    RAISE EXCEPTION 'rakeback_requires_accounting_authority'
      USING ERRCODE = '42501',
            DETAIL  = 'club_members.chip_balance moved under app.ledger_category=rakeback outside public.fn_settle_accounting_rakeback_stage',
            HINT    = 'The weekly accounting authority stands this journal down with app.ledger_autoskip_club_members and writes its own documented, period- and run-identified rakeback leg.';
  END IF;

  BEGIN
    tid := NULLIF(current_setting('app.ledger_tournament', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    tid := NULL;
  END;

  /* THE COUNTERPARTY IS DECLARED, NEVER INFERRED (2026-08-31). */
  cp := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    cpid := NULL;
  END;

  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;

  BEGIN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label, to_type, to_entity_id, to_label,
       amount, category, club_id, tournament_id, description)
    VALUES (
      actor,
      CASE WHEN d > 0 THEN cp              ELSE 'player_wallet' END,
      CASE WHEN d > 0 THEN cpid            ELSE NEW.user_id     END,
      CASE WHEN d > 0 THEN cplbl ELSE 'club_members.chip_balance' END,
      CASE WHEN d > 0 THEN 'player_wallet' ELSE cp              END,
      CASE WHEN d > 0 THEN NEW.user_id     ELSE cpid            END,
      CASE WHEN d > 0 THEN 'club_members.chip_balance' ELSE cplbl END,
      abs(d), cat, NEW.club_id, tid,
      'auto-audited club_members.chip_balance delta ' || d::text)
    RETURNING id INTO v_original_ledger;
    -- Private original-debit callers read this immediately after their UPDATE.
    PERFORM set_config('app.cash_original_debit_ledger',v_original_ledger::text,true);

  EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;

  RETURN NEW;
END;
$function$;

-- md5 fn_ensure_club_wallet(uuid,uuid) dd462a9943724d4b94fbe683ed364250
CREATE OR REPLACE FUNCTION public.fn_ensure_club_wallet(p_user_id uuid, p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.user_id = p_user_id AND cm.club_id = p_club_id
       AND cm.status IN ('active', 'approved')
  );
$function$;

-- md5 fn_guard_membership_lifecycle_write() 8a72d76f51c5fc08e5424eb5b0db1493
CREATE OR REPLACE FUNCTION public.fn_guard_membership_lifecycle_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_allowed boolean := coalesce(
    current_setting('app.club_membership_lifecycle_write', true), ''
  ) IN ('depart', 'rejoin');
  v_refusal text;
BEGIN
  IF OLD.membership_lifecycle_status = 'departed' AND NOT v_allowed
     AND NOT (public.fn_caller_is_engine() IS TRUE
       AND (to_jsonb(NEW) - ARRAY['chip_balance','updated_at'])
           IS NOT DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['chip_balance','updated_at'])) THEN
    RAISE EXCEPTION 'MEMBERSHIP_DEPARTED: use the Join Club workflow to return'
      USING ERRCODE = '42501';
  END IF;

  IF (NEW.membership_lifecycle_status, NEW.departed_at, NEW.departed_by, NEW.departure_reason)
       IS DISTINCT FROM
     (OLD.membership_lifecycle_status, OLD.departed_at, OLD.departed_by, OLD.departure_reason)
     AND NOT v_allowed THEN
    RAISE EXCEPTION 'MEMBERSHIP_LIFECYCLE_REQUIRES_RPC'
      USING ERRCODE = '42501';
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229): a horse never
  -- returns to a club it is not assigned to.
  IF OLD.membership_lifecycle_status = 'departed'
     AND NEW.membership_lifecycle_status IS DISTINCT FROM 'departed'
     AND COALESCE(NEW.is_bot, false)
     AND COALESCE((SELECT p.is_horse FROM public.profiles p WHERE p.id = NEW.user_id), false) THEN
    v_refusal := public.fn_ca_horse_club_refusal(NEW.user_id, NEW.club_id, NULL, true);
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

-- md5 fn_horse_cash_game_allowed(text,numeric,numeric,uuid,timestamp with time zone) 7b5b7d4ecf1cf701ff1dd0410ae46f38
CREATE OR REPLACE FUNCTION public.fn_horse_cash_game_allowed(p_variant text, p_sb numeric, p_bb numeric, p_tournament_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 SELECT CASE
 WHEN p_tournament_id IS NOT NULL OR p_at<'2026-11-02 00:00:00 America/Chicago'::timestamptz THEN true
 WHEN p_at<'2026-11-14 19:07:00 America/Chicago'::timestamptz
  AND (lower(btrim(coalesce(p_variant,''))) LIKE '%pineapple%'
   OR lower(btrim(coalesce(p_variant,''))) IN ('short_deck','shortdeck','6+','plo8')) THEN false
 WHEN lower(btrim(coalesce(p_variant,''))) IN ('flh','flo8') THEN coalesce(p_bb>0 AND p_bb<=10 AND p_sb>=0 AND p_sb<=5,false)
 WHEN lower(btrim(coalesce(p_variant,''))) IN ('nlh','plo','plo4','plo5','plo6') THEN coalesce(p_bb>0 AND p_bb<=2 AND p_sb>=0 AND p_sb<=1,false)
 ELSE coalesce(p_bb>0 AND p_bb<=1 AND p_sb>=0 AND p_sb<=0.5,false) END;
$function$;

-- md5 fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid) 38bea9d4fc2d8aa2131b162006f130d4
CREATE OR REPLACE FUNCTION public.fn_horse_fund_from_treasury(p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_club_id uuid;
  v_fund_club uuid;
  v_request jsonb;
  v_response jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(530090, 1);

  IF p_table_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'table, user and positive amount required'
    );
  END IF;

  SELECT club_id
    INTO v_club_id
    FROM public.tables
   WHERE id = p_table_id;
  IF v_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'table has no club');
  END IF;
  -- The club the seat represents is the treasury that pays (see the inner
  -- body). The authority check is made against THAT club.
  SELECT ts.club_id
    INTO v_fund_club
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   ORDER BY ts.joined_at DESC
   LIMIT 1;
  v_fund_club := COALESCE(v_fund_club, v_club_id);
  IF NOT public.fn_actor_can_manage_club_treasury(v_fund_club) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'not authorized to fund from club treasury'
    );
  END IF;

  v_request := jsonb_build_object(
    'door', 'fn_horse_fund_from_treasury',
    'table_id', p_table_id,
    'user_id', p_user_id,
    'amount', p_amount
  );
  v_response := public.fn_claim_entry_purchase_receipt(
    'horse_funding', p_op_id::text, v_request
  );
  IF NOT COALESCE((v_response->>'claimed')::boolean, false) THEN
    v_response := v_response->'response';
    IF v_response->>'success' IS DISTINCT FROM 'true'
       OR v_response->>'op_id' IS DISTINCT FROM p_op_id::text
       OR v_response->>'table_id' IS DISTINCT FROM p_table_id::text
       OR v_response->>'user_id' IS DISTINCT FROM p_user_id::text
       OR v_response->>'club_id' IS DISTINCT FROM v_club_id::text
       OR (v_response->>'amount')::numeric IS DISTINCT FROM p_amount
       OR jsonb_typeof(v_response->'new_stack') IS DISTINCT FROM 'number'
       OR (v_response->>'new_stack')::numeric < p_amount THEN
      RAISE EXCEPTION
        'HORSE_FUNDING_RECEIPT_INVALID: immutable response does not match the authorized request'
        USING ERRCODE = '55000';
    END IF;
    RETURN v_response || jsonb_build_object('replayed', true);
  END IF;

  IF p_op_id IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.chip_ledger l
     WHERE l.idempotency_key = 'horse_fund:' || p_op_id::text
  ) THEN
    RAISE EXCEPTION
      'IDEMPOTENCY_RECEIPT_UNBOUND: this historical horse key has no exact response receipt'
      USING ERRCODE = '55000';
  END IF;

  IF public.fn_entry_purchases_frozen() THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'PLATFORM_FROZEN: scheduled maintenance has deferred this horse rebuy'
    );
  END IF;

  /* A HORSE IS NEVER FUNDED OVER A PENDING REBUY, WITHOUT SERIALIZING
     WALLET-ONLY REBUYS ON public.clubs (2026-12-14). The funding body below
     locks public.clubs FOR UPDATE ONLY when v_from_treasury > 0, then locks
     public.table_seats FOR UPDATE and refuses with pending_addon_in_flight
     when an unresolved table_pending_addons row or pending Lightning top-up
     intent exists. Delegating both locks and the check to the funding body
     preserves the exact [clubs if treasury > 0] -> table_seats lock order
     and exact pending-rebuy serialization without blocking wallet-paid
     reloads behind unrelated club-row locks. Checking table_pending_addons
     on insufficient club treasury also preserves rebuy_already_pending when
     another reload door already debited the horse's wallet into a pending
     add-on on a low-treasury club. */
  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  v_response := public.fn_horse_fund_from_treasury_before_maintenance_gate(
    p_table_id, p_user_id, p_amount, p_op_id
  );
  IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    IF v_response->>'error' IN ('pending_addon_in_flight', 'insufficient club treasury')
       AND EXISTS (
         SELECT 1
           FROM public.table_pending_addons pa
          WHERE pa.table_id = p_table_id
            AND pa.user_id = p_user_id
            AND pa.resolved_at IS NULL
       ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'pending', true,
        'error', 'rebuy_already_pending'
      );
    END IF;
    RETURN v_response;
  END IF;

  IF v_response->>'op_id' IS DISTINCT FROM p_op_id::text
     OR v_response->>'table_id' IS DISTINCT FROM p_table_id::text
     OR v_response->>'user_id' IS DISTINCT FROM p_user_id::text
     OR v_response->>'club_id' IS DISTINCT FROM v_club_id::text
     OR v_response->>'treasury_club_id' IS DISTINCT FROM v_fund_club::text
     OR (v_response->>'amount')::numeric IS DISTINCT FROM p_amount
     OR jsonb_typeof(v_response->'new_stack') IS DISTINCT FROM 'number'
     OR (v_response->>'new_stack')::numeric < p_amount THEN
    RAISE EXCEPTION
      'HORSE_FUNDING_RECEIPT_INVALID: money core returned a mismatched acknowledgement'
      USING ERRCODE = '55000';
  END IF;

  RETURN public.fn_record_entry_purchase_receipt(
    'horse_funding', p_op_id::text, v_request, v_response
  );
END;
$function$;

-- md5 fn_member_rakeback_explicit_guard() d33bcbbc5a7de5a65d6b208adc05640e
CREATE OR REPLACE FUNCTION public.fn_member_rakeback_explicit_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE changed boolean;
BEGIN
 IF TG_OP='INSERT' THEN changed:=coalesce(NEW.player_rakeback_pct,0)<>0 OR NEW.player_rakeback_explicit;
 ELSE changed:=NEW.player_rakeback_pct IS DISTINCT FROM OLD.player_rakeback_pct OR NEW.player_rakeback_explicit IS DISTINCT FROM OLD.player_rakeback_explicit; END IF;
 IF changed AND current_user NOT IN ('postgres','supabase_admin','service_role') THEN
  RAISE EXCEPTION 'Individual Rakeback Must Be Set Through Its Agreement RPC' USING ERRCODE='42501'; END IF;
 -- HORSES ARE A FLAT SEVENTY (Dan): every horse playing in a club earns 70%,
 -- however the row was written. This is the rule of the row, not a one-time fix.
 IF NEW.role='player' AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=NEW.user_id AND p.is_horse) THEN
  NEW.player_rakeback_pct:=0.7000; NEW.player_rakeback_explicit:=true; NEW.rakeback_rate:=0.70;
 END IF;
 RETURN NEW;
END
$function$;

-- md5 fn_membership_starts_with_zero_chips() e865fa31892646611ec011821a9fd219
CREATE OR REPLACE FUNCTION public.fn_membership_starts_with_zero_chips()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF COALESCE(NEW.is_bot, false)
     OR EXISTS (SELECT 1 FROM profiles p WHERE p.id = NEW.user_id AND COALESCE(p.is_horse, false))
  THEN
    RETURN NEW;
  END IF;

  NEW.chip_balance  := 0;
  NEW.held_chips    := 0;
  NEW.locked_chips  := 0;
  NEW.promo_balance := 0;
  NEW.credit_used   := 0;

  RETURN NEW;
END;
$function$;

-- md5 fn_player_home_club(uuid,uuid) b343b003481a6a59d1cef3407d44c44a
CREATE OR REPLACE FUNCTION public.fn_player_home_club(p_user_id uuid, p_club_hint uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_club_hint IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.user_id = p_user_id
       AND cm.club_id = p_club_hint
       AND cm.status IN ('active', 'approved')
  ) THEN
    RETURN p_club_hint;
  END IF;
  SELECT cm.club_id INTO v_club
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.status IN ('active', 'approved')
   ORDER BY (COALESCE(cm.chip_balance, 0) > 0) DESC,
            COALESCE(cm.chip_balance, 0) DESC,
            cm.joined_at ASC NULLS LAST,
            cm.club_id
   LIMIT 1;
  RETURN v_club;
END;
$function$;

-- md5 fn_refuse_while_frozen() a8dd811942377b0e67fa219ba039681e
CREATE OR REPLACE FUNCTION public.fn_refuse_while_frozen()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  col  TEXT;
  changed BOOLEAN := FALSE;
  v_claims TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_NARGS > 0 THEN
    FOREACH col IN ARRAY TG_ARGV LOOP
      IF to_jsonb(NEW) -> col IS DISTINCT FROM to_jsonb(OLD) -> col THEN
        changed := TRUE;
        EXIT;
      END IF;
    END LOOP;
    IF NOT changed THEN
      RETURN NEW;
    END IF;
  END IF;

  -- ONBOARDING NEVER FREEZES (to-do #2563 item 1). A membership row carrying
  -- no chips is identity, not money. This table, INSERT only, zero balance.
  IF TG_TABLE_NAME = 'club_members' AND TG_OP = 'INSERT'
     AND COALESCE((to_jsonb(NEW) ->> 'chip_balance')::numeric, 0) = 0 THEN
    RETURN NEW;
  END IF;

  -- SIGNUP NEVER FREEZES (2026-10-16). The signup trigger creates the player
  -- wallet once, inside the auth.users INSERT, and never again; refusing it
  -- during the break left the account with no wallet for good. A new wallet
  -- holding nothing is identity, not money. This table, INSERT only, both
  -- balances zero.
  IF TG_TABLE_NAME = 'wallets' AND TG_OP = 'INSERT'
     AND COALESCE((to_jsonb(NEW) ->> 'balance')::numeric, 0) = 0
     AND COALESCE((to_jsonb(NEW) ->> 'locked_balance')::numeric, 0) = 0 THEN
    RETURN NEW;
  END IF;

  IF public.fn_freeze_bypass_active() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- CHIP STANDARD (2026-09-05): A JOURNAL ROW IS THE RECORD OF A WRITE, NOT A
  -- WRITE. When a balance write was permitted (a money table outside this
  -- guard, or a permitted role), its chip_ledger leg is written by the
  -- autoledger inside that same statement, at trigger depth 2 or more.
  -- Refusing the leg while the write stands is the one outcome the standard
  -- cannot allow: 104 BBJ bank moves (9.69 chips) lost their legs this way at :55 and
  -- :00 up to 09-05 06:58 (ca_ledger_write_failures, sqlstate 55006), each one an unexplained movement on the BBJ meter. A direct
  -- INSERT on chip_ledger from a client (depth 1) is still refused.
  IF TG_TABLE_NAME = 'chip_ledger' AND pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  BEGIN
    v_claims := current_setting('request.jwt.claims', TRUE);
    IF v_claims IS NOT NULL AND v_claims <> ''
       AND (v_claims::jsonb ->> 'role') = 'service_role' THEN
      RETURN COALESCE(NEW, OLD);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- The original private transaction capability, never a user-set GUC.
  -- Ordinary invoker-rights callers do not invoke this private reader.
  IF current_user='postgres' THEN
    IF smarter_private.weekly_payout_owned_money_write(TG_TABLE_NAME) THEN
      RETURN COALESCE(NEW, OLD);
    END IF;
  END IF;

  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION
      'PLATFORM_FROZEN: the platform is on a scheduled maintenance break. % on % was refused; it will succeed when play resumes.',
      TG_OP, TG_TABLE_NAME
      USING ERRCODE = '55006',
            HINT = 'Scheduled maintenance breaks run from :55 to :00. Nothing is lost - retry after the break.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

-- md5 fn_request_seat_departure(uuid,uuid,integer,uuid,text) d0b3d3d60ce46b3ce10a62a2befde087
CREATE OR REPLACE FUNCTION public.fn_request_seat_departure(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_occupancy_id uuid, p_leave_mode text DEFAULT 'voluntary'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE v_tournament uuid; v_mode text; v_seat_id uuid;
BEGIN
 IF NOT coalesce(public.fn_caller_is_engine(),false) THEN
  RAISE EXCEPTION 'Engine authority required' USING ERRCODE='42501';
 END IF;
 IF p_user_id IS NULL OR p_table_id IS NULL OR p_seat_number IS NULL OR
    p_occupancy_id IS NULL OR p_leave_mode IS NULL OR p_leave_mode NOT IN ('voluntary','forced') THEN
  RAISE EXCEPTION 'DEPARTURE_IDENTITY_OR_MODE_REQUIRED' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:'||p_user_id::text,0));
 SELECT tournament_id INTO v_tournament FROM public.tables WHERE id=p_table_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'CASHOUT_TABLE_NOT_FOUND' USING ERRCODE='22023'; END IF;
 IF v_tournament IS NOT NULL THEN
  PERFORM 1 FROM public.tournaments WHERE id=v_tournament FOR NO KEY UPDATE;
 END IF;
 -- THE TABLE BEFORE THE SEAT (20261123024034). The seat UPDATE below fires
 -- zz_note_human_seat_seen, which writes this table row. Taken here, after
 -- the tournament row and in the mode that write needs, the order is a hand
 -- commit's own (tournament, table row, then seats).
 PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
 SELECT id INTO v_seat_id FROM public.table_seats
  WHERE occupancy_id=p_occupancy_id AND user_id=p_user_id AND table_id=p_table_id
   AND seat_number=p_seat_number AND left_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'CASHOUT_STALE_OCCUPANCY' USING ERRCODE='22023'; END IF;
 INSERT INTO public.seat_departure_requests(occupancy_id,user_id,table_id,seat_number,leave_mode)
  VALUES(p_occupancy_id,p_user_id,p_table_id,p_seat_number,p_leave_mode)
 ON CONFLICT(occupancy_id) DO UPDATE SET leave_mode =
  CASE WHEN seat_departure_requests.leave_mode='forced' THEN 'forced' ELSE EXCLUDED.leave_mode END
 WHERE seat_departure_requests.user_id=EXCLUDED.user_id
   AND seat_departure_requests.table_id=EXCLUDED.table_id
   AND seat_departure_requests.seat_number=EXCLUDED.seat_number
 RETURNING leave_mode INTO v_mode;
 IF NOT FOUND THEN RAISE EXCEPTION 'CASHOUT_OCCUPANCY_SCOPE_MISMATCH' USING ERRCODE='22023'; END IF;
 UPDATE public.table_seats SET status='sitting_out',is_sitting_out=true,
   leave_pending=CASE WHEN v_tournament IS NULL THEN true ELSE leave_pending END
  WHERE id=v_seat_id;
 RETURN jsonb_build_object('accepted',true,'occupancy_id',p_occupancy_id,
  'user_id',p_user_id,'table_id',p_table_id,'seat_number',p_seat_number,
  'leave_mode',v_mode,'tournament_table',v_tournament IS NOT NULL);
END;
$function$;

-- md5 fn_seat_club_for_user(uuid,uuid,uuid) e09b408c743388e17ee9d757e92f6c0d
CREATE OR REPLACE FUNCTION public.fn_seat_club_for_user(p_user_id uuid, p_table_id uuid, p_preferred_club uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid; v_table_club uuid; v_cash boolean;
BEGIN
  SELECT t.union_id, t.club_id, t.tournament_id IS NULL INTO v_union, v_table_club, v_cash
    FROM public.tables t WHERE t.id = p_table_id;
  -- A DIAMOND TOURNAMENT CHAIR SITS IN THE ARENA (2026-09-29). A Diamond
  -- chair's money is custody held by the arena, and the deferred seat guard
  -- (zzz_diamond_seat_keeps_custody: P0812 and its cash arm) matches that
  -- custody to the chair's club at COMMIT. Diamond membership is automatic
  -- and has no club_members row, so the lookups below never find the arena:
  -- they answered a chip club or none, and every Diamond chair was refused.
  -- A table whose club plays in Diamonds seats every player in that club.
  IF EXISTS (SELECT 1 FROM public.clubs c
              WHERE c.id = v_table_club AND c.asset = 'diamonds') THEN
    RETURN v_table_club;
  END IF;
  IF v_union IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.user_id = p_user_id AND cm.club_id = v_table_club
         AND cm.status IN ('active','approved')
    ) THEN RETURN v_table_club; END IF;
    /* A CLUB'S CASH TABLE TAKES THAT CLUB'S CHIPS ONLY (20270101041527). This
       fell through to the player's wallet in any other club, so somebody who
       had never joined could sit here with another club's chips. */
    IF v_table_club IS NOT NULL AND v_cash THEN RETURN NULL; END IF;
    RETURN public.fn_player_home_club(p_user_id, p_preferred_club);
  END IF;
  RETURN public.fn_seat_club_for_user_membership_unchecked(
    p_user_id, p_table_id, p_preferred_club
  );
END;
$function$;

-- md5 fn_stamp_seat_club() 831ee329ccc5b1361575ca01c9ba9719
CREATE OR REPLACE FUNCTION public.fn_stamp_seat_club()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_refusal text;
BEGIN
  -- A SEAT KEEPS THE CLUB IT WAS SEATED UNDER (2026-09-10). Nothing that the
  -- stamp is derived from changed, and the seat already carries a club, so
  -- there is nothing to derive. This was 6.0 ms of club_members lookups on
  -- every stack write; see the migration header.
  IF TG_OP = 'UPDATE'
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
     AND NEW.table_id IS NOT DISTINCT FROM OLD.table_id
     AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
     AND NEW.club_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.user_id IS NOT NULL AND NEW.table_id IS NOT NULL THEN
    NEW.club_id := COALESCE(
      public.fn_seat_club_for_user(NEW.user_id, NEW.table_id, NEW.club_id),
      NEW.club_id
    );
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229): a live horse seat is
  -- funded only from the horse's assigned club, whatever routed it here.
  IF NEW.left_at IS NULL AND NEW.user_id IS NOT NULL
     AND public.fn_ca_horse_split_phase() <> 'inactive'
     -- A tournament seat is its entry's; only cash seats are judged here (20261102191900).
     AND NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = NEW.table_id AND t.tournament_id IS NOT NULL)
     AND COALESCE((SELECT p.is_horse FROM public.profiles p WHERE p.id = NEW.user_id), false) THEN
    v_refusal := public.fn_ca_horse_club_refusal(
      NEW.user_id, (SELECT t.club_id FROM public.tables t WHERE t.id = NEW.table_id), NEW.club_id, false);
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

-- md5 fn_stamp_seat_occupancy() 4d2645a24bd3b88d7ffc51097b37d640
CREATE OR REPLACE FUNCTION public.fn_stamp_seat_occupancy()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.occupancy_id := gen_random_uuid();
  ELSIF OLD.user_id IS DISTINCT FROM NEW.user_id
     OR OLD.table_id IS DISTINCT FROM NEW.table_id
     OR OLD.seat_number IS DISTINCT FROM NEW.seat_number
     OR (OLD.left_at IS NOT NULL AND NEW.left_at IS NULL) THEN
    NEW.occupancy_id := gen_random_uuid();
  ELSIF NEW.occupancy_id IS DISTINCT FROM OLD.occupancy_id THEN
    RAISE EXCEPTION 'SEAT_OCCUPANCY_IMMUTABLE' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$function$;

-- md5 fn_club_union_join_blockers(uuid) 70b3ab26af3a9617c39d3d25ad62b5a6
CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_treasury    numeric := 0;
  v_club_promo  numeric := 0;
  v_people      numeric := 0;
  v_people_n    int     := 0;
  v_horses      numeric := 0;
  v_horses_n    int     := 0;
  v_agents      numeric := 0;
  v_agents_n    int     := 0;
  v_felt        numeric := 0;
  v_felt_n      int     := 0;
  v_bbj         numeric := 0;
  v_spins       numeric := 0;
  v_waiting     numeric := 0;
  v_waiting_n   int     := 0;
  v_tickets     numeric := 0;
  v_tickets_n   int     := 0;
  v_insurance   numeric := 0;
  v_other       numeric := 0;
  v_prizes      numeric := 0;
  v_hands       int     := 0;
  v_addons      numeric := 0;
  v_old_cover   numeric := 0;
  v_total       numeric := 0;
  v_steps       text[]  := '{}';
BEGIN
  SELECT COALESCE(chip_treasury, 0), COALESCE(promo_balance, 0), COALESCE(insurance_balance, 0), COALESCE(chip_pool, 0)
    INTO v_treasury, v_club_promo, v_insurance, v_other
    FROM clubs WHERE id = p_club_id;
  v_other := COALESCE(v_other, 0) + COALESCE((SELECT SUM(w.chip_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_old_cover := COALESCE((SELECT SUM(w.insurance_balance) FROM club_wallets w WHERE w.club_id = p_club_id), 0);
  v_insurance := COALESCE(v_insurance, 0) + v_old_cover;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_people, v_people_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND NOT COALESCE(cm.is_bot, false)
         AND NOT COALESCE(p.is_horse, false)
    ) s;

  -- Reported, never blocking. Dan 2026-08-26: "horses keep all there chips."
  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_horses, v_horses_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND (COALESCE(cm.is_bot, false) OR COALESCE(p.is_horse, false))
    ) s;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_agents, v_agents_n
    FROM (
      SELECT COALESCE(a.business_balance,0) + COALESCE(a.player_balance,0)
           + COALESCE(a.promo_balance,0) AS bal
        FROM agents a WHERE a.club_id = p_club_id
    ) s;

  -- Chips on the felt still block: a hand in progress is a player's money.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND ts.left_at IS NULL
     AND COALESCE(ts.stack, 0) <> 0
     AND NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(COALESCE(main_balance,0) + COALESCE(backup_balance,0)
                    + COALESCE(promo_balance,0)), 0)
    INTO v_bbj
    FROM bbj_pools WHERE club_id = p_club_id AND union_id IS NULL;

  -- v_horses is deliberately absent from this sum.
  -- The join pays this pool into the club's main bank, so it is the club's money.
  SELECT COALESCE(SUM(s.balance), 0) INTO v_spins
    FROM spin_bonus_pools s WHERE s.club_id = p_club_id;

  -- A cashout nobody answered left the wallet, and goes back to it if it is refused.
  SELECT COALESCE(SUM(w.amount), 0), COUNT(*) INTO v_waiting, v_waiting_n
    FROM (
      SELECT e.amount, e.player_id FROM chip_escrow e
        JOIN cashout_requests r ON r.id = e.cashout_request_id
       WHERE r.club_id = p_club_id AND e.released_at IS NULL
      UNION ALL
      SELECT h.amount, h.user_id FROM chip_escrow_holds h
       WHERE h.club_id = p_club_id AND h.status = 'held'
    ) w
    LEFT JOIN profiles p ON p.id = w.player_id
   WHERE NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(k.value), 0), COUNT(*) INTO v_tickets, v_tickets_n
    FROM tournament_tickets k
    LEFT JOIN profiles p ON p.id = k.holder_id
   WHERE k.club_id = p_club_id AND k.status = 'issued' AND NOT COALESCE(p.is_horse, false);

  -- Chips a player has paid in at a table, for the next hand. They left the wallet and are on no stack.
  SELECT COALESCE(SUM(a.amount), 0) INTO v_addons
    FROM table_pending_addons a JOIN tables t ON t.id = a.table_id
    LEFT JOIN profiles p ON p.id = a.user_id
   WHERE t.club_id = p_club_id AND a.resolved_at IS NULL AND NOT COALESCE(p.is_horse, false);

  -- Prize money an event of this club still owes, and prize money the club set aside for a leaderboard.
  SELECT COALESCE(SUM(COALESCE(e.prize_balance, 0) + COALESCE(e.bounty_balance, 0) + COALESCE(e.fee_balance, 0)), 0)
    INTO v_prizes
    FROM tournament_escrow e JOIN tournaments t ON t.id = e.tournament_id
   WHERE t.club_id = p_club_id;
  v_prizes := v_prizes + COALESCE((SELECT SUM(o.leaderboard_seed_remaining) FROM club_opening_setups o WHERE o.club_id = p_club_id), 0);

  -- A hand whose money has not all landed. What it still moves is not a balance yet, so it is a count.
  SELECT (SELECT COUNT(*) FROM cash_rake_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_bank_obligation_pending o JOIN tables t ON t.id = o.table_id WHERE t.club_id = p_club_id)
       + (SELECT COUNT(*) FROM hand_wallet_return_pending w WHERE w.club_id = p_club_id)
    INTO v_hands;

  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj
           + v_spins + v_waiting + v_tickets + v_insurance + v_other + v_prizes + v_addons;

  -- What to do, in the order that works: players first, the club's own money last.
  IF v_felt <> 0 THEN
    v_steps := v_steps || format('%s Chips Are On Your Tables. Ask Every Player To Leave, Then Close The Tables.', to_char(v_felt, 'FM999,999,999,990.00'));
  END IF;
  IF v_addons <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Add Ons Waiting For The Next Hand. They Go Back To The Player When The Table Closes.', to_char(v_addons, 'FM999,999,999,990.00'));
  END IF;
  IF v_hands > 0 THEN
    v_steps := v_steps || 'The Last Hand Is Still Being Settled. Try Again In A Minute.'::text;
  END IF;
  IF v_prizes <> 0 THEN
    v_steps := v_steps || format('%s Chips Are Prize Money Not Paid Yet. Finish Or Cancel The Events That Owe It.', to_char(v_prizes, 'FM999,999,999,990.00'));
  END IF;
  IF v_waiting <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Cash Outs Waiting For An Answer. Approve Or Decline Each One.', to_char(v_waiting, 'FM999,999,999,990.00'));
  END IF;
  IF v_tickets <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Unused Tournament Tickets. Redeem Or Cancel Each One.', to_char(v_tickets, 'FM999,999,999,990.00'));
  END IF;
  IF v_people <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Player Wallets, Yours Included. Claim Them Back To The Club Bank.', to_char(v_people, 'FM999,999,999,990.00'));
  END IF;
  IF v_agents <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In Agent Wallets. Claim Them Back To The Club Bank.', to_char(v_agents, 'FM999,999,999,990.00'));
  END IF;
  IF v_spins <> 0 THEN
    v_steps := v_steps || format('%s Chips Are In The Spins Wallet. Turn Spins Off When No Spin Is Running.', to_char(v_spins, 'FM999,999,999,990.00'));
  END IF;
  IF v_treasury + v_club_promo + v_bbj + v_insurance + v_other <> 0 THEN
    v_steps := v_steps || format('%s Chips Are The Club''s Own: Bank %s, Promo %s, Jackpot %s, Insurance %s. The Club Cannot Join While It Holds Them.',
      to_char(v_treasury + v_club_promo + v_bbj + v_insurance + v_other, 'FM999,999,999,990.00'),
      to_char(v_treasury + v_other, 'FM999,999,999,990.00'), to_char(v_club_promo, 'FM999,999,999,990.00'),
      to_char(v_bbj, 'FM999,999,999,990.00'), to_char(v_insurance, 'FM999,999,999,990.00'));
  END IF;

  RETURN jsonb_build_object(
    'club_id',         p_club_id,
    'is_empty',        (v_total = 0 AND v_hands = 0),
    'total',           v_total,
    'club_treasury',   v_treasury,
    'club_promo',      v_club_promo,
    'member_wallets',  v_people,
    'member_count',    v_people_n,
    'horse_wallets',   v_horses,
    'horse_count',     v_horses_n,
    'horses_block',    false,
    'agent_wallets',   v_agents,
    'agent_count',     v_agents_n,
    'chips_on_felt',   v_felt,
    'open_seats',      v_felt_n,
    'bbj_pool',        v_bbj,
    'spins_pool',      v_spins,
    'cashouts_waiting', v_waiting,
    'cashout_count',   v_waiting_n,
    'open_tickets',    v_tickets,
    'ticket_count',    v_tickets_n,
    'insurance_bank',  v_insurance,
    'old_wallet_insurance', v_old_cover,
    'other_stores',    v_other,
    'prizes_owed',     v_prizes,
    'hands_settling',  v_hands,
    'addons_waiting',  v_addons,
    'rake_this_week',  smarter_private.club_rake_recorded(p_club_id, NULL, public.fn_union_week_start(now()), 'infinity'),
    'steps',           to_jsonb(v_steps)
  );
END;
$function$;
