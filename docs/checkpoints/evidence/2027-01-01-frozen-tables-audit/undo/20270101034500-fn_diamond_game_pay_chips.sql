CREATE OR REPLACE FUNCTION public.fn_diamond_game_pay_chips(p_category text, p_host uuid, p_kind text, p_club uuid, p_user uuid, p_amount numeric, p_key text, p_note text, p_meta jsonb, OUT promo_after numeric, OUT bank_after numeric, OUT cover_after numeric, OUT member_after numeric, OUT from_promo numeric, OUT from_bank numeric)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lock record;
  midway boolean := p_kind='union' AND p_host='fade0000-0000-0000-0000-000000000001'::uuid
    AND public.fn_diamond_spin_ledger_category(p_category);
  union_available numeric:=0; union_part numeric:=0; platform_part numeric:=0;
  union_after numeric; club_part numeric; policy public.ca_mint_policy%ROWTYPE;
  prior public.wheel_midway_chip_funding; issuer_room numeric; funded jsonb; leg record; copied numeric;
  v_unrestricted boolean := false;
BEGIN
  from_promo := 0;
  from_bank  := 0;
  IF COALESCE(p_amount, 0) <= 0 THEN
    SELECT c.o_promo, c.o_bank, c.o_cover INTO promo_after, bank_after, cover_after
      FROM public.fn_diamond_game_cover_lock(p_host, p_kind) c;
    SELECT COALESCE(m.chip_balance, 0) INTO member_after FROM public.club_members m
     WHERE m.club_id = p_club AND m.user_id = p_user LIMIT 1;
    RETURN;
  END IF;

  -- Resolve purchased-majority unrestricted payout flag (owner ruling 2026-12-30).
  IF COALESCE((p_meta ->> 'payout_unrestricted')::boolean, false)
     AND NULLIF(p_meta ->> 'spin_id', '') IS NOT NULL
     AND COALESCE((p_meta ->> 'welcome')::boolean, false) = false
     AND NULLIF(p_meta ->> 'bonus_ticket_id', '') IS NULL THEN
    v_unrestricted := true;
  ELSIF NULLIF(p_meta ->> 'spin_id', '') IS NOT NULL
        AND (p_meta ->> 'spin_id') ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT COALESCE(s.payout_unrestricted, false) INTO v_unrestricted
      FROM public.wheel_spins s
     WHERE s.id = (p_meta ->> 'spin_id')::uuid;
  ELSIF NULLIF(p_meta ->> 'award_id', '') IS NOT NULL
        AND (p_meta ->> 'award_id') ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT COALESCE(s.payout_unrestricted, false) INTO v_unrestricted
      FROM public.wheel_bonus_awards a
      JOIN public.wheel_spins s ON s.id = a.spin_id
     WHERE a.id = (p_meta ->> 'award_id')::uuid;
  ELSIF p_key LIKE 'plinko-drop:%' AND split_part(p_key, ':', 2) ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT COALESCE(s.payout_unrestricted, false) INTO v_unrestricted
      FROM public.wheel_bonus_awards a
      JOIN public.wheel_spins s ON s.id = a.spin_id
     WHERE a.id = split_part(p_key, ':', 2)::uuid;
  END IF;
  v_unrestricted := COALESCE(v_unrestricted, false);

  SELECT c.o_promo, c.o_bank, c.o_cover INTO v_lock FROM public.fn_diamond_game_cover_lock(p_host, p_kind) c;
  IF midway THEN
    IF nullif(btrim(p_key),'') IS NULL THEN RAISE EXCEPTION 'Midway prize requires a settlement key'; END IF;
    SELECT * INTO prior FROM public.wheel_midway_chip_funding WHERE prize_key=p_key;
    IF FOUND THEN
      IF (prior.club_id,prior.player_id,prior.amount,prior.category) IS DISTINCT FROM (p_club,p_user,p_amount,p_category) THEN
        RAISE EXCEPTION 'Midway prize key already identifies a different settlement';
      END IF;
      promo_after:=prior.promo_after; bank_after:=prior.bank_after; cover_after:=prior.cover_after;
      member_after:=prior.member_after; from_promo:=prior.promo; from_bank:=prior.amount-prior.promo;
      RETURN;
    END IF;
  END IF;
  union_available:=v_lock.o_bank;
  IF p_kind = 'union' THEN
    SELECT COALESCE(chip_treasury, 0) INTO STRICT v_lock.o_bank
      FROM public.clubs WHERE id = p_club FOR NO KEY UPDATE;
    v_lock.o_cover := v_lock.o_promo + v_lock.o_bank;
  END IF;
  from_promo := LEAST(p_amount, v_lock.o_promo);
  from_bank  := p_amount - from_promo;
  IF midway AND from_bank>greatest(v_lock.o_bank,0) THEN
    club_part:=greatest(v_lock.o_bank,0);
    union_part:=least(union_available,from_bank-club_part);
    platform_part:=from_bank-club_part-union_part;
    IF platform_part>0 THEN
      PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:chips'));
      SELECT * INTO STRICT policy FROM public.ca_mint_policy WHERE id=1 FOR SHARE;
      issuer_room:=greatest(0,least(policy.per_operation_cap_chips,
        policy.rolling_24h_cap_chips-public.fn_ca_mint_issued_24h('chips')));
      IF platform_part>issuer_room THEN
        RAISE LOG 'MIDWAY_WHEEL_UNFUNDED prize_key=% category=% club=% amount=% platform_required=% available=% uncovered=%',
          p_key,p_category,p_club,p_amount,platform_part,issuer_room,platform_part-issuer_room;
        RAISE EXCEPTION 'Midway Prize Funding Unavailable' USING ERRCODE='PMW01',
          DETAIL=jsonb_build_object('source','midway_wheel','category',p_category,'club_id',p_club,'player_id',p_user,
            'paid',false,'prize_key',p_key,'prize_chips',p_amount,
            'platform_required',platform_part,'platform_available',issuer_room,
            'uncovered_chips',platform_part-issuer_room)::text;
      END IF;
    END IF;
    from_bank:=club_part;
  ELSIF from_bank > v_lock.o_bank THEN
    RAISE EXCEPTION 'diamond games: cover % is below the % payout of % after the gate passed',
      v_lock.o_cover, p_category, p_amount;
  END IF;

  promo_after := v_lock.o_promo;
  bank_after  := v_lock.o_bank;

  PERFORM set_config('app.ledger_autoledger_club_id', COALESCE(p_club::text, ''), true);
  PERFORM set_config('app.diamond_prize_unrestricted', CASE WHEN v_unrestricted THEN 'true' ELSE 'false' END, true);

  IF from_promo > 0 THEN
    PERFORM public.fn_ca_declare_ledger(p_category, 'player_wallet', p_user, NULL, p_key, ARRAY['club_members']);
    IF p_kind = 'union' THEN
      UPDATE public.union_wallets SET promo_wallet = COALESCE(promo_wallet, 0) - from_promo, updated_at = now()
       WHERE union_id = p_host AND COALESCE(promo_wallet, 0) >= from_promo
       RETURNING promo_wallet INTO promo_after;
    ELSE
      UPDATE public.clubs SET promo_balance = COALESCE(promo_balance, 0) - from_promo, updated_at = now()
       WHERE id = p_host AND COALESCE(promo_balance, 0) >= from_promo
       RETURNING promo_balance INTO promo_after;
    END IF;
    IF promo_after IS NULL THEN
      RAISE EXCEPTION 'diamond games: the promo wallet refused the % payout of %', p_category, from_promo;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = p_key) THEN
      RAISE EXCEPTION 'diamond games: the promo wallet moved but no leg was journaled for %', p_key;
    END IF;
    UPDATE public.club_members SET chip_balance = COALESCE(chip_balance, 0) + from_promo, updated_at = now()
     WHERE club_id = p_club AND user_id = p_user
       AND COALESCE(status, 'active') IN ('active', 'approved')
     RETURNING chip_balance INTO member_after;
    IF member_after IS NULL THEN
      RAISE EXCEPTION 'diamond games: the % payout landed nowhere for % in club %', p_category, p_user, p_club;
    END IF;
  END IF;

  IF from_bank > 0 THEN
    PERFORM public.fn_ca_declare_ledger(p_category, 'player_wallet', p_user, NULL, p_key || ':bank', ARRAY['club_members']);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - from_bank, updated_at = now()
     WHERE id = p_club AND COALESCE(chip_treasury, 0) >= from_bank
     RETURNING chip_treasury INTO bank_after;
    IF bank_after IS NULL THEN
      RAISE EXCEPTION 'diamond games: the host bank refused the % payout of %', p_category, from_bank;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = p_key || ':bank') THEN
      RAISE EXCEPTION 'diamond games: the host bank moved but no leg was journaled for %', p_key || ':bank';
    END IF;
    UPDATE public.club_members SET chip_balance = COALESCE(chip_balance, 0) + from_bank, updated_at = now()
     WHERE club_id = p_club AND user_id = p_user
       AND COALESCE(status, 'active') IN ('active', 'approved')
     RETURNING chip_balance INTO member_after;
    IF member_after IS NULL THEN
      RAISE EXCEPTION 'diamond games: the % payout landed nowhere for % in club %', p_category, p_user, p_club;
    END IF;
  END IF;

  IF union_part+platform_part>0 THEN
    FOR leg IN SELECT * FROM (VALUES (':union',union_part),(':platform',platform_part)) AS legs(suffix,amount)
      WHERE amount>0 ORDER BY CASE suffix WHEN ':union' THEN 1 ELSE 2 END
    LOOP
      IF leg.suffix=':platform' THEN
        funded:=public.fn_ca_fund_club(p_club,leg.amount,'Midway Diamond Spins prize '||p_key,p_key||':platform-issue');
        IF (funded->>'ok')::boolean IS DISTINCT FROM true OR coalesce((funded->>'replayed')::boolean,false) THEN
          RAISE EXCEPTION 'Midway platform funding did not produce a new registered issuance';
        END IF;
      END IF;
      PERFORM public.fn_ca_declare_ledger(p_category,'player_wallet',p_user,NULL,p_key||leg.suffix,ARRAY['club_members']);
      IF leg.suffix=':union' THEN
        UPDATE public.union_wallets SET chip_balance=chip_balance-leg.amount,updated_at=now()
          WHERE union_id=p_host AND chip_balance>=leg.amount RETURNING chip_balance INTO union_after;
        IF NOT FOUND THEN RAISE EXCEPTION 'Midway union bank did not fund its locked share'; END IF;
        INSERT INTO public.union_wallet_transactions(union_id,club_id,wallet,direction,amount,balance_after,tx_type,notes,created_by)
          VALUES(p_host,p_club,'chip_balance','debit',leg.amount,union_after,p_category,p_note,p_user);
      ELSE
        UPDATE public.clubs SET chip_treasury=chip_treasury-leg.amount,updated_at=now()
          WHERE id=p_club AND chip_treasury>=leg.amount RETURNING chip_treasury INTO bank_after;
        IF NOT FOUND THEN RAISE EXCEPTION 'Midway platform-funded prize did not leave the playing club'; END IF;
      END IF;
      SELECT amount INTO STRICT copied FROM public.chip_ledger WHERE idempotency_key=p_key||leg.suffix
        AND to_entity_id=p_user AND to_type='player_wallet' AND category=p_category AND status='posted';
      IF copied<>leg.amount THEN RAISE EXCEPTION 'Midway funding leg amount differs from prize'; END IF;
      UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)+leg.amount,updated_at=now()
        WHERE club_id=p_club AND user_id=p_user AND coalesce(status,'active') IN ('active','approved')
        RETURNING chip_balance INTO STRICT member_after;
    END LOOP;
  END IF;

  PERFORM set_config('app.diamond_prize_unrestricted', '', true);
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);
  PERFORM set_config('app.ledger_autoledger_club_id', '', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);

  cover_after := GREATEST(promo_after, 0) + GREATEST(bank_after, 0);

  IF p_kind = 'union' THEN
    IF from_promo > 0 THEN
      INSERT INTO public.union_wallet_transactions
        (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by)
      VALUES (p_host, p_club, 'promo_wallet', 'debit', from_promo, promo_after, p_category, p_note, p_user);
    END IF;
  END IF;

  IF midway THEN
    IF EXISTS(SELECT 1 FROM public.wheel_midway_prize_claims WHERE prize_key=p_key AND
      (amount,club_id,player_id,category) IS DISTINCT FROM (p_amount,p_club,p_user,p_category)) THEN
      RAISE EXCEPTION 'Midway prize does not match its reserved obligation';
    END IF;
    UPDATE public.wheel_midway_prize_claims SET paid_at=now() WHERE prize_key=p_key AND paid_at IS NULL;
    p_meta:=coalesce(p_meta,'{}'::jsonb)||jsonb_build_object('funding_version',2,'from_club_treasury',from_bank,
      'from_union_bank',union_part,'from_platform',platform_part,'funding_key',p_key);
    INSERT INTO public.wheel_midway_chip_funding(prize_key,category,club_id,player_id,amount,promo,club_cash,
      union_cash,platform_cash,member_after,promo_after,bank_after,cover_after)
    VALUES(p_key,p_category,p_club,p_user,p_amount,from_promo,from_bank,union_part,platform_part,
      member_after,promo_after,bank_after,cover_after);
    from_bank:=from_bank+union_part+platform_part;
  END IF;
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES (p_club, NULL, p_user, p_amount, p_category, p_note,
          COALESCE(p_meta, '{}'::jsonb) || jsonb_build_object(
            'from_promo', from_promo,
            'from_bank', from_bank,
            'payout_unrestricted', v_unrestricted
          ),
          member_after);
END $function$;
