-- Turning Spins off gives a club on its own its whole Spins pool back.
--
-- WHY. A club must hold no chips to join a union, and its Spins pool counts. Turning Spins off
-- returned the seed only, and only when the pool still covered all of it: what Spins had won
-- stayed in the pool for good, and a pool one Spin below its seed (one club on 2027-01-01, at
-- 198.80 of 200) returned nothing. Such a club could never be empty.
-- WHAT. While a club is in no union and no Spin is running, the seed goes back to the wallet it
-- came from, as before, and everything else goes to the club's main bank. Each part has its own
-- ledger row. A union's pool is untouched: it still returns its seed and keeps its winnings.
-- A pool with a Spin running keeps its chips until the Spin ends, as before.
-- CALLERS. fn_spin_owner_command, fn_close_played_club, close_abandoned_club and the two welcome
-- package unwinds. They read seed_returned, which means what it meant; winnings_returned is new.
-- No row is written by this file.
-- @replaces-md5: public.fn_spin_deactivate(uuid,uuid)=f11a7e277a92cc6d68706818a080845b
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure)) = '85a7293ab05424e98c20b863a4700000'
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_deactivate(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_deactivate(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_spin_deactivate(uuid,uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM 'f11a7e277a92cc6d68706818a080845b' THEN
    RAISE EXCEPTION 'SPINS_OFF_PREIMAGE_MISMATCH: public.fn_spin_deactivate(uuid,uuid)';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION public.fn_spin_deactivate(p_club_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid;
  v_kind text;
  v_pool public.spin_bonus_pools%ROWTYPE;
  v_live_games integer := 0;
  v_seed_returned numeric := 0;
  v_wallet_after numeric := NULL;
  v_balance_after numeric := 0;
  v_seed_returned_total numeric := 0;
  v_standalone boolean := false;
  v_give_seed numeric := 0;
  v_seed_wallet text;
  v_rest numeric := 0;
  v_bank_after numeric;
  v_actor uuid := COALESCE(p_actor, auth.uid(),
    '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);
BEGIN
  v_owner := public.fn_spin_reserve_pool(p_club_id);
  v_kind := public.fn_spin_owner_kind(v_owner);

  SELECT * INTO v_pool
    FROM public.spin_bonus_pools
   WHERE club_id = v_owner
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Spin Reserve Not Found For Owner %', v_owner;
  END IF;

  UPDATE public.spin_bonus_pools
     SET is_active = false,
         deactivated_at = now(),
         updated_at = now()
   WHERE club_id = v_owner;

  SELECT count(*)::integer INTO v_live_games
    FROM public.tournaments t
   WHERE upper(COALESCE(t.tournament_type::text, '')) = 'SPIN'
     AND t.club_id = ANY(ARRAY(
       SELECT v_owner WHERE public.fn_spin_reserve_owner(v_owner) = v_owner
       UNION ALL
       SELECT c.id FROM public.clubs c WHERE c.union_id = v_owner AND c.id <> v_owner
     ))
     AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED');

  /* A CLUB ON ITS OWN GETS THE WHOLE POOL BACK (2027-01-01). Only the seed came
     back, and only when the pool still covered all of it, so what Spins had won
     stayed here for good and the club could never be empty. The seed goes to the
     wallet it came from and the rest to the club bank. A union's pool, and a pool
     with a Spin still running, are as they were. */
  v_standalone := v_kind = 'club'
    AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = v_owner);
  v_seed_wallet := v_pool.seed_source_wallet;
  IF v_live_games = 0 AND v_standalone THEN
    v_seed_wallet := COALESCE(v_seed_wallet, 'chip_treasury');
    v_give_seed := GREATEST(LEAST(COALESCE(v_pool.seeded_amount, 0), v_pool.balance), 0);
    v_rest := GREATEST(v_pool.balance - v_give_seed, 0);
  ELSIF v_live_games = 0 AND COALESCE(v_pool.seeded_amount, 0) > 0
     AND v_pool.seed_source_wallet IS NOT NULL
     AND v_pool.balance >= v_pool.seeded_amount THEN
    v_give_seed := v_pool.seeded_amount;
  END IF;

  IF v_give_seed > 0 THEN
    -- This is one transfer represented by two balance-store updates. Suppress
    -- the generic per-store writers and append one explicit journal row, so a
    -- stale pooled-session category can never misclassify a seed return as
    -- rake (and the same transfer is never counted twice).
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
    PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '1', true);

    v_wallet_after := public.fn_spin_move_owner_wallet(
      v_owner,
      v_kind,
      v_seed_wallet,
      v_give_seed
    );
    IF v_wallet_after IS NULL THEN
      RAISE EXCEPTION 'Spin Seed Could Not Be Returned To % %',
        v_kind, v_seed_wallet;
    END IF;

    UPDATE public.spin_bonus_pools
       SET balance = balance - v_give_seed,
           seeded_amount = 0,
           seed_returned_amount = seed_returned_amount + v_give_seed,
           seed_returned_at = now(),
           updated_at = now()
     WHERE club_id = v_owner
     RETURNING balance INTO v_balance_after;

    v_seed_returned := v_give_seed;
    v_seed_returned_total := COALESCE(v_pool.seed_returned_amount, 0) + v_seed_returned;

    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label,
       to_type, to_entity_id, to_label, amount, category,
       club_id, union_id, description, idempotency_key,
       pre_from_balance, post_from_balance, pre_to_balance, post_to_balance,
       metadata)
    VALUES
      (v_actor, 'spin_reserve', v_pool.id, 'spin_bonus_pools.balance',
       CASE WHEN v_kind = 'union' THEN 'union_bank' ELSE 'club_treasury' END,
       v_owner,
       CASE WHEN v_kind = 'union' THEN 'union_wallets.' || v_seed_wallet
            ELSE 'clubs.' || v_seed_wallet END,
       v_seed_returned, 'reversal',
       CASE WHEN v_kind = 'club' THEN v_owner END,
       CASE WHEN v_kind = 'union' THEN v_owner END,
       'Outstanding Spin Seed Returned After Deactivation And Final Settlement',
       format('spin-deactivation-seed-return:%s:%s', v_owner, v_seed_returned_total),
       v_pool.balance, v_balance_after,
       v_wallet_after - v_seed_returned, v_wallet_after,
       jsonb_build_object('economic_event', 'spin_seed_return',
                          'live_games_at_return', v_live_games,
                          'source_wallet', v_seed_wallet));

    INSERT INTO public.spin_reserve_ledger
      (club_id, kind, amount, balance_after, note)
    VALUES
      (v_owner, 'seed_return', -v_seed_returned, v_balance_after,
       format('inactive board seed returned to %s %s after all live Spins settled',
              v_kind, v_seed_wallet));
  ELSE
    v_balance_after := v_pool.balance;
  END IF;

  IF v_rest > 0 THEN
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '1', true);
    v_bank_after := public.fn_spin_move_owner_wallet(v_owner, 'club', 'chip_treasury', v_rest);
    IF v_bank_after IS NULL THEN
      RAISE EXCEPTION 'Spin Winnings Could Not Be Returned To The Club Bank';
    END IF;
    UPDATE public.spin_bonus_pools
       SET balance = balance - v_rest, surplus_returned = surplus_returned + v_rest, updated_at = now()
     WHERE club_id = v_owner
     RETURNING balance INTO v_balance_after;
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label,
       to_type, to_entity_id, to_label, amount, category,
       club_id, description, idempotency_key,
       pre_from_balance, post_from_balance, pre_to_balance, post_to_balance, metadata)
    VALUES
      (v_actor, 'spin_reserve', v_pool.id, 'spin_bonus_pools.balance',
       'club_treasury', v_owner, 'clubs.chip_treasury', v_rest, 'treasury_transfer',
       v_owner, 'Spin Winnings Returned To The Club Bank After Deactivation',
       format('spin-deactivation-winnings:%s:%s', v_pool.id, gen_random_uuid()),
       v_balance_after + v_rest, v_balance_after, v_bank_after - v_rest, v_bank_after,
       jsonb_build_object('economic_event', 'spin_winnings_return'));
    INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
    VALUES (v_owner, 'surplus_return', -v_rest, v_balance_after,
            'Spins turned off: what Spins had won went to the club main bank');
  END IF;
  -- Nothing is owed by an empty pool, so the next activation sets its own bar.
  IF v_standalone AND v_live_games = 0 AND v_balance_after = 0 THEN
    UPDATE public.spin_bonus_pools
       SET seeded_amount = 0, seed_source_wallet = NULL, required_seed_at_activation = 0
     WHERE club_id = v_owner;
  END IF;


  IF v_kind = 'union' THEN
    UPDATE public.clubs
       SET spins_enabled = false,
           spins_preseed_amount = CASE WHEN v_seed_returned > 0 THEN 0
                                       ELSE spins_preseed_amount END,
           updated_at = now()
     WHERE union_id = v_owner;
  ELSE
    UPDATE public.clubs
       SET spins_enabled = false,
           spins_preseed_amount = CASE WHEN v_seed_returned > 0 THEN 0
                                       ELSE spins_preseed_amount END,
           updated_at = now()
     WHERE id = v_owner;
  END IF;

  INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
  VALUES (
    v_owner,
    'deactivation',
    0,
    v_balance_after,
    CASE
      WHEN v_seed_returned > 0 THEN
        format('Spins deactivated; %s seed chips returned after all live games settled',
               v_seed_returned)
      WHEN v_live_games > 0 THEN
        format('Spins deactivated; seed remains locked behind %s live games', v_live_games)
      ELSE 'Spins deactivated; no outstanding refundable seed'
    END
  );

  PERFORM set_config('app.ledger_autoskip_clubs', '', true);
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '', true);

  RETURN jsonb_build_object(
    'ok', true,
    'owner_id', v_owner,
    'balance', v_balance_after,
    'live_games', v_live_games,
    'seed_returned', v_seed_returned,
    'winnings_returned', v_rest,
    'source_wallet_after', v_wallet_after
  );
END;
$function$;

-- Who may call it is unchanged.
REVOKE ALL ON FUNCTION public.fn_spin_deactivate(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_deactivate(uuid,uuid) TO service_role;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '85a7293ab05424e98c20b863a4700000' THEN
    RAISE EXCEPTION 'SPINS_OFF_POSTIMAGE_MISMATCH: public.fn_spin_deactivate(uuid,uuid)';
  END IF;
END
$after$;

-- @probe-for: public.fn_spin_deactivate
-- Turns Spins off in one club on its own and undoes it. With no Spin running its pool must be empty.
DO $probe$
DECLARE
  v_club uuid;
  r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SELECT s.club_id INTO v_club FROM public.spin_bonus_pools s JOIN public.clubs c ON c.id = s.club_id
   WHERE c.union_id IS NULL AND s.balance > 0 AND c.lifecycle_status = 'active'
     AND NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)
   LIMIT 1;
  BEGIN
    r := public.fn_spin_deactivate(COALESCE(v_club, gen_random_uuid()));
    IF v_club IS NOT NULL AND (r->>'live_games')::int = 0 AND (r->>'balance')::numeric <> 0 THEN
      RAISE EXCEPTION 'SPINS_OFF_PROBE: %', r;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF v_club IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
