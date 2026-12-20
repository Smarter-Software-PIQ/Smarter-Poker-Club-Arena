-- Protected production preimages captured 2026-12-20. Function definitions only.
CREATE OR REPLACE FUNCTION public.fn_cashier_promo_ticket_send(p_club_id uuid, p_holder_id uuid, p_value numeric, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_me           uuid := auth.uid();
  v_key          text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_role         text;
  v_holder_role  text;
  v_prior        record;
  v_sender_id    uuid;
  v_promo        numeric;
  v_after        numeric;
  v_limit_time   timestamptz;
  v_sent         numeric;
  v_remaining    numeric;
  v_ticket_id    uuid;
  v_context      jsonb;
  v_setting      text;
begin
  if v_me is null then
    return jsonb_build_object('success', false, 'error', 'Not Authenticated');
  end if;
  if v_key is null or length(v_key) > 300 then
    return jsonb_build_object('success', false, 'error', 'A Retry Key Is Required For Every Ticket');
  end if;
  if p_club_id is null or p_holder_id is null or p_holder_id = v_me then
    return jsonb_build_object('success', false, 'error', 'Choose Another Active Member');
  end if;
  if p_value is null or p_value <= 0 or p_value > 1e9 or p_value <> round(p_value, 2) then
    return jsonb_build_object('success', false, 'error', 'Enter A Valid Ticket Value');
  end if;

  -- The cashier lock order every wallet door uses: the club's agent agreement
  -- mutex (which serializes every promo core and so the shared allowance),
  -- then the club hierarchy, then the retry key.
  perform pg_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('ticket:' || v_key, 0));

  select ct.* into v_prior
    from public.chip_transactions ct
   where ct.metadata ->> 'idempotency_key' = v_key
   limit 1;
  if found then
    if v_prior.club_id is distinct from p_club_id
       or v_prior.from_user_id is distinct from v_me
       or v_prior.to_user_id is distinct from p_holder_id
       or v_prior.amount is distinct from p_value
       or v_prior.metadata ->> 'ticket_id' is null
       or not (v_prior.transaction_type = 'tournament_ticket_issue'
               or (v_prior.transaction_type = 'promo_wallet_send'
                   and v_prior.metadata ->> 'destination' = 'tournament_ticket')) then
      return jsonb_build_object('success', false, 'error', 'That Retry Key Belongs To A Different Ticket');
    end if;
    return jsonb_build_object('success', true, 'replayed', true,
      'ticket_id', v_prior.metadata ->> 'ticket_id',
      'transaction_id', v_prior.id,
      'source', case when v_prior.transaction_type = 'promo_wallet_send'
                     then 'promo_wallet' else 'player_wallet' end,
      'sender_promo_after', (v_prior.metadata ->> 'sender_promo_after')::numeric);
  end if;

  v_role := public.fn_club_bank_role(p_club_id);
  if v_role is null
     or v_role not in ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only An Owner, Co-Owner, Super Agent, Agent, Or Sub Agent May Send A Ticket From A Promo Wallet');
  end if;
  if not public.fn_club_cashier_can_transact(p_club_id, v_me, p_holder_id) then
    return jsonb_build_object('success', false, 'error', 'That Member Is Not In Your Downline');
  end if;

  select a.id, coalesce(a.promo_wallet_balance, 0)
    into v_sender_id, v_promo
    from public.agents a
   where a.club_id = p_club_id and a.user_id = v_me
   for update;
  if v_sender_id is null then
    return jsonb_build_object('success', false,
      'error', 'You Do Not Hold A Promo Wallet In This Club');
  end if;
  if v_promo < p_value then
    return jsonb_build_object('success', false, 'error', 'Insufficient Promo Wallet Balance',
      'balance', v_promo, 'requested', p_value);
  end if;

  select cm.role into v_holder_role
    from public.club_members cm
   where cm.club_id = p_club_id
     and cm.user_id = p_holder_id
     and coalesce(cm.status, 'active') in ('active', 'approved')
   for update;
  if v_holder_role is null then
    return jsonb_build_object('success', false, 'error', 'Recipient Is Not An Active Member Of This Club');
  end if;
  if v_holder_role = 'admin' then
    return jsonb_build_object('success', false, 'error', 'An Admin Does Not Hold A Player Wallet');
  end if;

  -- The one allowance fn_promo_wallet_send_core_20261004 enforces, read the
  -- same way: gross promo receipts to this downline from every agent rank in
  -- the last 168 hours. A promo ticket's receipt is one of those rows.
  v_limit_time := clock_timestamp();
  if v_role in ('super_agent', 'agent', 'sub_agent') then
    if current_setting('transaction_isolation') <> 'read committed' then
      return jsonb_build_object('success', false,
        'error', 'Promo Sends Require A Fresh Read Committed Transaction',
        'error_code', 'promo_limit_snapshot');
    end if;
    -- Unified 7-day downline promo allowance across all funding sources
    -- (promo_wallet_send plus agent_wallet_send/peer_transfer -> promo_wallet).
    v_sent := public.fn_ca_agent_promo_downline_sent_7d(p_club_id, p_holder_id, v_limit_time);
    v_remaining := greatest(0::numeric, 50::numeric - v_sent);
    if p_value > v_remaining then
      return jsonb_build_object('success', false,
        'error', format('Promo Limit: This Downline Can Receive Only 50 Chips From All Agents Combined In Any 7 Days. %s Chips Remain.', v_remaining),
        'error_code', 'promo_downline_seven_day_limit',
        'limit_chips', 50, 'window_hours', 168,
        'sent_last_7_days', v_sent, 'remaining_chips', v_remaining);
    end if;
    -- One agent's own ceiling across both promo doors (Dan, 2026-11-14).
    declare
      v_agent_cap jsonb := public.fn_ca_agent_promo_daily_allowance(p_club_id, v_me, v_limit_time);
    begin
      if p_value > (v_agent_cap ->> 'remaining_chips')::numeric then
        return jsonb_build_object('success', false,
          'error', format('Promo Limit: An Agent Can Send Only %s Promo Chips In Any 24 Hours. %s Chips Remain.',
                          v_agent_cap ->> 'limit_chips', v_agent_cap ->> 'remaining_chips'),
          'error_code', 'promo_agent_daily_limit',
          'limit_chips', (v_agent_cap ->> 'limit_chips')::numeric, 'window_hours', 24,
          'sent_last_24_hours', (v_agent_cap ->> 'sent_last_24_hours')::numeric,
          'remaining_chips', (v_agent_cap ->> 'remaining_chips')::numeric);
      end if;
    end;
  end if;

  -- Promo float to the ticket escrow. The agents autoledger writes the one
  -- leg (promo_wallet -> escrow, ticket_issue) from this declaration, and the
  -- issued ticket row is the escrow balance it names.
  v_ticket_id := gen_random_uuid();
  select jsonb_object_agg(k, coalesce(current_setting(k, true), '')) into v_context
    from unnest(array['app.ledger_category', 'app.ledger_counterparty',
                      'app.ledger_counterparty_entity', 'app.ledger_counterparty_label',
                      'app.ledger_tournament', 'app.ledger_autoskip_agents']) settings(k);
  perform set_config('app.ledger_tournament', '', true);
  perform set_config('app.ledger_category', 'ticket_issue', true);
  perform set_config('app.ledger_counterparty', 'escrow', true);
  perform set_config('app.ledger_counterparty_entity', v_ticket_id::text, true);
  perform set_config('app.ledger_counterparty_label', '', true);
  perform set_config('app.ledger_autoskip_agents', '', true);
  update public.agents
     set promo_wallet_balance = coalesce(promo_wallet_balance, 0) - p_value,
         updated_at = now()
   where id = v_sender_id
     and coalesce(promo_wallet_balance, 0) >= p_value
   returning promo_wallet_balance into v_after;
  for v_setting in select jsonb_object_keys(v_context) loop
    perform set_config(v_setting, v_context ->> v_setting, true);
  end loop;
  if v_after is null then
    return jsonb_build_object('success', false, 'error', 'Insufficient Promo Wallet Balance');
  end if;

  insert into public.tournament_tickets (id, club_id, issued_by, holder_id, value, note)
  values (v_ticket_id, p_club_id, v_me, p_holder_id, p_value, 'Promo Cashier Ticket');

  insert into public.chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after, created_at)
  values
    (p_club_id, v_me, p_holder_id, p_value, 'promo_wallet_send', 'Promo Ticket Issued',
     jsonb_build_object(
       'idempotency_key', v_key,
       'destination', 'tournament_ticket',
       'source', 'promo_wallet',
       'actor_role', v_role,
       'recipient_role', v_holder_role,
       'ticket_id', v_ticket_id,
       'escrow_entity_id', v_ticket_id,
       'issuer_id', v_me,
       'holder_id', p_holder_id,
       'value', p_value,
       'play_through_subject', true,
       'sender_promo_after', v_after),
     null, v_limit_time);

  return jsonb_build_object('success', true, 'replayed', false,
    'ticket_id', v_ticket_id, 'source', 'promo_wallet',
    'sender_promo_after', v_after);
end
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_find_cashier_entry_ticket_for(p_tournament_id uuid, p_beneficiary_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_split record;
  v_is_bounty boolean;
  v_tk public.tournament_tickets%ROWTYPE;
BEGIN
  IF p_tournament_id IS NULL OR p_beneficiary_id IS NULL THEN
    RETURN jsonb_build_object('ok',true,'ticket_id',NULL);
  END IF;
  SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF v_t.id IS NULL THEN
    RETURN jsonb_build_object('ok',true,'ticket_id',NULL);
  END IF;
  v_is_bounty := COALESCE(v_t.is_bounty,false) OR COALESCE(v_t.is_pko,false)
              OR COALESCE(v_t.is_mystery_bounty,false);
  SELECT * INTO v_split FROM public.fn_tournament_entry_split(
    v_t.buy_in_amount, v_t.buy_in_fee, v_t.bounty_amount, v_is_bounty);
  /* Exact contract only. If the tournament's price moved after the ticket was
     sent, the ticket does not match, the player enters from their wallet like
     anyone else, and the ticket is paid out when the tournament closes. */
  SELECT tk.* INTO v_tk
    FROM public.tournament_tickets tk
    LEFT JOIN public.tournament_ticket_entry_targets b ON tk.id = b.ticket_id
   WHERE public.fn_ca_tournament_unit_cents(p_tournament_id)=1
     AND (b.ticket_id IS NULL OR (b.tournament_id = p_tournament_id AND b.holder_id = p_beneficiary_id))
     AND tk.holder_id = p_beneficiary_id
     AND tk.status = 'issued'
     AND tk.redemption_mode = 'wallet_chips'
     AND tk.value = v_split.charge
     AND ((b.ticket_id IS NULL AND tk.source_tournament_id IS NULL
           AND tk.source_refund_entitlement_id IS NULL)
       OR (tk.club_id = b.club_id AND tk.issued_by = b.issued_by
           AND tk.value = b.value AND b.entry_prize = v_split.prize
           AND b.entry_bounty = v_split.bounty AND b.entry_fee = v_split.rake))
     AND EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = tk.club_id AND m.user_id = p_beneficiary_id
                    AND COALESCE(m.status,'active') IN ('active','approved'))
     AND public.fn_tournament_club_for_user(
           p_beneficiary_id, p_tournament_id, tk.club_id) IS NOT DISTINCT FROM tk.club_id
   ORDER BY (b.ticket_id IS NULL), tk.created_at, tk.id
   LIMIT 1;
  IF v_tk.id IS NULL THEN
    RETURN jsonb_build_object('ok',true,'ticket_id',NULL);
  END IF;
  RETURN jsonb_build_object(
    'ok',true,'ticket_id',v_tk.id,'ticket_value',v_tk.value,
    'entry_prize',v_split.prize,'entry_bounty',v_split.bounty,
    'entry_fee',v_split.rake,'source_satellite_id',NULL,
    'ticket_kind','cashier_entry_ticket');
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_use_cashier_entry_ticket(p_tournament_id uuid, p_ticket_id uuid, p_beneficiary_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := p_beneficiary_id;
  v_t public.tournaments%ROWTYPE;
  v_tk public.tournament_tickets%ROWTYPE;
  v_bind public.tournament_ticket_entry_targets%ROWTYPE;
  v_split record;
  v_is_bounty boolean;
  v_is_horse boolean;
  v_before numeric;
  v_after_credit numeric;
  v_after numeric;
  v_context jsonb;
  v_setting text;
  v_prev_paying text := current_setting('app.ca_entry_paying_club', true);
  v_result jsonb;
  v_reason text;
  v_registration uuid;
  v_receipt uuid;
  v_issue public.chip_transactions%ROWTYPE;
  v_enforced_from timestamptz;
  v_redeem_ledger_id uuid;
BEGIN
  IF p_tournament_id IS NULL OR p_ticket_id IS NULL OR v_uid IS NULL THEN
    RAISE EXCEPTION 'tournament, ticket and beneficiary ids are required'
      USING ERRCODE = '22004';
  END IF;

  -- The satellite ticket door's lock order: settlement lane, the shared
  -- admission lock, the admission contract, the tournament, then the ticket.
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  PERFORM pg_advisory_xact_lock_shared(530090,1);
  PERFORM public.fn_ca_lock_mtt_admission_contract();
  IF public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok',false,'reason','platform_frozen');
  END IF;
  SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id FOR UPDATE;
  IF v_t.id IS NULL THEN
    RETURN jsonb_build_object('ok',false,'reason','tournament_not_found');
  END IF;
  SELECT * INTO v_tk FROM public.tournament_tickets tk WHERE tk.id = p_ticket_id FOR UPDATE;
  IF v_tk.id IS NULL THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_not_found');
  END IF;
  SELECT * INTO v_bind FROM public.tournament_ticket_entry_targets b
   WHERE b.ticket_id = v_tk.id;
  IF v_bind.ticket_id IS NULL THEN
    -- A value ticket has no event binding. Price it against the selected
    -- event now, under the same event/ticket locks, without persisting a bind.
    -- This cannot convert satellite/refund entitlements or Diamonds to chips.
    IF v_tk.redemption_mode IS DISTINCT FROM 'wallet_chips'
       OR v_tk.source_tournament_id IS NOT NULL
       OR v_tk.source_refund_entitlement_id IS NOT NULL
       OR public.fn_ca_tournament_unit_cents(p_tournament_id) IS DISTINCT FROM 1 THEN
      RETURN jsonb_build_object('ok',false,'reason','not_a_cashier_entry_ticket');
    END IF;
    v_is_bounty := COALESCE(v_t.is_bounty,false) OR COALESCE(v_t.is_pko,false)
                OR COALESCE(v_t.is_mystery_bounty,false);
    SELECT * INTO v_split FROM public.fn_tournament_entry_split(
      v_t.buy_in_amount,v_t.buy_in_fee,v_t.bounty_amount,v_is_bounty);
    IF v_tk.value IS DISTINCT FROM v_split.charge THEN
      RETURN jsonb_build_object('ok',false,'reason','ticket_entry_contract_mismatch');
    END IF;
    v_bind.ticket_id:=v_tk.id;
    v_bind.tournament_id:=p_tournament_id;
    v_bind.holder_id:=v_tk.holder_id;
    v_bind.club_id:=v_tk.club_id;
    v_bind.issued_by:=v_tk.issued_by;
    v_bind.value:=v_tk.value;
    v_bind.entry_prize:=v_split.prize;
    v_bind.entry_bounty:=v_split.bounty;
    v_bind.entry_fee:=v_split.rake;
  END IF;
  IF v_tk.holder_id IS DISTINCT FROM v_uid OR v_bind.holder_id IS DISTINCT FROM v_uid THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_not_owned');
  END IF;
  IF v_bind.tournament_id IS DISTINCT FROM p_tournament_id THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_for_another_tournament');
  END IF;
  IF v_tk.redemption_mode IS DISTINCT FROM 'wallet_chips'
     OR v_tk.club_id IS DISTINCT FROM v_bind.club_id
     OR v_tk.issued_by IS DISTINCT FROM v_bind.issued_by
     OR v_tk.value IS DISTINCT FROM v_bind.value THEN
    RAISE EXCEPTION 'cashier entry ticket % does not match its binding', v_tk.id
      USING ERRCODE = 'P0404';
  END IF;

  IF v_tk.status = 'redeemed' THEN
    -- An ambiguous-response retry: the entry already happened.
    SELECT ct.id INTO v_receipt FROM public.chip_transactions ct
     WHERE ct.transaction_type = 'tournament_ticket_redeem'
       AND ct.metadata->>'ticket_id' = v_tk.id::text
       AND ct.metadata->>'reason' = 'tournament_entry'
       AND ct.metadata->>'target_tournament_id' = p_tournament_id::text
     LIMIT 1;
    SELECT tp.id INTO v_registration FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id AND tp.user_id = v_uid
     ORDER BY tp.registered_at DESC NULLS LAST LIMIT 1;
    IF v_receipt IS NOT NULL AND v_registration IS NOT NULL THEN
      RETURN jsonb_build_object('ok',true,'replayed',true,'ticket_id',v_tk.id,
        'registration_id',v_registration,'ticket_value',v_tk.value,
        'wallet_chips_credited',0);
    END IF;
    RETURN jsonb_build_object('ok',false,'reason','ticket_already_used');
  END IF;
  IF v_tk.status <> 'issued' THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_not_available');
  END IF;

  v_is_bounty := COALESCE(v_t.is_bounty,false) OR COALESCE(v_t.is_pko,false)
              OR COALESCE(v_t.is_mystery_bounty,false);
  SELECT * INTO v_split FROM public.fn_tournament_entry_split(
    v_t.buy_in_amount, v_t.buy_in_fee, v_t.bounty_amount, v_is_bounty);
  IF v_split.charge IS DISTINCT FROM v_bind.value
     OR v_split.prize IS DISTINCT FROM v_bind.entry_prize
     OR v_split.bounty IS DISTINCT FROM v_bind.entry_bounty
     OR v_split.rake IS DISTINCT FROM v_bind.entry_fee THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_entry_contract_mismatch');
  END IF;
  IF public.fn_tournament_club_for_user(v_uid, p_tournament_id, v_tk.club_id)
       IS DISTINCT FROM v_tk.club_id THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_source_club_unavailable');
  END IF;

  SELECT COALESCE(p.is_horse,false) INTO v_is_horse FROM public.profiles p WHERE p.id = v_uid;
  v_is_horse := COALESCE(v_is_horse,false);
  IF NOT v_is_horse AND auth.uid() IS DISTINCT FROM v_uid THEN
    -- A person is entered only by their own session; a horse has no browser
    -- and is entered by the engine (CLAUDE.md 10.5, the input device).
    RAISE EXCEPTION 'a cashier entry ticket is used by its own holder'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.chip_balance INTO v_before FROM public.club_members m
   WHERE m.club_id = v_tk.club_id AND m.user_id = v_uid
     AND COALESCE(m.status,'active') IN ('active','approved')
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok',false,'reason','ticket_club_membership_inactive');
  END IF;
  v_before := COALESCE(v_before,0);

  BEGIN
    -- (a) Escrow -> the holder's wallet in the ticket's club, journaled and
    --     receipted exactly as fn_redeem_tournament_ticket does it.
    SELECT jsonb_object_agg(k,COALESCE(current_setting(k,true),'')) INTO v_context
      FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty',
                        'app.ledger_counterparty_entity','app.ledger_tournament']) settings(k);
    PERFORM set_config('app.ledger_tournament','',true);
    PERFORM set_config('app.ledger_category','ticket_redeem',true);
    PERFORM set_config('app.ledger_counterparty','escrow',true);
    PERFORM set_config('app.ledger_counterparty_entity',v_tk.id::text,true);
    UPDATE public.club_members
       SET chip_balance = COALESCE(chip_balance,0) + v_tk.value, updated_at = now()
     WHERE club_id = v_tk.club_id AND user_id = v_uid
       AND COALESCE(status,'active') IN ('active','approved')
     RETURNING chip_balance INTO v_after_credit;
    FOR v_setting IN SELECT jsonb_object_keys(v_context) LOOP
      PERFORM set_config(v_setting,v_context->>v_setting,true);
    END LOOP;
    IF v_after_credit IS DISTINCT FROM round(v_before + v_tk.value,2) THEN
      RAISE EXCEPTION 'cashier entry ticket % credit did not land exactly', v_tk.id
        USING ERRCODE = 'P0404';
    END IF;
    UPDATE public.tournament_tickets
       SET status = 'redeemed', redeemed_at = now()
     WHERE id = v_tk.id AND status = 'issued';
    INSERT INTO public.chip_transactions(
      club_id,from_user_id,to_user_id,amount,transaction_type,notes,
      balance_after,metadata)
    VALUES(
      v_tk.club_id,NULL,v_uid,v_tk.value,'tournament_ticket_redeem',
      'Tournament Ticket Used For Entry',v_after_credit,
      jsonb_build_object(
        'ticket_id',v_tk.id,'issuer_id',v_tk.issued_by,'holder_id',v_uid,
        'escrow_action','release_to_holder','reason','tournament_entry',
        'target_tournament_id',p_tournament_id,
        'holder_balance_after',v_after_credit))
    RETURNING id INTO v_receipt;
    INSERT INTO public.wallet_transactions(
      user_id,wallet_type,type,amount,category,description,balance_after)
    VALUES(
      v_uid,'PLAYER','credit',v_tk.value,'transfer',
      'Tournament Ticket Used For Entry',v_after_credit);

    -- Promo-funded tickets issued after Promo Play Through enforcement carry the
    -- same play-through grant into the holder wallet right before tournament
    -- registration spends it; a refused registration (CT001) rolls both back.
    SELECT ct.* INTO v_issue
      FROM public.chip_transactions ct
     WHERE ct.transaction_type='promo_wallet_send'
       AND ct.metadata->>'destination'='tournament_ticket'
       AND ct.metadata->>'ticket_id'=v_tk.id::text
     LIMIT 1;
    IF FOUND THEN
      SELECT s.enforced_from INTO v_enforced_from
        FROM public.ca_promo_play_through_settings s
       WHERE s.id;
      IF v_enforced_from IS NOT NULL
         AND COALESCE(v_issue.created_at,v_tk.created_at)>=v_enforced_from THEN
        SELECT cl.id INTO v_redeem_ledger_id
          FROM public.chip_ledger cl
         WHERE cl.club_id=v_tk.club_id
           AND cl.from_type='escrow'
           AND cl.from_entity_id=v_tk.id
           AND cl.to_type='player_wallet'
           AND cl.to_entity_id=v_uid
           AND cl.category='ticket_redeem'
         ORDER BY cl.created_at DESC, cl.id DESC
         LIMIT 1;
        PERFORM public.fn_ca_promo_play_through_record_grant(
          v_tk.club_id,
          v_uid,
          v_tk.value,
          'promo_ticket_redeem',
          'promo_ticket_redeem:'||v_tk.id::text,
          v_redeem_ledger_id,
          'promo_wallet',
          v_tk.issued_by,
          NULL
        );
      END IF;
    END IF;

    -- (b) The ordinary entry door, paid from that same wallet.
    PERFORM set_config('app.ca_entry_paying_club',
      p_tournament_id::text||':'||v_uid::text||':'||v_tk.club_id::text, true);
    IF v_is_horse THEN
      v_result := public.fn_register_horse_for_tournament_before_atomic_lifecycle_gate(
        p_tournament_id, v_uid);
    ELSE
      v_result := public.fn_register_for_tournament_before_terminal_seat_gate(
        p_tournament_id, false);
    END IF;
    PERFORM set_config('app.ca_entry_paying_club', COALESCE(v_prev_paying,''), true);
    IF NOT COALESCE((v_result->>'ok')::boolean,false) THEN
      RAISE EXCEPTION USING ERRCODE = 'CT001',
        MESSAGE = COALESCE(NULLIF(v_result->>'reason',''),'registration_refused');
    END IF;

    -- (c) The wallet nets to zero exactly, in the ticket's club, or nothing
    --     happened.
    SELECT m.chip_balance INTO v_after FROM public.club_members m
     WHERE m.club_id = v_tk.club_id AND m.user_id = v_uid;
    SELECT tp.id INTO v_registration FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id AND tp.user_id = v_uid
       AND tp.id = (v_result->>'registration_id')::uuid;
    IF v_after IS DISTINCT FROM v_before OR v_registration IS NULL
       OR (v_result->>'cost')::numeric IS DISTINCT FROM v_tk.value THEN
      RAISE EXCEPTION 'cashier entry ticket % entry was not paid exactly from its own credit (% -> %)',
        v_tk.id, v_before, v_after USING ERRCODE = 'P0404';
    END IF;
  EXCEPTION WHEN SQLSTATE 'CT001' THEN
    v_reason := SQLERRM;
    PERFORM set_config('app.ca_entry_paying_club', COALESCE(v_prev_paying,''), true);
    RETURN jsonb_build_object('ok',false,'reason',v_reason,'ticket_id',v_tk.id);
  END;

  RETURN v_result || jsonb_build_object(
    'ok',true,'replayed',false,'ticket_id',v_tk.id,
    'registration_id',v_registration,'ticket_value',v_tk.value,
    'ticket_kind','cashier_entry_ticket','redeem_transaction_id',v_receipt,
    'wallet_chips_credited',0);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_fund_from_balance(p_ledger uuid, p_before numeric, p_kind text, p_entity uuid, p_covered numeric DEFAULT 0)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;prior public.ca_promo_funding_custody_receipts%ROWTYPE;
 ids uuid[];active_ids uuid[];expired_ids uuid[];locked numeric:=0;expired numeric:=0;requested numeric;moved numeric:=0;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type NOT IN('player_wallet','agent_wallet') OR l.amount<=0 OR l.club_id IS NULL
  OR COALESCE(l.status,'posted')<>'posted' OR p_before IS NULL OR p_before<l.amount
  OR p_before::text IN('NaN','Infinity','-Infinity') OR p_entity IS NULL
  OR p_covered IS NULL OR p_covered<0 OR p_covered>l.amount THEN
  RAISE EXCEPTION 'original_promo_funding_balance_required'; END IF;
 SELECT * INTO prior FROM public.ca_promo_funding_custody_receipts WHERE ledger_id=l.id;
 IF FOUND THEN
  IF prior.source_balance_before IS DISTINCT FROM p_before OR prior.destination_kind IS DISTINCT FROM p_kind
   OR prior.destination_id IS DISTINCT FROM p_entity OR prior.covered_amount IS DISTINCT FROM p_covered THEN RAISE EXCEPTION 'original_promo_funding_receipt_conflict'; END IF;
  RETURN prior.principal_moved;
 END IF;
 PERFORM public.fn_ca_promo_profit_prelock_source(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 -- 20261119175942: when the source wallet holds zero open-grant principal custody,
 -- locked = expired = moved = 0 identically; skip settle and fee-history scan.
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp())
  AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.club_id=l.club_id AND g.user_id=l.from_entity_id
    AND g.closed_at IS NULL AND c.kind=l.from_type
    AND c.entity_id=l.from_entity_id AND c.amount>0) THEN
  PERFORM public.fn_ca_promo_play_through_settle(l.club_id,l.from_entity_id);
  SELECT array_agg(s.grant_id),array_agg(s.grant_id) FILTER(WHERE s.state='locked'),
   array_agg(s.grant_id) FILTER(WHERE s.state='expired_pending') INTO ids,active_ids,expired_ids
   FROM public.fn_ca_promo_play_through_state(l.club_id,l.from_entity_id) s
   WHERE s.state IN('locked','expired_pending');
  SELECT COALESCE(sum(c.amount),0),COALESCE(sum(c.amount) FILTER(WHERE c.grant_id=ANY(expired_ids)),0)
   INTO locked,expired FROM public.ca_promo_principal_custody c
   WHERE c.grant_id=ANY(ids) AND c.kind=l.from_type AND c.entity_id=l.from_entity_id;
  -- Table exits remain unconditional. A new admission cannot renew expired
  -- principal while its original fund return awaits the bounded expiry tick.
  IF p_kind IN('table_stack','pending_addon','event') AND l.amount>p_before-expired THEN
   RAISE EXCEPTION 'Expired Promo Is Awaiting Return To Its Original Fund. Use Your Cashable Chips Or Unexpired Promo For A New Entry.'
    USING ERRCODE='P0001',HINT='expired_promo_cannot_fund_new_play';
  END IF;
  requested:=LEAST(locked,GREATEST(l.amount-GREATEST(p_before-locked,0),0));
  moved:=public.fn_ca_promo_move_selected_custody(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,p_kind,p_entity,requested,'spent',
   CASE WHEN p_kind IN('table_stack','pending_addon','event') THEN active_ids ELSE ids END);
 END IF;
 INSERT INTO public.ca_promo_funding_custody_receipts(ledger_id,source_balance_before,amount,covered_amount,destination_kind,destination_id,principal_before,principal_moved)
  VALUES(l.id,p_before,l.amount,p_covered,p_kind,p_entity,locked,moved);
 RETURN moved;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_on_funding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;held numeric;n numeric;
BEGIN
 PERFORM public.fn_ca_promo_profit_snapshot_funding(NEW.ledger_id);
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=NEW.ledger_id;
 held:=public.fn_ca_promo_integrity_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 IF held+NEW.principal_before>NEW.source_balance_before THEN RAISE EXCEPTION 'restricted_principal_exceeds_original_balance'; END IF;
 n:=LEAST(held,GREATEST(NEW.amount-GREATEST(NEW.source_balance_before-NEW.principal_before-held,0),0));
 n:=public.fn_ca_promo_integrity_move(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,
  NEW.destination_kind,NEW.destination_id,n);
 INSERT INTO public.ca_promo_integrity_funding VALUES(l.id,held,n);
 IF NEW.destination_kind='event' THEN PERFORM public.fn_ca_promo_integrity_record_event(l.id); END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_on_funding()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE h public.ca_promo_profit_funding_sources%ROWTYPE;r record;current_w numeric;current_o numeric;oh numeric;n numeric;leftover numeric;own_same boolean;
BEGIN
 SELECT * INTO STRICT h FROM public.ca_promo_profit_funding_sources WHERE ledger_id=NEW.ledger_id;
 own_same:=h.source_kind=h.destination_kind AND h.source_entity_id=h.destination_id AND h.source_club_id=h.destination_club_id;
 leftover:=CASE WHEN own_same THEN 0 ELSE LEAST(h.profit_before-h.overlap_before,GREATEST(h.amount-(h.source_balance_before-h.principal_before-h.profit_before-h.integrity_before+h.overlap_before),0)) END;
 FOR r IN SELECT x.* FROM jsonb_to_recordset(h.source_lots)x(grant_id uuid,profit_before numeric,overlap_before numeric,cases jsonb)
 JOIN public.ca_promo_play_through_grants g ON g.id=x.grant_id ORDER BY g.granted_at,g.id LOOP
  SELECT COALESCE(sum(o.amount),0) INTO current_o FROM public.ca_promo_profit_integrity_overlap o
   WHERE o.grant_id=r.grant_id AND o.club_id=h.source_club_id AND o.user_id=h.user_id AND o.kind=h.source_kind AND o.entity_id=h.source_entity_id
   AND o.case_id IN(SELECT (x->>'case_id')::uuid FROM jsonb_array_elements(r.cases)x);
  oh:=r.overlap_before-current_o;
  SELECT COALESCE(sum(c.amount),0) INTO current_w FROM public.ca_promo_profit_custody c WHERE c.grant_id=r.grant_id AND c.club_id=h.source_club_id AND c.user_id=h.user_id AND c.kind=h.source_kind AND c.entity_id=h.source_entity_id;
  IF oh<0 OR oh>r.overlap_before OR r.profit_before-current_w<>oh THEN RAISE EXCEPTION 'original_winnings_H_movement_incomplete';END IF;
  n:=LEAST(r.profit_before-r.overlap_before,leftover);
  PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,h.source_club_id,h.user_id,h.source_kind,h.source_entity_id,h.destination_kind,h.destination_id,n,h.destination_club_id,h.user_id);
  INSERT INTO public.ca_promo_profit_funding_lots VALUES(h.ledger_id,r.grant_id,r.profit_before,r.overlap_before,n+oh,oh);
  leftover:=leftover-n;
 END LOOP;
 IF leftover<>0 THEN RAISE EXCEPTION 'original_winnings_funding_lots_incomplete';END IF;
 IF h.destination_kind='event' THEN PERFORM public.fn_ca_promo_profit_record_event(h.ledger_id);END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_cashier_promo_ticket_batch(p_club_id uuid, p_items jsonb, p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_me      uuid := auth.uid();
  v_item    jsonb;
  v_result  jsonb;
  v_results jsonb := '[]'::jsonb;
  v_user_id uuid;
  v_amount  numeric;
  v_seen    uuid[] := '{}'::uuid[];
begin
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  if v_me is null then
    return jsonb_build_object('success', false, 'error', 'Not Authenticated');
  end if;
  if p_club_id is null or p_batch_id is null then
    return jsonb_build_object('success', false, 'error', 'Club And Batch Retry Key Are Required');
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1
     or jsonb_array_length(p_items) > 25 then
    return jsonb_build_object('success', false, 'error', 'A Batch Must Contain Between 1 And 25 Recipients');
  end if;

  -- Validate the complete envelope before the first item can move money.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'user_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(v_item ->> 'amount', '') !~ '^[0-9]+([.][0-9]+)?$' then
      return jsonb_build_object('success', false, 'error', 'Every Batch Item Needs A Valid Recipient And Amount');
    end if;
    v_user_id := (v_item ->> 'user_id')::uuid;
    v_amount := (v_item ->> 'amount')::numeric;
    if v_user_id = any(v_seen) then
      return jsonb_build_object('success', false, 'error', 'A Recipient May Appear Only Once Per Batch');
    end if;
    v_seen := array_append(v_seen, v_user_id);
    if v_amount <= 0 or v_amount > 1e9 or v_amount <> round(v_amount, 2) then
      return jsonb_build_object('success', false, 'error', 'Every Amount Must Be Positive And Use Hundredths At Most');
    end if;
    if nullif(btrim(coalesce(v_item ->> 'idempotency_key', '')), '') is null then
      return jsonb_build_object('success', false, 'error', 'Every Ticket Needs Its Own Retry Key');
    end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_user_id := (v_item ->> 'user_id')::uuid;
    v_amount := (v_item ->> 'amount')::numeric;
    begin
      v_result := public.fn_cashier_promo_ticket_send(
        p_club_id, v_user_id, v_amount, v_item ->> 'idempotency_key');
    exception when others then
      v_result := jsonb_build_object(
        'success', false, 'error', 'Transfer Failed', 'error_code', sqlstate);
    end;
    v_results := v_results || jsonb_build_array(
      jsonb_build_object('user_id', v_user_id) || coalesce(v_result, '{}'::jsonb));
  end loop;

  return jsonb_build_object(
    'success', true,
    'batch_id', p_batch_id,
    'results', v_results,
    'processed', jsonb_array_length(v_results));
end
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_move_selected_custody(p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_reason text, p_grants uuid[])
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;take numeric;left_to_move numeric:=p_amount;moved numeric:=0;
BEGIN
 IF p_amount IS NULL OR p_amount<0 OR p_amount::text IN('NaN','Infinity','-Infinity')
  OR p_reason NOT IN('spent','returned','expired','left_club') THEN RAISE EXCEPTION 'invalid_promo_custody_move'; END IF;
 IF p_to=p_from AND p_to_id=p_from_id THEN RETURN 0; END IF;
 FOR r IN SELECT c.grant_id,c.amount FROM public.ca_promo_principal_custody c
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE g.club_id=p_club AND g.user_id=p_user AND g.closed_at IS NULL
   AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0
   AND g.id=ANY(p_grants)
  ORDER BY g.granted_at,g.id FOR UPDATE OF g,c LOOP
  EXIT WHEN left_to_move<=0;
  take:=LEAST(r.amount,left_to_move);
  IF p_to IS NOT NULL THEN
   -- Both places change in one statement. This also conserves principal when
   -- an original money owner has SET CONSTRAINTS ALL IMMEDIATE in force.
   WITH departed AS (
    UPDATE public.ca_promo_principal_custody SET amount=amount-take
     WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
   ) INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount)
    SELECT departed.grant_id,p_to,p_to_id,take FROM departed
    ON CONFLICT(grant_id,kind,entity_id) DO UPDATE SET amount=ca_promo_principal_custody.amount+EXCLUDED.amount;
  ELSE
   WITH departed AS (
    UPDATE public.ca_promo_principal_custody SET amount=amount-take
     WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
   ) UPDATE public.ca_promo_play_through_grants SET remaining=remaining-take,
    closed_at=CASE WHEN remaining=take THEN clock_timestamp() ELSE NULL END,
    close_reason=CASE WHEN remaining=take THEN p_reason ELSE NULL END WHERE id IN(SELECT grant_id FROM departed);
  END IF;
  moved:=moved+take;left_to_move:=left_to_move-take;
 END LOOP;
 RETURN moved;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_record_grant(p_club_id uuid, p_user_id uuid, p_amount numeric, p_source_kind text, p_source_ref text, p_source_ledger_id uuid DEFAULT NULL::uuid, p_funded_from_type text DEFAULT NULL::text, p_funded_from_id uuid DEFAULT NULL::uuid, p_multiplier numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_settings public.ca_promo_play_through_settings%ROWTYPE;
  v_now      timestamptz := clock_timestamp();
  v_cycle    timestamptz;
  v_id       uuid;
  v_funded_from_id uuid := p_funded_from_id;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL
     OR p_amount IS NULL OR p_amount <= 0
     OR p_source_ref IS NULL OR btrim(p_source_ref) = '' THEN
    RAISE EXCEPTION 'promo play-through grant needs a club, a member, a positive amount and a source reference';
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN NULL;
  END IF;

  SELECT g.id INTO v_id
    FROM public.ca_promo_play_through_grants g
   WHERE g.source_ref = p_source_ref;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  -- Takes the member's advisory lock and closes whatever is already met, so
  -- a finished cycle never lends its old fees to a new grant.
  PERFORM public.fn_ca_promo_play_through_settle(p_club_id, p_user_id);

  SELECT min(g.cycle_started_at) INTO v_cycle
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  IF p_funded_from_type = 'union_wallet' AND p_funded_from_id IS NOT NULL THEN
    SELECT COALESCE(
      (SELECT uw.union_id FROM public.union_wallets uw
        WHERE uw.union_id = p_funded_from_id OR uw.id = p_funded_from_id
        LIMIT 1),
      p_funded_from_id)
      INTO v_funded_from_id;
  END IF;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, p_amount, p_amount,
    COALESCE(p_multiplier, v_settings.multiplier),
    p_source_kind, p_source_ref,
    p_source_ledger_id, p_funded_from_type, v_funded_from_id,
    COALESCE(v_cycle, v_now), v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT g.id INTO v_id
      FROM public.ca_promo_play_through_grants g
     WHERE g.source_ref = p_source_ref;
  END IF;

  RETURN v_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_seed_custody()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE place text;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT CASE WHEN l.to_type='agent_wallet' THEN 'agent_wallet' ELSE 'player_wallet' END
   INTO place FROM public.chip_ledger l WHERE l.id=NEW.source_ledger_id;
  INSERT INTO public.ca_promo_principal_custody VALUES(NEW.id,COALESCE(place,'player_wallet'),NEW.user_id,NEW.remaining);
 ELSIF NEW.closed_at IS NOT NULL THEN
  UPDATE public.ca_promo_principal_custody SET amount=0 WHERE grant_id=NEW.id AND amount<>0;
 END IF;
 RETURN NULL;
END $function$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_capture_entry_funding(p_charge_ledger_id uuid, p_promo_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;uid uuid;earning_club uuid;prior public.ca_promo_entry_fee_funding%ROWTYPE;starts timestamptz;
BEGIN
 SELECT enforced_from INTO starts FROM public.ca_promo_play_through_settings WHERE id;
 IF starts IS NULL THEN RETURN; END IF;
 p_promo_amount:=p_promo_amount+COALESCE((SELECT principal_moved FROM public.ca_promo_integrity_funding WHERE ledger_id=p_charge_ledger_id),0);
 SELECT * INTO l FROM public.chip_ledger WHERE id=p_charge_ledger_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_promo_entry_charge_missing' USING ERRCODE='23514'; END IF;
 IF l.created_at<starts THEN RETURN; END IF;
 IF l.to_type<>'prize_liability' OR l.club_id IS NULL OR COALESCE(l.status,'posted')<>'posted'
  OR l.amount<=0 OR l.amount::text IN('NaN','Infinity','-Infinity') OR p_promo_amount IS NULL
  OR p_promo_amount<0 OR p_promo_amount>l.amount OR p_promo_amount::text IN('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'invalid_original_promo_entry_funding' USING ERRCODE='23514';
 END IF;
 IF NOT ((l.from_type='player_wallet' AND l.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon'))
  OR (l.from_type='escrow' AND l.category='ticket_redeem') OR (l.from_type='prize_liability' AND l.category='tournament_buyin')) THEN
  RAISE EXCEPTION 'promo_entry_original_payer_missing' USING ERRCODE='23514'; END IF;
 SELECT identity.club_id,identity.user_id INTO earning_club,uid FROM public.fn_ca_promo_entry_charge_identity(l.id) identity;
 IF earning_club IS NULL OR uid IS NULL THEN RAISE EXCEPTION 'promo_entry_original_payer_missing' USING ERRCODE='23514'; END IF;
 INSERT INTO public.ca_promo_entry_fee_funding VALUES(l.id,earning_club,uid,l.amount,p_promo_amount,l.created_at)
  ON CONFLICT(charge_ledger_id) DO NOTHING;
 SELECT * INTO STRICT prior FROM public.ca_promo_entry_fee_funding WHERE charge_ledger_id=l.id;
 IF prior.club_id IS DISTINCT FROM earning_club OR prior.user_id IS DISTINCT FROM uid
  OR prior.charge_amount IS DISTINCT FROM l.amount OR prior.promo_amount IS DISTINCT FROM p_promo_amount
  OR prior.charged_at IS DISTINCT FROM l.created_at THEN
  RAISE EXCEPTION 'original_promo_entry_funding_conflict' USING ERRCODE='23514';
 END IF;
END $function$;
