-- @live-proof: SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'wheel_spins' AND column_name IN ('purchased_diamonds_used', 'free_diamonds_used', 'payout_unrestricted')
-- ============================================================================
-- Purchased vs Free Diamond Spin Payout Differentiation (owner, 2026-12-30):
--   - Purchased diamonds (bought from the Diamond Store, tracked in
--     `diamond_purchase_lots`) pay out in REGULAR UNRESTRICTED CHIPS.
--   - Free / earned / bonus diamonds pay out in PROMO CHIPS (4x play-through).
--   - Combined spin (both purchased and free diamonds): whichever has MORE
--     determines the payout type:
--       * purchased_diamonds_used > free_diamonds_used  => UNRESTRICTED CHIPS
--       * free_diamonds_used >= purchased_diamonds_used => PROMO CHIPS
--   - Welcome spins & daily bonus free spins ALWAYS pay Promo Chips.
--   - Bonus games (`crash`, `crossing`, `mines`, `plinko`) inherit the exact
--     `payout_unrestricted` flag of their originating `wheel_spins` row.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Record exact purchased vs free diamond funding and payout type on wheel_spins
ALTER TABLE public.wheel_spins
  ADD COLUMN IF NOT EXISTS purchased_diamonds_used bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_diamonds_used bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payout_unrestricted boolean NOT NULL DEFAULT false;

-- 2. Return exact `purchased_consumed` and `free_consumed` from deduct_diamonds
CREATE OR REPLACE FUNCTION public.deduct_diamonds(
  p_user_id uuid,
  p_wide_amount bigint,
  p_description text DEFAULT ''::text,
  p_transaction_type text DEFAULT 'game_cost'::text,
  p_source text DEFAULT NULL::text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_reference_id text DEFAULT NULL::text,
  p_cooldown_seconds integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_current bigint;
    v_new_balance bigint;
    v_effective_type text;
    v_issuance_class text;
    v_counterparty text;
    v_existing_amount numeric;
    v_existing_type text;
    v_existing_counterparty text;
    v_existing_issuance_class text;
    v_existing_meta jsonb;
    v_purchased_consumed bigint := 0;
    v_free_consumed bigint := 0;
    v_meta_out jsonb;
BEGIN
    IF p_wide_amount IS NULL OR p_wide_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Amount must be a positive integer');
    END IF;
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND (auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Cannot deduct diamonds for another user');
    END IF;

    v_effective_type := COALESCE(p_source, p_transaction_type);

    IF COALESCE(p_metadata->>'recipient_id', '') <> ''
       OR COALESCE(p_source, '') IN ('wallet_transfer', 'wallet_diamond_transfer', 'stream_gift')
       OR COALESCE(p_transaction_type, '') IN ('diamond_gift_sent', 'live_gift_sent') THEN
        v_issuance_class := 'transferred';
        v_counterparty := 'player:' || COALESCE(p_metadata->>'recipient_id', 'unknown');
    ELSE
        v_issuance_class := 'spend';
        v_counterparty := 'revenue:' || COALESCE(p_source, p_transaction_type, 'unknown');
    END IF;

    SELECT COALESCE(diamonds, 0)
      INTO v_current
      FROM public.profiles
     WHERE id = p_user_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'User not found');
    END IF;

    IF p_reference_id IS NOT NULL THEN
        SELECT dt.amount,
               COALESCE(dt.transaction_type, dt.type),
               dt.counterparty,
               dt.issuance_class,
               dt.metadata
          INTO v_existing_amount,
               v_existing_type,
               v_existing_counterparty,
               v_existing_issuance_class,
               v_existing_meta
          FROM public.diamond_transactions AS dt
         WHERE dt.reference_id = p_reference_id
           AND dt.user_id = p_user_id
         LIMIT 1;

        IF FOUND THEN
            IF v_existing_amount IS DISTINCT FROM -p_wide_amount
               OR v_existing_type IS DISTINCT FROM v_effective_type
               OR v_existing_counterparty IS DISTINCT FROM v_counterparty
               OR v_existing_issuance_class IS DISTINCT FROM v_issuance_class THEN
                RETURN jsonb_build_object(
                    'success', false,
                    'error', 'idempotency_conflict',
                    'balance', v_current,
                    'reference_id', p_reference_id
                );
            END IF;

            RETURN jsonb_build_object(
                'success', true,
                'balance', v_current,
                'charged', (-v_existing_amount)::bigint,
                'purchased_consumed', COALESCE((v_existing_meta->>'purchased_consumed')::bigint, 0),
                'free_consumed', COALESCE((v_existing_meta->>'free_consumed')::bigint, (-v_existing_amount)::bigint),
                'transaction_type', v_existing_type,
                'reference_id', p_reference_id,
                'counterparty', v_existing_counterparty,
                'issuance_class', v_existing_issuance_class,
                'idempotent', true
            );
        END IF;
    END IF;

    IF v_current < p_wide_amount THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Insufficient diamonds',
            'balance', v_current
        );
    END IF;

    IF p_cooldown_seconds > 0 THEN
        IF EXISTS (
            SELECT 1
              FROM public.diamond_transactions
             WHERE user_id = p_user_id
               AND transaction_type = v_effective_type
               AND created_at >= now() - make_interval(secs => p_cooldown_seconds)
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Please wait before sending again',
                'cooldown_active', true
            );
        END IF;
    END IF;

    UPDATE public.profiles
       SET diamonds = diamonds - p_wide_amount,
           diamond_balance = diamonds - p_wide_amount,
           updated_at = now()
     WHERE id = p_user_id
     RETURNING diamonds INTO v_new_balance;

    IF NOT COALESCE((pg_trigger_depth()>0 AND p_wide_amount=100 AND p_source='diamond_game'
      AND p_transaction_type='daily_bonus_spin'
      AND p_reference_id='daily-bonus-spin:'||(p_metadata->>'ticket_id')||':custody'
      AND EXISTS(SELECT 1 FROM public.diamond_bonus_spin_tickets t JOIN public.ca_mint_ledger m
        ON m.op_id='daily-bonus-spin:'||t.id
        WHERE t.id::text=p_metadata->>'ticket_id' AND t.user_id=p_user_id AND t.funded_at IS NULL
          AND m.action='mint' AND m.asset='diamonds' AND m.holder_type='player'
          AND m.holder_id=p_user_id AND m.amount=100)),false) THEN
      v_purchased_consumed := COALESCE(public.fn_ca_consume_purchase_lots(p_user_id, p_wide_amount), 0);
    END IF;

    v_free_consumed := GREATEST(p_wide_amount - v_purchased_consumed, 0);
    v_meta_out := COALESCE(p_metadata, '{}'::jsonb)
      || jsonb_build_object(
           'purchased_consumed', v_purchased_consumed,
           'free_consumed', v_free_consumed
         );

    INSERT INTO public.diamond_transactions
        (user_id, amount, transaction_type, type, description, balance_after, metadata,
         reference_id, created_at, counterparty, issuance_class)
    VALUES
        (p_user_id, -p_wide_amount, v_effective_type, v_effective_type, p_description,
         v_new_balance, v_meta_out, p_reference_id, now(), v_counterparty, v_issuance_class);

    RETURN jsonb_build_object(
        'success', true,
        'balance', v_new_balance,
        'charged', p_wide_amount,
        'purchased_consumed', v_purchased_consumed,
        'free_consumed', v_free_consumed,
        'transaction_type', v_effective_type,
        'reference_id', p_reference_id,
        'counterparty', v_counterparty,
        'issuance_class', v_issuance_class,
        'idempotent', false
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.deduct_diamonds(uuid, bigint, text, text, text, jsonb, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_diamonds(uuid, bigint, text, text, text, jsonb, text, integer) TO service_role;

-- 3. Authoritatively resolve `payout_unrestricted` in fn_diamond_game_pay_chips
CREATE OR REPLACE FUNCTION public.fn_diamond_game_pay_chips(
  p_category text,
  p_host uuid,
  p_kind text,
  p_club uuid,
  p_user uuid,
  p_amount numeric,
  p_key text,
  p_note text,
  p_meta jsonb,
  OUT promo_after numeric,
  OUT bank_after numeric,
  OUT cover_after numeric,
  OUT member_after numeric,
  OUT from_promo numeric,
  OUT from_bank numeric
)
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

REVOKE ALL ON FUNCTION public.fn_diamond_game_pay_chips(text, uuid, text, uuid, uuid, numeric, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_game_pay_chips(text, uuid, text, uuid, uuid, numeric, text, text, jsonb) TO service_role;

-- 4. Skip promo grant creation on chip_ledger when Diamond Spin prize is unrestricted
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF NEW.club_id <> 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  -- Purchased-majority Diamond Spin & bonus-game payouts are regular unrestricted chips.
  IF NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize')
     AND current_setting('app.diamond_prize_unrestricted', true) = 'true' THEN
    RETURN NULL;
  END IF;
  IF NEW.amount < 1 AND NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize') THEN
    PERFORM public.fn_ca_promo_add_daily_prize(NEW.id);
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_ledger() TO service_role;

-- 5. Compute & persist purchased_diamonds_used, free_diamonds_used, payout_unrestricted in fn_wheel_spin_v7_core
CREATE OR REPLACE FUNCTION public.fn_wheel_spin_v7_core(
  p_club_id uuid,
  p_commit_id uuid,
  p_client_seed text,
  p_entry_diamonds bigint,
  p_mode text DEFAULT 'paid'::text,
  p_bonus_ticket_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  c_two48 constant numeric := 281474976710656;
  p_welcome boolean:=p_mode='welcome';
  v_contract integer:=7;
  v_domain text:='wheel-v7';
  v_book text; v_available numeric; v_extra bigint:=0; v_level integer:=0; v_stake bigint; v_proof jsonb; v_check record;
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  cfg public.wheel_configs%ROWTYPE;
  pool public.wheel_pools%ROWTYPE;
  cm public.wheel_seed_commits%ROWTYPE;
  prior public.wheel_spins%ROWTYPE;
  a record;
  v_rate integer := public.fn_ca_bridge_rate();
  v_price bigint; v_mult integer; v_intake numeric;
  v_dia_now numeric; v_intake_chips numeric;
  v_owner uuid; v_owner_dia numeric;
  v_bank numeric; v_bank_after numeric;
  v_promo numeric; v_bank_only numeric; v_pay record;
  v_client text := left(btrim(COALESCE(p_client_seed, '')), 64);
  v_nonce bigint; v_hmac bytea; v_roll numeric; v_point numeric;
  v_total integer := 0; v_acc integer := 0;
  v_eligible smallint[] := '{}'; v_locked jsonb := '[]'::jsonb;
  seg record; v_pick record; v_found boolean := false;
  v_value_chips numeric := 0; v_prize_chips numeric := 0; v_prize_dia integer := 0;
  v_today integer; v_last timestamptz;
  v_spendable bigint; v_diamonds numeric; v_purchased bigint;
  v_purchased_used bigint := 0;
  v_free_used bigint := 0;
  v_payout_unrestricted boolean := false;
  v_lot record; v_remaining bigint; v_take integer;
  v_deduct jsonb; v_credit jsonb;
  held jsonb; reason text;
  v_member_after numeric; v_dia_after numeric;
  v_spin_id uuid := gen_random_uuid();
  v_is_fixture boolean := false;
  v_result jsonb;
  v_ticket public.diamond_bonus_spin_tickets;
  v_welcome_spent numeric := 0; v_welcome_top numeric := 0;
  v_gcfg public.diamond_game_configs; v_gpool public.diamond_game_pools; v_caps jsonb:='{}';
  v_boost integer; v_budget bigint; v_cap integer; v_hold numeric; v_reserved numeric;
  v_game text; v_award public.wheel_bonus_awards; v_secondary jsonb; v_secondary_segments jsonb; v_segments jsonb;
  v_second_hmac bytea; v_second_roll numeric; v_second_ord integer; v_outcome jsonb;
  v_second_point numeric; v_second_acc integer:=0; v_second_outcome jsonb;
  v_prize_multiplier numeric; v_prize_label text;
  v_feature text; v_cost integer:=0; v_unit integer; v_uses integer; v_remainder integer; v_grants jsonb:='[]';
  v_vip boolean := false;
  v_prev_spin uuid; v_prev_ord smallint; v_prev_super_game text; v_prev_game text; v_previous jsonb;
  v_weights integer[]; v_up_weights integer[]; v_second_total integer:=0; v_second_eligible jsonb:='[]';
  v_run public.wheel_runs; v_run_holds boolean:=false; v_cover_refusal text;
  v_card public.wheel_card_awards; v_card_hold numeric:=0; v_card_hold_float numeric:=0;
  v_card_hmac bytea; v_card_roll numeric; v_perm smallint; v_half bigint;

BEGIN
  IF p_mode IS NULL OR p_mode NOT IN('paid','welcome','daily') OR p_entry_diamonds IS NULL OR p_entry_diamonds < 1
   OR (p_mode<>'paid' AND p_entry_diamonds<>100) OR (p_mode='daily')<>(p_bonus_ticket_id IS NOT NULL)
   OR p_commit_id IS NULL OR p_client_seed IS NULL OR length(p_client_seed) NOT BETWEEN 1 AND 64 OR p_client_seed<>btrim(p_client_seed) THEN
   RETURN jsonb_build_object('ok',false,'error','Choose A Valid Diamond Spins Entry'); END IF;
  IF p_entry_diamonds%2<>0 THEN RETURN jsonb_build_object('ok',false,'error','Choose An Even Number Of Diamonds'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_commit_id::text,94613));
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Spin');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;
  IF v_rate IS NULL OR v_rate <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Bridge Rate Is Not Set');
  END IF;
  IF length(v_client) < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'A Client Seed Is Required');
  END IF;

  SELECT * INTO prior FROM public.wheel_spins WHERE commit_id = p_commit_id;
  IF prior.id IS NOT NULL THEN
    IF prior.user_id IS DISTINCT FROM v_user THEN
      RETURN jsonb_build_object('ok', false, 'error', 'That Spin Belongs To Another Player');
    END IF;
    IF prior.receipt_v2 IS NULL OR (prior.receipt_v2->>'entry_value_diamonds')::bigint IS DISTINCT FROM p_entry_diamonds OR prior.club_id IS DISTINCT FROM p_club_id OR prior.client_seed IS DISTINCT FROM v_client
       OR prior.is_welcome IS DISTINCT FROM p_welcome OR prior.bonus_ticket_id IS DISTINCT FROM p_bonus_ticket_id THEN
      RETURN jsonb_build_object('ok',false,'error','That Spin Request Does Not Match Its Receipt');
    END IF;
    RETURN public.fn_wheel_spin_result(prior) || jsonb_build_object('replayed', true);
  END IF;

  IF NOT public.fn_diamond_sealed_live() THEN RETURN jsonb_build_object('ok',false,'error','Refresh Diamond Spins To Load The Current Wheel. No Diamonds Were Spent'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text||':'||p_club_id::text,94614));
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text,94615));
  UPDATE public.wheel_runs SET status='closed',closed_at=transaction_timestamp()
   WHERE user_id=v_user AND club_id=p_club_id AND status='open';
  IF EXISTS(SELECT 1 FROM public.wheel_bonus_awards unfinished_award WHERE unfinished_award.user_id=v_user AND unfinished_award.club_id=p_club_id AND public.fn_wheel_bonus_unfinished(unfinished_award)
            AND (v_run.id IS NULL OR unfinished_award.run_id IS DISTINCT FROM v_run.id)) THEN
    RETURN jsonb_build_object('ok',false,'error','Finish Your Bonus Game Before Another Spin');
  END IF;
  IF EXISTS(SELECT 1 FROM public.wheel_card_awards open_card WHERE open_card.user_id=v_user AND open_card.club_id=p_club_id AND open_card.status='pending'
            AND (v_run.id IS NULL OR open_card.run_id IS DISTINCT FROM v_run.id)) THEN
    RETURN jsonb_build_object('ok',false,'error','Pick Your Diamond Card Before Another Spin');
  END IF;
  IF v_run.id IS NOT NULL THEN
    IF v_run.spins_done>=v_run.spins THEN
      RETURN jsonb_build_object('ok',false,'error','This Run Is Finished. Play The Prizes You Won');
    END IF;
    SELECT EXISTS(SELECT 1 FROM public.wheel_bonus_awards ra WHERE ra.run_id=v_run.id AND public.fn_wheel_bonus_unfinished(ra))
        OR EXISTS(SELECT 1 FROM public.wheel_card_awards rc WHERE rc.run_id=v_run.id AND rc.status='pending') INTO v_run_holds;
  END IF;
  v_cover_refusal:=CASE WHEN v_run_holds THEN 'Play Your Bonus Games To Free The Club''s Prize Cover'
                        ELSE 'The Host Must Fund Every Prize Before A Spin' END;

  IF p_bonus_ticket_id IS NOT NULL THEN
    IF p_welcome THEN RETURN jsonb_build_object('ok',false,'error','Choose One Free Spin Reward'); END IF;
    SELECT * INTO v_ticket FROM public.diamond_bonus_spin_tickets WHERE id=p_bonus_ticket_id FOR UPDATE;
    IF v_ticket.id IS NULL OR v_ticket.user_id IS DISTINCT FROM v_user THEN
      RETURN jsonb_build_object('ok',false,'error','Claim This Bonus Spin In Daily Bonus First');
    END IF;
    IF v_ticket.redeemed_spin_id IS NOT NULL THEN
      SELECT * INTO prior FROM public.wheel_spins WHERE id=v_ticket.redeemed_spin_id;
      IF prior.user_id=v_user AND prior.club_id=p_club_id AND prior.commit_id=p_commit_id
         AND prior.client_seed=v_client AND prior.bonus_ticket_id=p_bonus_ticket_id AND NOT prior.is_welcome THEN
        RETURN public.fn_wheel_spin_result(prior)||jsonb_build_object('replayed',true);
      END IF;
      RETURN jsonb_build_object('ok',false,'error','That Bonus Spin Was Already Used');
    END IF;
    IF v_ticket.funded_at IS NOT NULL THEN
      RETURN jsonb_build_object('ok',false,'error','That Bonus Spin Was Already Used');
    END IF;
  END IF;

  IF p_bonus_ticket_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:diamonds'));
  END IF;

  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Platform Is In Its Maintenance Break. Spin Again In A Few Minutes');
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'wheel' AND f.cleared_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Diamond Wheel Is Paused');
  END IF;

  SELECT * INTO cfg FROM public.wheel_configs WHERE host_id = v_host FOR UPDATE;
  SELECT * INTO prior FROM public.wheel_spins WHERE commit_id=p_commit_id;
  IF prior.id IS NOT NULL THEN
    IF prior.receipt_v2 IS NULL OR (prior.receipt_v2->>'entry_value_diamonds')::bigint IS DISTINCT FROM p_entry_diamonds OR prior.user_id IS DISTINCT FROM v_user OR prior.club_id IS DISTINCT FROM p_club_id
       OR prior.client_seed IS DISTINCT FROM v_client OR prior.is_welcome IS DISTINCT FROM p_welcome
       OR prior.bonus_ticket_id IS DISTINCT FROM p_bonus_ticket_id THEN
      RETURN jsonb_build_object('ok',false,'error','That Spin Request Does Not Match Its Receipt');
    END IF;
    RETURN public.fn_wheel_spin_result(prior)||jsonb_build_object('replayed',true);
  END IF;
  IF cfg.host_id IS NULL OR NOT cfg.enabled THEN
    RETURN jsonb_build_object('ok', false, 'error', 'The Diamond Wheel Is Not Open Here');
  END IF;
  INSERT INTO public.wheel_pools (host_id) VALUES (v_host) ON CONFLICT (host_id) DO NOTHING;
  SELECT * INTO pool FROM public.wheel_pools WHERE host_id = v_host FOR UPDATE;

  v_vip:=true;
  IF (SELECT sum(weight) FROM public.fn_wheel_v4_model(v_vip))<>100000 OR (SELECT count(*) FROM public.fn_wheel_v4_model(v_vip))<>12
   OR (SELECT sum(weight*value_sixths) FROM public.fn_wheel_v4_model(v_vip))<>510000
   OR EXISTS(SELECT 1 FROM public.fn_wheel_v4_model(v_vip) WHERE kind IN('throwables','time_bank','rabbit_hunt')) THEN
   RAISE EXCEPTION 'The Wheel Model Is Invalid'; END IF;
  v_mult:=1; v_price:=p_entry_diamonds;
  v_segments:=public.fn_wheel_v6_segments(v_price,v_rate,false,v_vip);
  v_intake := v_price::numeric / v_rate;
  v_dia_now      := CASE WHEN p_welcome THEN 0 ELSE v_price END;
  v_intake_chips := round((pool.intake_diamonds + v_dia_now)::numeric / v_rate, 2);
  v_owner := public.fn_diamond_game_owner(v_host, v_kind);
  IF v_owner IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'This Host Has No Owner Wallet To Pay');
  END IF;

  IF NOT public.fn_diamond_spins_owner_agreed(v_host,v_kind) THEN
   RETURN jsonb_build_object('ok',false,'error','The Host Wallet Owner Must Accept Diamond Spins Before Play Opens'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = p_club_id AND m.user_id = v_user
                    AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Join The Club Before You Spin');
  END IF;
  v_is_fixture := public.fn_ca_is_fixture_account(v_user) OR public.fn_ca_is_cert_account(v_user);
  v_book:=COALESCE(public.fn_diamond_spin_book_of(v_user,p_welcome,p_bonus_ticket_id,v_is_fixture),'test');
  IF v_book='horse' AND COALESCE((SELECT sum(d.paid) FROM public.diamond_spin_returns_daily d WHERE d.host_id=v_host AND d.day=(now() AT TIME ZONE 'America/Chicago')::date AND d.book='horse'),0)>=cfg.horse_daily_chip_cap*100 THEN
    RETURN jsonb_build_object('ok',false,'error','The Horses Here Have Won Their Chips For Today');
  END IF;
  IF v_is_fixture AND NOT cfg.allow_fixture_accounts THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Certification Accounts Do Not Spin This Wheel');
  END IF;

  IF p_welcome THEN
    IF NOT cfg.welcome_spin_enabled THEN
      RETURN jsonb_build_object('ok', false, 'error', 'There Is No Welcome Spin Here');
    END IF;
    IF COALESCE(cfg.welcome_budget_chips, 0) <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'The Welcome Spin Is Not Funded Here Yet');
    END IF;
    IF v_user = v_owner THEN
      RETURN jsonb_build_object('ok', false, 'error', 'The Host Does Not Take Its Own Welcome Spin');
    END IF;
    IF EXISTS (SELECT 1 FROM public.wheel_spins s
                WHERE s.host_id = v_host AND s.user_id = v_user AND s.is_welcome) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You Have Already Taken Your Welcome Spin Here');
    END IF;
    v_welcome_spent:=public.fn_wheel_v2_welcome_spent(v_host);
  END IF;
  SELECT * INTO cm FROM public.wheel_seed_commits
   WHERE id = p_commit_id AND user_id = v_user AND consumed_by IS NULL FOR UPDATE;
  IF cm.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Spin Ticket Is Not Yours Or Was Already Used. Open The Wheel Again');
  END IF;
  IF cm.expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Spin Ticket Expired. Open The Wheel Again');
  END IF;
  SELECT count(*)::integer, max(s.created_at) INTO v_today, v_last
    FROM public.wheel_spins s
   WHERE s.user_id = v_user AND s.host_id = v_host
     AND (s.created_at AT TIME ZONE 'America/Chicago')::date = (now() AT TIME ZONE 'America/Chicago')::date;

  IF v_last IS NOT NULL AND now() - v_last < make_interval(secs => cfg.min_seconds_between_spins) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'One Moment Between Spins');
  END IF;
  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  v_purchased := public.fn_wheel_purchased_balance(v_user);
  v_spendable := public.fn_wheel_spendable(v_user,v_diamonds);
  IF NOT p_welcome AND p_bonus_ticket_id IS NULL AND v_spendable < v_price THEN
    RETURN jsonb_build_object('ok', false,
      'error', CASE WHEN cfg.purchased_only AND v_diamonds >= v_price
                    THEN 'This Wheel Spins Purchased Diamonds Only'
                    ELSE 'Not Enough Diamonds For A Spin' END,
      'diamonds', v_diamonds, 'spendable', v_spendable, 'spin_price_diamonds', v_price);
  END IF;

  PERFORM 1 FROM public.diamond_game_configs WHERE host_id=v_host ORDER BY game FOR UPDATE;
  PERFORM 1 FROM public.diamond_game_pools WHERE host_id=v_host ORDER BY game FOR UPDATE;
  SELECT c.o_promo, c.o_bank, c.o_cover INTO v_promo, v_bank_only, v_bank
    FROM public.fn_diamond_game_cover_lock(v_host, v_kind) c;
  PERFORM 1 FROM public.profiles WHERE id IN(v_owner,v_user) ORDER BY id FOR NO KEY UPDATE;
  SELECT public.fn_diamond_spin_available(v_owner) INTO v_owner_dia;

  SELECT COALESCE(sum(reserved_chips),0) INTO v_reserved FROM public.diamond_game_pools WHERE host_id=v_host;
  SELECT COALESCE(sum(3::bigint*c.risk_diamonds),0),
         COALESCE(sum(CASE WHEN c.is_welcome THEN 0 ELSE 3::bigint*c.risk_diamonds END),0)
    INTO v_card_hold,v_card_hold_float
    FROM public.wheel_card_awards c WHERE c.host_id=v_host AND c.status='pending';
  IF p_welcome AND cfg.welcome_budget_chips-v_welcome_spent<100*v_price::numeric/v_rate THEN
   RETURN jsonb_build_object('ok',false,'error','The Welcome Spins Here Are Gone For Now'); END IF;
  IF (SELECT count(*) FROM public.fn_wheel_v3_upgrade_model())<>8 OR (SELECT sum(weight) FROM public.fn_wheel_v3_upgrade_model())<>100000 THEN
   RAISE EXCEPTION 'The Upgrade Model Is Invalid'; END IF;
  FOR v_game IN SELECT unnest(ARRAY['crash','crossing','mines','plinko']) LOOP
   SELECT * INTO v_gcfg FROM public.diamond_game_configs WHERE host_id=v_host AND game=v_game FOR UPDATE;
   IF NOT FOUND OR NOT v_gcfg.enabled OR (v_is_fixture AND NOT v_gcfg.allow_fixture_accounts) OR EXISTS(SELECT 1 FROM public.ca_payout_freeze WHERE scope=v_game AND cleared_at IS NULL) THEN
    RETURN jsonb_build_object('ok',false,'error','Every Bonus Game Must Be Open Before A Spin'); END IF;
   INSERT INTO public.diamond_game_pools(host_id,game) VALUES(v_host,v_game) ON CONFLICT DO NOTHING;
   SELECT * INTO v_gpool FROM public.diamond_game_pools WHERE host_id=v_host AND game=v_game FOR UPDATE;
   FOR v_boost IN 1..2 LOOP
    v_budget:=v_price::bigint*v_boost;
    v_cap:=2000;
    IF p_welcome THEN v_cap:=LEAST(v_cap,floor((cfg.welcome_budget_chips-v_welcome_spent)/(v_budget::numeric/v_rate)*100)::integer); END IF;
    IF v_cap<2000 OR v_gcfg.max_multiplier_cents<2000 THEN RETURN jsonb_build_object('ok',false,'error',
      CASE WHEN v_run_holds THEN v_cover_refusal ELSE 'The Host Must Fund Every Bonus Before A Spin' END); END IF;
    v_caps:=jsonb_set(v_caps,ARRAY[v_game||':'||v_boost],to_jsonb(v_cap));
   END LOOP;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM public.plinko_tables WHERE activated_at IS NOT NULL AND max_multiplier_cents<=2000) THEN
   RETURN jsonb_build_object('ok',false,'error','An Approved Plinko Table Must Be Open Before A Spin'); END IF;
  IF v_book NOT IN('free','test') AND v_price>public.fn_diamond_sealed_room(v_host) THEN
   RETURN jsonb_build_object('ok',false,'error',v_cover_refusal); END IF;
  SELECT count(*)+1 INTO v_nonce FROM public.wheel_spins WHERE user_id=v_user;
  SELECT s.id,s.outcome_ord,
         CASE WHEN s.outcome_ord=12 AND s.receipt_v2#>>'{secondary,outcome,kind}'='bonus'
              THEN s.receipt_v2#>>'{secondary,outcome,game}' END
    INTO v_prev_spin,v_prev_ord,v_prev_super_game
    FROM public.wheel_spins s WHERE s.user_id=v_user ORDER BY s.nonce DESC LIMIT 1;
  SELECT COALESCE(v_prev_super_game,m.game) INTO v_prev_game FROM public.fn_wheel_v4_model() m WHERE m.ord=v_prev_ord;
  v_prev_game:=COALESCE(v_prev_game,v_prev_super_game);
  v_weights:=public.fn_wheel_v6_weights(v_prev_ord,v_prev_super_game);
  IF (SELECT sum(w) FROM unnest(v_weights) w)<>100000 THEN
   RAISE EXCEPTION 'The Wheel Follow Law Is Invalid'; END IF;
  SELECT array_agg(i::smallint ORDER BY i) INTO v_eligible FROM generate_series(1,12) i WHERE v_weights[i]>0;
  SELECT sum(w)::integer INTO v_total FROM unnest(v_weights) w;
  v_previous:=CASE WHEN v_prev_ord IS NULL THEN 'null'::jsonb ELSE jsonb_build_object(
   'spin_id',v_prev_spin,'ord',v_prev_ord,'game',v_prev_game,
   'tier',CASE WHEN v_prev_super_game IS NOT NULL THEN 'super' ELSE 'main' END) END;
  v_hmac:=extensions.hmac(convert_to(v_domain||':'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
  v_roll:=(('x'||encode(substring(v_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
  v_point:=floor(v_roll*v_total/c_two48);
  FOR seg IN SELECT * FROM public.fn_wheel_v4_model(v_vip) ORDER BY ord LOOP
   IF v_weights[seg.ord]>0 THEN
    v_acc:=v_acc+v_weights[seg.ord];
    IF v_point<v_acc THEN v_pick:=seg;v_found:=true;EXIT;END IF;
   END IF;
  END LOOP;
  IF NOT v_found THEN RAISE EXCEPTION 'The Wheel Draw Is Invalid'; END IF;
  SELECT value INTO v_outcome FROM jsonb_array_elements(v_segments) WHERE (value->>'ord')::integer=v_pick.ord;
  IF v_pick.kind='upgrade' THEN
   v_secondary_segments:=public.fn_wheel_v4_segments(v_price,v_rate,true);
   v_up_weights:=public.fn_wheel_v4_upgrade_weights(v_prev_game);
   SELECT sum(w)::integer INTO v_second_total FROM unnest(v_up_weights) w;
   IF v_second_total<>100000 THEN RAISE EXCEPTION 'The Upgrade Follow Law Is Invalid'; END IF;
   SELECT COALESCE(jsonb_agg(i ORDER BY i),'[]') INTO v_second_eligible FROM generate_series(1,8) i WHERE v_up_weights[i]>0;
   v_second_hmac:=extensions.hmac(convert_to(v_domain||'-upgrade:'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
   v_second_roll:=(('x'||encode(substring(v_second_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
   v_second_point:=floor(v_second_roll*v_second_total/c_two48);
   FOR seg IN SELECT * FROM public.fn_wheel_v3_upgrade_model() ORDER BY ord LOOP
    IF v_up_weights[seg.ord]>0 THEN
     v_second_acc:=v_second_acc+v_up_weights[seg.ord];
     IF v_second_point<v_second_acc THEN v_second_ord:=seg.ord;EXIT;END IF;
    END IF;
   END LOOP;
   IF v_second_ord IS NULL THEN RAISE EXCEPTION 'The Upgrade Draw Is Invalid'; END IF;
   v_second_outcome:=v_secondary_segments->(v_second_ord-1);
   IF v_second_outcome->>'kind'='bonus' THEN v_game:=v_second_outcome->>'game';
   ELSE v_prize_multiplier:=(v_second_outcome->>'multiplier')::numeric;v_prize_label:=v_second_outcome->>'label'; END IF;
   v_secondary:=jsonb_build_object('segments',v_secondary_segments,'outcome',v_secondary_segments->(v_second_ord-1),
    'fairness',jsonb_build_object('commit_id',p_commit_id,'server_seed_hash',cm.server_seed_hash,'server_seed',cm.server_seed,'client_seed',v_client,'nonce',v_nonce,'roll',v_second_roll,'weight_total',v_second_total,'eligible_ords',v_second_eligible,'locked','[]'::jsonb,'domain',v_domain||'-upgrade','weights',to_jsonb(v_up_weights)));
  ELSIF v_pick.kind='bonus' THEN v_game:=v_pick.game;
  ELSIF v_pick.kind='chips' THEN v_prize_multiplier:=v_pick.multiplier;v_prize_label:=v_pick.label; END IF;

  -- ── 1. Pay for spin and determine Purchased vs Free Diamonds split ────────
  IF p_bonus_ticket_id IS NOT NULL THEN
    v_purchased_used := 0;
    v_free_used := v_price;
    v_payout_unrestricted := false;
    BEGIN
      UPDATE public.diamond_bonus_spin_tickets SET club_id=p_club_id,host_id=v_host,host_kind=v_kind,
        owner_id=v_owner,commit_id=p_commit_id,client_seed=v_client,
        funded_at=transaction_timestamp(),mint_op_id='daily-bonus-spin:'||p_bonus_ticket_id::text
       WHERE id=p_bonus_ticket_id RETURNING * INTO v_ticket;
    EXCEPTION WHEN SQLSTATE 'PDS01' THEN
      RETURN jsonb_build_object('ok',false,'error',SQLERRM);
    END;
  ELSIF p_welcome THEN
    v_purchased_used := 0;
    v_free_used := v_price;
    v_payout_unrestricted := false;
  ELSE
    v_deduct := public.deduct_diamonds(
      v_user, v_price,
      format('Diamond Wheel Spin (%s Diamonds)', v_price),
      'wheel_spin', 'wheel_spin',
      jsonb_build_object('spin_id', v_spin_id, 'club_id', p_club_id, 'host_id', v_host,
                         'commit_id', p_commit_id, 'segment_version', cfg.segment_version,
                         'recipient_id', v_owner),
      'wheel:' || v_spin_id::text, 0);
    IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Not Enough Diamonds For A Spin',
                                'detail', v_deduct->>'error');
    END IF;
    v_purchased_used := COALESCE((v_deduct->>'purchased_consumed')::bigint, 0);
    v_free_used := GREATEST(v_price - v_purchased_used, 0);
    v_payout_unrestricted := (v_purchased_used > v_free_used);

    v_credit := public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,'entry',v_price,
                  'wheel:'||v_spin_id||':intake',format('Diamond Wheel Intake (%s Diamonds)',v_price));
    IF COALESCE((v_credit->>'success')::boolean, false) = false THEN
      RAISE EXCEPTION 'fn_wheel_spin_core: the spin price could not be credited to the host owner: %', v_credit->>'error';
    END IF;
    IF cfg.purchased_only AND v_purchased_used < v_price THEN
      RAISE EXCEPTION 'fn_wheel_spin_core: purchased lots could not cover the spin (% short) after the availability check passed', v_price - v_purchased_used;
    END IF;
  END IF;

  IF v_book='paid' THEN
   PERFORM public.fn_diamond_spin_pool_post(v_host,sl.component,v_price::numeric*sl.ppm/1000000,0,0,0,0,CASE WHEN sl.component='wheel' THEN 1 ELSE 0 END)
    FROM (SELECT * FROM public.fn_diamond_sealed_slices() ORDER BY component) sl;
  END IF;
  IF v_prize_multiplier IS NOT NULL THEN
   v_prize_chips:=public.fn_diamond_round_chip_cents(v_price::numeric*v_prize_multiplier/v_rate,cm.server_seed,'wheel-v4-rounding:'||v_client||':'||v_nonce);
   v_prize_chips:=GREATEST(v_prize_chips,CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100);
   v_value_chips:=v_prize_chips;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,v_prize_chips*100,0,0,0,0); END IF;
   BEGIN
   SELECT * INTO v_pay FROM public.fn_diamond_game_pay_chips('wheel_prize',v_host,v_kind,p_club_id,v_user,v_prize_chips,
    'wheel-prize:'||v_spin_id,'Diamond Spins: '||v_prize_label,jsonb_build_object(
      'spin_id',v_spin_id,'host_id',v_host,'host_kind',v_kind,'welcome',p_welcome,'bonus_ticket_id',p_bonus_ticket_id,
      'contract_version',v_contract,'vip',v_vip,'multiplier',v_prize_multiplier,'secondary_ord',v_second_ord,
      'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted));
   v_member_after:=v_pay.member_after;
   EXCEPTION WHEN SQLSTATE 'PMW01' THEN
     GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
     held:=public.fn_midway_prize_wait(reason,jsonb_build_object('note','Diamond Spins: '||v_prize_label,'meta',
       jsonb_build_object('spin_id',v_spin_id,'host_id',v_host,'host_kind',v_kind,'welcome',p_welcome,'bonus_ticket_id',p_bonus_ticket_id,
         'contract_version',v_contract,'vip',v_vip,'multiplier',v_prize_multiplier,'secondary_ord',v_second_ord,
         'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted)));
   END;
   IF v_pick.kind='chips' THEN v_outcome:=v_outcome||jsonb_build_object('amount',v_prize_chips,'value_chips',v_prize_chips,'payout_unrestricted',v_payout_unrestricted);
   ELSE v_secondary:=jsonb_set(v_secondary,'{outcome}',v_second_outcome||jsonb_build_object('amount',v_prize_chips,'value_chips',v_prize_chips,'payout_unrestricted',v_payout_unrestricted)); END IF;
  ELSIF v_pick.kind='diamonds' THEN
   v_card_hmac:=extensions.hmac(convert_to('wheel-v4-cards:'||v_client||':'||v_nonce,'UTF8'),convert_to(cm.server_seed,'UTF8'),'sha256');
   v_card_roll:=(('x'||encode(substring(v_card_hmac from 1 for 6),'hex'))::bit(48)::bigint)::numeric;
   v_perm:=floor(v_card_roll*6/c_two48)::smallint;
   v_half:=CASE WHEN v_contract>=6 THEN floor(v_price::numeric/2) ELSE ceil(v_price::numeric/2) END::bigint;
   INSERT INTO public.wheel_card_awards(spin_id,run_id,user_id,club_id,host_id,host_kind,owner_id,is_welcome,
     risk_diamonds,half_diamonds,permutation,roll,nonce,server_seed,server_seed_hash,client_seed)
   VALUES(v_spin_id,v_run.id,v_user,p_club_id,v_host,v_kind,v_owner,p_welcome,
     v_price,v_half,v_perm,v_card_roll,v_nonce,cm.server_seed,cm.server_seed_hash,v_client)
   RETURNING * INTO v_card;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,0,3*v_price,0,0,0); END IF;
   v_value_chips:=3*v_price::numeric/v_rate;
   v_outcome:=v_outcome||jsonb_build_object('amount',v_price,'value_chips',v_price::numeric/v_rate,
    'cards',jsonb_build_object('award_id',v_card.id,'risk_diamonds',v_price,'status','pending'));
  ELSIF v_pick.kind IN('throwables','time_bank','rabbit_hunt') THEN
   v_feature:=CASE v_pick.kind WHEN 'throwables' THEN 'throwable' WHEN 'time_bank' THEN 'time_bank_seconds' ELSE 'rabbit_hunt' END;
   v_cost:=(public.fn_diamond_round_chip_cents(v_price*.25/100,cm.server_seed,'wheel-v4-item:'||v_client||':'||v_nonce)*100)::integer;
   SELECT diamond_cost INTO v_unit FROM public.feature_pricing WHERE feature=v_feature;
   v_uses:=v_cost/v_unit;v_remainder:=v_cost%v_unit;
   v_deduct:=public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,CASE v_feature WHEN 'time_bank_seconds' THEN 'time_bank' ELSE v_feature END,-(v_cost-v_remainder),
    'wheel:'||v_spin_id||':inventory','Diamond Spins: '||v_pick.label||' for '||v_user);
   IF v_remainder>0 THEN
    PERFORM public.fn_diamond_spin_book(v_owner,p_club_id,v_host,v_kind,v_user,'throwable',-v_remainder,
      'wheel:'||v_spin_id||':inventory-remainder','Diamond Spins: Throwable Remainder');
   END IF;
   IF COALESCE((v_deduct->>'success')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'The Owner Reward Debit Failed'; END IF;
   INSERT INTO public.feature_purchases(user_id,feature,cost,usage_type,uses_remaining,source) VALUES(v_user,v_feature,v_uses*v_unit,'per_use',v_uses,'diamond_wheel');
   v_grants:=jsonb_build_array(jsonb_build_object('feature',v_feature,'uses',v_uses));
   IF v_remainder>0 THEN
    INSERT INTO public.feature_purchases(user_id,feature,cost,usage_type,uses_remaining,source) VALUES(v_user,'throwable',v_remainder,'per_use',v_remainder,'diamond_wheel');
    v_grants:=v_grants||jsonb_build_object('feature','throwable','uses',v_remainder);
   END IF;
   v_value_chips:=v_cost::numeric/v_rate;
   v_outcome:=v_outcome||jsonb_build_object('amount',v_uses,'value_chips',v_value_chips,'grants',v_grants);
  ELSE
   v_boost:=CASE WHEN v_pick.kind='upgrade' THEN 2 ELSE 1 END;v_budget:=v_price::bigint*v_boost;
   v_stake:=v_budget*100/v_rate;
   v_available:=CASE WHEN v_book='paid' THEN public.fn_diamond_spin_pool_available(v_host,v_game) ELSE 0 END;
   v_extra:=greatest(0,least(floor(v_available/2),30*v_stake))::bigint;
   v_level:=div(v_extra::numeric*1000000,30*v_stake)::integer;
   v_cap:=2000+div(3000::numeric*v_level,1000000)::integer;
   v_hold:=(20*v_stake+v_extra)::numeric/100;
   INSERT INTO public.wheel_bonus_awards(spin_id,run_id,user_id,club_id,host_id,host_kind,game,entry_diamonds,boost_multiplier,base_diamonds,cap_cents,reserved_chips)
   VALUES(v_spin_id,v_run.id,v_user,p_club_id,v_host,v_kind,v_game,v_price,v_boost,v_budget,v_cap,v_hold) RETURNING * INTO v_award;
   INSERT INTO public.diamond_sealed_awards(award_id,spin_id,host_id,game,book,contract,stake_cents,guarantee_cents,available_cents,extra_reserved,level_ppm)
   VALUES(v_award.id,v_spin_id,v_host,v_game,v_book,7,v_stake,ceil(v_stake::numeric*3/2)::bigint,v_available,v_extra,v_level);
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,v_game,0,0,ceil(v_stake::numeric*3/2),v_extra,0,0); END IF;
   UPDATE public.diamond_game_pools SET wheel_allocated_diamonds=wheel_allocated_diamonds+v_budget,reserved_chips=reserved_chips+v_hold,updated_at=now() WHERE host_id=v_host AND game=v_game;
   v_value_chips:=v_hold;
  END IF;

  UPDATE public.wheel_pools
     SET spins = spins + CASE WHEN p_welcome THEN 0 ELSE 1 END,
         welcome_spins = welcome_spins + CASE WHEN p_welcome THEN 1 ELSE 0 END,
         intake_diamonds = intake_diamonds + v_dia_now,
         chips_paid = chips_paid + CASE WHEN p_welcome OR held IS NOT NULL THEN 0 ELSE v_prize_chips END,
         welcome_chips_paid = welcome_chips_paid + CASE WHEN p_welcome AND held IS NULL THEN v_value_chips ELSE 0 END,
         diamond_float = diamond_float + v_dia_now
                       - CASE WHEN p_welcome THEN 0 ELSE v_prize_dia+v_cost END,
         diamonds_paid = diamonds_paid + CASE WHEN p_welcome THEN 0 ELSE v_prize_dia END,
         constrained_spins = constrained_spins
                           + CASE WHEN NOT p_welcome AND jsonb_array_length(v_locked) > 0 THEN 1 ELSE 0 END,
         updated_at = now()
   WHERE host_id = v_host
   RETURNING * INTO pool;

  IF v_run.id IS NOT NULL THEN
   UPDATE public.wheel_runs SET spins_done=spins_done+1 WHERE id=v_run.id RETURNING * INTO v_run;
  END IF;
  SELECT COALESCE(p.diamonds, 0) INTO v_dia_after FROM public.profiles p WHERE p.id = v_user;
  IF v_member_after IS NULL THEN
    SELECT COALESCE(m.chip_balance, 0) INTO v_member_after FROM public.club_members m
     WHERE m.club_id = p_club_id AND m.user_id = v_user LIMIT 1;
  END IF;

  v_result:=jsonb_build_object('ok',true,'contract_version',v_contract,'payout_rules_version',2,'minimum_payout_chips',ceil(v_price::numeric*50/v_rate)/100,'minimum_bonus_payout_chips',ceil(v_award.base_diamonds::numeric*150/v_rate)/100,'model',v_domain,'vip',v_vip,'welcome',p_welcome,'daily_bonus',p_mode='daily','bonus_ticket_id',p_bonus_ticket_id,
   'player_cost_diamonds',CASE WHEN p_mode='paid' THEN v_price ELSE 0 END,'entry_value_diamonds',v_price,
   'entry_funded_by',CASE p_mode WHEN 'daily' THEN 'mint' WHEN 'welcome' THEN 'welcome' ELSE 'player' END,
   'purchased_diamonds_used',v_purchased_used,'free_diamonds_used',v_free_used,'payout_unrestricted',v_payout_unrestricted,
   'spin_id',v_spin_id,'club_id',p_club_id,'host_id',v_host,'segment_version',v_contract,'spin_price_diamonds',CASE WHEN p_welcome THEN 0 ELSE v_price END,
   'diamonds_per_chip',v_rate,'segments',v_segments,'outcome',v_outcome,
   'fairness',jsonb_build_object('commit_id',p_commit_id,'server_seed_hash',cm.server_seed_hash,'server_seed',cm.server_seed,'client_seed',v_client,'nonce',v_nonce,'roll',v_roll,'weight_total',v_total,'eligible_ords',to_jsonb(v_eligible),'locked','[]'::jsonb,'domain',v_domain,'previous',v_previous,'weights',to_jsonb(v_weights)),
   'balances',jsonb_build_object('diamonds',v_dia_after,'member_chips',v_member_after),'pool',jsonb_build_object('chips_paid',pool.chips_paid,'diamond_float',pool.diamond_float),'created_at',transaction_timestamp());
  IF held IS NOT NULL THEN v_result:=v_result||jsonb_build_object('chip_prize_reserved',true,'prize_chips',v_prize_chips); END IF;
  IF v_award.id IS NOT NULL THEN v_result:=v_result||jsonb_build_object('bonus',jsonb_build_object('id',v_award.id,'game',v_award.game,'club_id',v_award.club_id,'base_diamonds',v_award.base_diamonds,'entry_diamonds',v_award.entry_diamonds,'boost_multiplier',v_award.boost_multiplier,'cap_cents',v_award.cap_cents,'payout_unrestricted',v_payout_unrestricted)); END IF;
  IF v_secondary IS NOT NULL THEN v_result:=v_result||jsonb_build_object('secondary',v_secondary); END IF;
  IF v_run.id IS NOT NULL THEN v_result:=v_result||jsonb_build_object('auto_run',jsonb_build_object('run_id',v_run.id,'spins',v_run.spins,'spins_done',v_run.spins_done)); END IF;
  v_proof:=jsonb_build_object('fairness',v_result->'fairness','secondary',v_result#>'{secondary,fairness}');
  v_result:=public.fn_diamond_strip_odds(v_result);
  v_result:=jsonb_set(v_result,'{fairness}',(v_result->'fairness')-ARRAY['roll','locked','previous']||jsonb_build_object('checked',true));
  IF v_result ? 'secondary' THEN v_result:=v_result#-'{secondary,fairness}'; END IF;
  INSERT INTO public.wheel_spins
    (id, host_id, host_kind, club_id, user_id, segment_version, spin_price_diamonds, multiplier, diamonds_per_chip,
     commit_id, server_seed_hash, server_seed, client_seed, nonce, roll, weight_total, eligible_ords, locked,
     outcome_ord, outcome_kind, outcome_amount, prize_value_chips, chips_minted, diamond_accrual,
     pool_chips_minted_after, pool_chips_paid_after, pool_diamond_float_after, diamonds_after, member_chips_after,
     is_fixture, is_welcome, bonus_ticket_id, receipt_v2,
     purchased_diamonds_used, free_diamonds_used, payout_unrestricted)
  VALUES
    (v_spin_id, v_host, v_kind, p_club_id, v_user, v_contract,
     CASE WHEN p_welcome THEN 0 ELSE v_price END, v_mult, v_rate,
     cm.id, cm.server_seed_hash, cm.server_seed, v_client, v_nonce, v_roll, v_total, v_eligible, v_locked,
     v_pick.ord, v_pick.kind, (v_outcome->>'amount')::numeric, v_value_chips, 0, v_dia_now,
     pool.chips_minted, pool.chips_paid, pool.diamond_float, v_dia_after, v_member_after,
     v_is_fixture, p_welcome, p_bonus_ticket_id, v_result,
     v_purchased_used, v_free_used, v_payout_unrestricted)
  RETURNING * INTO prior;
  INSERT INTO public.diamond_sealed_spins(spin_id,book,entry_diamonds,previous_ord,previous_super_game,proof) VALUES(v_spin_id,v_book,v_price,v_prev_ord,v_prev_super_game,v_proof);
  SELECT * INTO v_check FROM public.fn_diamond_sealed_wheel_draw(cm.server_seed,v_client,v_nonce,v_prev_ord,v_prev_super_game);
  IF v_check.ord IS DISTINCT FROM v_pick.ord::integer OR v_check.upgrade_ord IS DISTINCT FROM v_second_ord THEN RAISE EXCEPTION 'The Wheel Draw Did Not Check'; END IF;
  UPDATE public.wheel_seed_commits SET consumed_by = v_spin_id WHERE id = cm.id;

  IF p_bonus_ticket_id IS NOT NULL THEN
    UPDATE public.diamond_bonus_spin_tickets SET redeemed_spin_id=v_spin_id,redeemed_at=transaction_timestamp()
     WHERE id=p_bonus_ticket_id;
  END IF;
  RETURN public.fn_wheel_spin_result(prior) || jsonb_build_object('replayed', false);
END $function$;

REVOKE ALL ON FUNCTION public.fn_wheel_spin_v7_core(uuid, uuid, text, bigint, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_v7_core(uuid, uuid, text, bigint, text, uuid) TO service_role;

-- 6. Player read-only preview of Purchased vs Free Diamonds & payout type for a given spin size
CREATE OR REPLACE FUNCTION public.fn_ca_my_diamond_spin_funding_preview(
  p_entry_diamonds bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_entry bigint := GREATEST(COALESCE(p_entry_diamonds, 0), 0);
  v_total bigint := 0;
  v_purchased bigint := 0;
  v_free bigint := 0;
  v_purchased_used bigint := 0;
  v_free_used bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(p.diamonds, 0)::bigint INTO v_total
    FROM public.profiles p
   WHERE p.id = v_uid;
  v_total := COALESCE(v_total, 0);

  SELECT COALESCE(sum(GREATEST(l.issued - l.consumed - l.refunded - l.arena_reserved, 0)), 0)::bigint
    INTO v_purchased
    FROM public.diamond_purchase_lots l
   WHERE l.user_id = v_uid
     AND l.frozen_at IS NULL
     AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0;
  v_purchased := LEAST(COALESCE(v_purchased, 0), v_total);
  v_free := GREATEST(v_total - v_purchased, 0);

  v_purchased_used := LEAST(v_entry, v_purchased);
  v_free_used := GREATEST(v_entry - v_purchased_used, 0);

  RETURN jsonb_build_object(
    'total_diamonds', v_total,
    'purchased_diamonds', v_purchased,
    'free_diamonds', v_free,
    'entry_diamonds', v_entry,
    'purchased_used', v_purchased_used,
    'free_used', v_free_used,
    'payout_unrestricted', (v_entry > 0 AND v_purchased_used > v_free_used)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_my_diamond_spin_funding_preview(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_diamond_spin_funding_preview(bigint) TO authenticated, service_role;

-- ── Function probes (execute each modified DEFINER function before COMMIT) ──
-- @probe-for: public.deduct_diamonds
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM public.deduct_diamonds(gen_random_uuid(), 10::bigint, 'probe', 'game_cost', NULL, '{}'::jsonb, NULL, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_diamond_game_pay_chips
DO $probe$
BEGIN
  PERFORM public.fn_diamond_game_pay_chips('wheel_prize', gen_random_uuid(), 'club', gen_random_uuid(), gen_random_uuid(), 0, 'probe-key', 'probe', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_wheel_spin_v7_core
DO $probe$
BEGIN
  PERFORM public.fn_wheel_spin_v7_core(gen_random_uuid(), gen_random_uuid(), 'probe', 100, 'paid', NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_diamond_spin_funding_preview
DO $probe$
DECLARE v_uid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_uid::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_uid::text, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.fn_ca_my_diamond_spin_funding_preview(100);
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
