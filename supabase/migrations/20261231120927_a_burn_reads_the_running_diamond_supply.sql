-- A Diamond burn reads the running supply instead of adding up the whole register.
--
-- WHY. On 2026-12-31 11:20Z the first 55 Lifetime VIP Diamond lots came due. Their
-- expiry calls public.fn_ca_burn once per lot, and each burn summed every Diamond
-- movement ever made (958,284 rows, about 46,000 pages) to fill one informational
-- column, supply_after. The call was cancelled at its eight second limit and kept
-- nothing (operational_alert_events 466546). More than 850 lots come due by February 1.
-- WHAT. fn_ca_burn reads smarter_private.diamond_supply_parts for that column, as
-- fn_ca_mint has since 20261220191900 and the journal writer since 20261213130019.
-- The register's own trigger keeps it, in the same transaction as each movement. On
-- 2026-12-31 it read 223 pages and equalled the full sum exactly (136,775,007).
-- The player and club rows are locked FOR NO KEY UPDATE, the lock the balance update
-- takes anyway, so a burn no longer holds up a hand save that only refers to them.
-- Balances, claims, refusals, the journal and how chips are burned are unchanged, and
-- fn_ca_mint_supply and the audits still add up the register itself.
-- No row is written by this file.
-- @replaces-md5: public.fn_ca_burn(text,text,uuid,numeric,text,text,text)=01892d172b17e45bc8a47f76d3e5a564
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_burn(text,text,uuid,numeric,text,text,text)'::regprocedure)) = '175dc70746610f8a7469c0ed02e2ab36'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_burn(text,text,uuid,numeric,text,text,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_burn(text,text,uuid,numeric,text,text,text)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_burn(text,text,uuid,numeric,text,text,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_burn(text,text,uuid,numeric,text,text,text)'::regprocedure))
     IS DISTINCT FROM '01892d172b17e45bc8a47f76d3e5a564' THEN
    RAISE EXCEPTION 'BURN_PREIMAGE_MISMATCH';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure))
     IS DISTINCT FROM '8c09eb37aca3b6cf6c7c49093906f98c'
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_mint_ledger'::regclass
           AND tgenabled = 'O' AND tgfoid = 'smarter_private.capture_diamond_supply_delta()'::regprocedure
           AND tgname IN ('ca_diamond_supply_delta', 'ca_diamond_supply_reset')) <> 2 THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_CAPTURE_CHANGED';
  END IF;
  -- One statement, one snapshot: both sides hold the same committed movements.
  -- A schema copy with no Diamond movements has no opening row and nothing to compare.
  IF EXISTS (SELECT 1 FROM public.ca_mint_ledger WHERE asset = 'diamonds')
     AND (SELECT sum(net) FROM smarter_private.diamond_supply_parts HAVING bool_or(writer_pid = 0))
     IS DISTINCT FROM public.fn_ca_mint_supply('diamonds') THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PARTS_DISAGREE';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.fn_ca_burn(p_asset text, p_source text, p_target_id uuid, p_amount numeric, p_reason text, p_op_id text, p_class text DEFAULT 'admin'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_house constant uuid := '00000000-0000-0000-0000-00000000d1a0';
  v_actor uuid := auth.uid();
  v_admin boolean := false;
  v_asset text := lower(btrim(COALESCE(p_asset, '')));
  v_src   text := lower(btrim(COALESCE(p_source, '')));
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_class text := lower(btrim(COALESCE(p_class, 'admin')));
  v_holder uuid;
  v_prior jsonb; v_before numeric; v_after numeric; v_label text;
  v_supply numeric; v_chip_id uuid; v_dia_id uuid; v_actorlb text; v_result jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    SELECT EXISTS (SELECT 1 FROM public.profiles p
                    WHERE p.id = v_actor AND p.role IN ('admin', 'god')) INTO v_admin;
    IF NOT v_admin THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'the_mint_is_admin_only');
    END IF;
  END IF;

  IF v_asset NOT IN ('chips', 'diamonds') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'asset_must_be_chips_or_diamonds');
  END IF;
  IF v_asset = 'chips' AND v_src NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'chips_are_retired_from_a_club_or_union_wallet_only');
  END IF;
  IF v_asset = 'diamonds' AND v_src NOT IN ('player', 'house') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamonds_are_retired_from_a_player_or_from_the_house_only');
  END IF;
  IF v_class NOT IN ('purchased', 'promotional', 'earned', 'transferred', 'seeded',
                     'refund', 'spend', 'bridge', 'deletion', 'admin', 'arena',
                     'house', 'unknown') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_issuance_class', 'class', v_class);
  END IF;
  IF v_asset = 'diamonds' AND v_src = 'house' THEN
    IF p_target_id IS NOT NULL AND p_target_id <> c_house THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'the_house_target_is_the_house_sentinel_or_null');
    END IF;
  ELSIF p_target_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'target_required');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive_to_two_decimals');
  END IF;
  IF v_asset = 'diamonds' AND p_amount <> round(p_amount, 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamonds_are_whole_numbers');
  END IF;
  IF length(v_reason) < 10 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'retirement_needs_a_real_reason');
  END IF;
  IF COALESCE(btrim(p_op_id), '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  END IF;

  SELECT result INTO v_prior FROM public.ca_op_claims
   WHERE op_id = p_op_id AND fn_name = 'fn_ca_burn';
  IF FOUND AND v_prior IS NOT NULL THEN
    RETURN v_prior || jsonb_build_object('replayed', true);
  ELSIF FOUND THEN
    DELETE FROM public.ca_op_claims WHERE op_id = p_op_id AND fn_name = 'fn_ca_burn';
  END IF;
  INSERT INTO public.ca_op_claims (op_id, fn_name, claimed_by)
  VALUES (p_op_id, 'fn_ca_burn', v_actor);

  PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:' || v_asset));

  IF v_asset = 'diamonds' THEN
    IF v_src = 'house' THEN
      INSERT INTO public.ca_diamond_house (id, balance)
      VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
      SELECT COALESCE(balance, 0) INTO v_before
        FROM public.ca_diamond_house WHERE id = 1 FOR UPDATE;
      IF v_before < p_amount THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'that_would_take_the_house_below_zero',
                                  'balance', v_before, 'requested', p_amount));
      END IF;
      UPDATE public.ca_diamond_house
         SET balance = COALESCE(balance, 0) - p_amount, updated_at = now()
       WHERE id = 1 RETURNING balance INTO v_after;
      v_label  := 'the house';
      v_holder := c_house;
    ELSE
      SELECT COALESCE(diamonds, 0), COALESCE(NULLIF(btrim(username), ''), full_name, id::text)
        INTO v_before, v_label FROM public.profiles WHERE id = p_target_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'player_not_found'));
      END IF;
      IF v_before < p_amount THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'that_would_take_the_balance_below_zero',
                                  'balance', v_before, 'requested', p_amount));
      END IF;
      UPDATE public.profiles SET diamonds = COALESCE(diamonds, 0) - p_amount
       WHERE id = p_target_id RETURNING diamonds INTO v_after;
      -- The op id is the journal reference (DR4), the same way fn_ca_mint records it.
      INSERT INTO public.diamond_transactions
        (user_id, type, transaction_type, amount, balance_after, description, source,
         metadata, counterparty, issuance_class, reference_id)
      VALUES (p_target_id, 'spend', 'burn', -p_amount, v_after,
              'The Mint (retired): ' || v_reason, 'the_mint',
              jsonb_build_object('burned_by', v_actor, 'op_id', p_op_id),
              'retired', v_class, p_op_id)
      RETURNING id INTO v_dia_id;
      v_holder := p_target_id;
    END IF;
  ELSE
    -- The leg is declared WITH A KEY and found by that key: never by shape.
    PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'burn:' || p_op_id, NULL);
    IF v_src = 'club' THEN
      SELECT COALESCE(chip_treasury, 0), name INTO v_before, v_label
        FROM public.clubs WHERE id = p_target_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'club_not_found'));
      END IF;
      IF v_before < p_amount THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'that_would_take_the_treasury_below_zero',
                                  'balance', v_before, 'requested', p_amount));
      END IF;
      UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - p_amount
       WHERE id = p_target_id RETURNING chip_treasury INTO v_after;
      INSERT INTO public.chip_transactions
        (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after)
      VALUES (p_target_id, v_actor, NULL, p_amount, 'treasury_burn',
              'The Mint (retired): ' || v_reason, v_after);
    ELSE
      SELECT COALESCE(w.chip_balance, 0), u.name INTO v_before, v_label
        FROM public.union_wallets w JOIN public.unions u ON u.id = w.union_id
       WHERE w.union_id = p_target_id FOR UPDATE OF w;
      IF NOT FOUND THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'union_wallet_not_found'));
      END IF;
      IF v_before < p_amount THEN
        RETURN public.fn_ca_release_claim('fn_ca_burn', p_op_id,
                 jsonb_build_object('ok', false, 'reason', 'that_would_take_the_union_bank_below_zero',
                                  'balance', v_before, 'requested', p_amount));
      END IF;
      UPDATE public.union_wallets
         SET chip_balance = COALESCE(chip_balance, 0) - p_amount, updated_at = now()
       WHERE union_id = p_target_id RETURNING chip_balance INTO v_after;
    END IF;
    SELECT id INTO v_chip_id FROM public.chip_ledger WHERE idempotency_key = 'burn:' || p_op_id;
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
    PERFORM set_config('app.ledger_counterparty_entity', '', true);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    IF v_chip_id IS NULL THEN
      RAISE EXCEPTION 'fn_ca_burn: the balance moved but no journal leg was written for key burn:% - refusing to register a retirement the journal does not carry', p_op_id;
    END IF;
    v_holder := p_target_id;
  END IF;

  -- Only the informational supply_after stamp reads the register's running total, as
  -- fn_ca_mint does. No claim, balance or audit reads it.
  IF v_asset = 'diamonds' THEN
    SELECT sum(net) - p_amount INTO v_supply
      FROM smarter_private.diamond_supply_parts HAVING bool_or(writer_pid = 0);
  END IF;
  -- Chips, and a snapshot older than the opening row, keep the original sum.
  IF v_supply IS NULL THEN
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0) - p_amount
      INTO v_supply FROM public.ca_mint_ledger WHERE asset = v_asset;
  END IF;
  SELECT COALESCE(NULLIF(btrim(username), ''), full_name, id::text)
    INTO v_actorlb FROM public.profiles WHERE id = v_actor;

  INSERT INTO public.ca_mint_ledger
    (op_id, action, asset, holder_type, holder_id, holder_label, amount,
     balance_before, balance_after, supply_after, reason,
     performed_by, performed_by_label, chip_ledger_id, diamond_tx_id)
  VALUES
    (p_op_id, 'burn', v_asset, v_src, v_holder, v_label, p_amount,
     v_before, v_after, v_supply, v_reason, v_actor, v_actorlb, v_chip_id, v_dia_id);

  v_result := jsonb_build_object(
    'ok', true, 'replayed', false, 'action', 'burn',
    'asset', v_asset, 'source', v_src, 'issuance_class', v_class,
    'target_id', v_holder, 'target_label', v_label, 'amount', p_amount,
    'balance_before', v_before, 'balance_after', v_after, 'supply_after', v_supply,
    'ledger_id', v_chip_id,
    'burned_by', v_actor, 'reason', v_reason, 'op_id', p_op_id);

  UPDATE public.ca_op_claims SET result = v_result, finalized_at = now()
   WHERE op_id = p_op_id AND fn_name = 'fn_ca_burn';

  RETURN v_result;
END;
$function$;
-- Who may call it is unchanged.
REVOKE ALL ON FUNCTION public.fn_ca_burn(text,text,uuid,numeric,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_burn(text,text,uuid,numeric,text,text,text) TO service_role;

-- @probe-for: public.fn_ca_burn
-- One Diamond is retired from the house, which runs the changed read, and all of it
-- is undone. The stamp is not compared with the live total: another player's movement
-- could commit in between. A house with nothing in it refuses, and that is accepted.
DO $probe$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_result := public.fn_ca_burn('diamonds', 'house', NULL, 1,
                'Install proof, always undone', 'probe-20261231120927', 'promotional');
  IF v_result->'ok' IS DISTINCT FROM 'true'::jsonb THEN
    IF v_result->>'reason' IS DISTINCT FROM 'that_would_take_the_house_below_zero' THEN
      RAISE EXCEPTION 'BURN_PROBE_FAILED: %', v_result;
    END IF;
  ELSIF v_result->>'supply_after' IS NULL THEN
    RAISE EXCEPTION 'BURN_PROBE_HAS_NO_SUPPLY: %', v_result;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
