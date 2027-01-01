-- Turning Spins off gives a club on its own its whole Spins pool back.
--
-- WHY. A club must hold no chips to join a union, and its Spins pool counts. Turning Spins off gave
-- back nothing: the engine keeps about eight Spins open for a club, nobody in them, and each one
-- counted as running (80 of them in 10 clubs on 2027-01-01). Without them it returned the seed only,
-- and only when the pool still covered all of it. And a seed taken from promo could not come back at
-- all: its journal row named the club bank, and the ledger check refused the whole command.
-- WHAT. In a club in no union: the Spins nobody has entered are cancelled, the seed goes back to the
-- wallet it came from and everything else to the club's main bank, each with its own journal row that
-- names that wallet. A Spin with a player in it is played out, and the pool comes home by itself when
-- the last one ends. A union's pool still returns its seed only and keeps its winnings.
-- A return that fails never undoes a finished game: it is undone by itself and the pool waits.
-- CALLERS. fn_spin_owner_command (takes the club's lane first), fn_close_played_club,
-- close_abandoned_club and the two welcome package unwinds, which already hold that lane. They read
-- seed_returned, which means what it meant.
-- No row is written by this file.
-- @install-window: daily-maintenance
-- @standalone-clubs: a club in no union gets more here, not less: its whole Spins wallet. In a union the wallet is the union's and its winnings stay to pay the next multiplier.
-- @replaces-md5: public.fn_spin_deactivate(uuid,uuid)=f11a7e277a92cc6d68706818a080845b
-- @replaces-md5: public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)=456095e8d088c638a5a73d3dfd5081b3
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure)) = 'ece6e226cde6d1dff03c90548bf881fc'
-- @live-proof: md5(pg_get_functiondef('smarter_private.spin_pool_goes_home(uuid,uuid)'::regprocedure)) = '03b8dd4bfbd085ddccd8c6d37a7059b3'
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure)) = '06260699b7c585ae86c75b649ec5b5ef'
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)'::regprocedure)) = '612413e156a32765f28161c90d0fac46'
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND tgname = 'zz_spin_waiting_pool_goes_home' AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) = 1
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_deactivate(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_deactivate(uuid,uuid)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','smarter_private.spin_pool_goes_home(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.spin_pool_goes_home(uuid,uuid)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_waiting_pool_goes_home()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_waiting_pool_goes_home()','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM 'f11a7e277a92cc6d68706818a080845b' THEN
    RAISE EXCEPTION 'SPINS_OFF_PREIMAGE_MISMATCH: public.fn_spin_deactivate(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)'::regprocedure))
     IS DISTINCT FROM '456095e8d088c638a5a73d3dfd5081b3' THEN
    RAISE EXCEPTION 'SPINS_OFF_PREIMAGE_MISMATCH: public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION smarter_private.spin_pool_goes_home(p_owner uuid, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kind text := public.fn_spin_owner_kind(p_owner);
  v_pool public.spin_bonus_pools%ROWTYPE;
  v_standalone boolean;
  v_live integer := 0;
  v_seed numeric := 0;
  v_rest numeric := 0;
  v_wallet text;
  v_part record;
  v_after numeric;
  v_wallet_after numeric;
  v_balance numeric;
BEGIN
  -- The pool first. Whoever waits here counts again after the other has committed, so the last
  -- of two Spins that end together is the one that returns it.
  SELECT * INTO v_pool FROM public.spin_bonus_pools WHERE club_id = p_owner FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Spin Reserve Not Found For Owner %', p_owner;
  END IF;
  v_balance := v_pool.balance;
  v_standalone := v_kind = 'club' AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = p_owner);

  IF v_standalone THEN
    SELECT count(*)::integer INTO v_live FROM public.tournaments t
     WHERE t.club_id = p_owner AND upper(COALESCE(t.tournament_type::text, '')) = 'SPIN'
       AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED');
  ELSE
    SELECT count(*)::integer INTO v_live FROM public.tournaments t
     WHERE upper(COALESCE(t.tournament_type::text, '')) = 'SPIN'
       AND t.club_id = ANY(ARRAY(
         SELECT p_owner WHERE public.fn_spin_reserve_owner(p_owner) = p_owner
         UNION ALL
         SELECT c.id FROM public.clubs c WHERE c.union_id = p_owner AND c.id <> p_owner
       ))
       AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED');
  END IF;

  v_wallet := v_pool.seed_source_wallet;
  IF v_live = 0 AND v_standalone THEN
    /* A CLUB ON ITS OWN GETS THE WHOLE POOL BACK (2027-01-01). Only the seed came back, and only
       when the pool still covered all of it, so what Spins had won stayed here for good. */
    v_wallet := COALESCE(v_wallet, 'chip_treasury');
    v_seed := GREATEST(LEAST(COALESCE(v_pool.seeded_amount, 0), v_pool.balance), 0);
    v_rest := GREATEST(v_pool.balance - v_seed, 0);
  ELSIF v_live = 0 AND COALESCE(v_pool.seeded_amount, 0) > 0 AND v_wallet IS NOT NULL
     AND v_pool.balance >= v_pool.seeded_amount THEN
    v_seed := v_pool.seeded_amount;
  END IF;

  FOR v_part IN SELECT * FROM (VALUES (1, 'seed', v_seed, v_wallet), (2, 'winnings', v_rest, 'chip_treasury')) p(n, what, amount, wallet)
                 WHERE amount > 0 ORDER BY n
  LOOP
    -- One transfer represented by two balance-store updates: the per-store writers stand down and
    -- one explicit journal row names both sides.
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
    PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '1', true);
    v_after := public.fn_spin_move_owner_wallet(p_owner, v_kind, v_part.wallet, v_part.amount);
    IF v_after IS NULL THEN
      RAISE EXCEPTION 'Spin % Could Not Be Returned To % %', v_part.what, v_kind, v_part.wallet;
    END IF;
    UPDATE public.spin_bonus_pools
       SET balance = balance - v_part.amount,
           seeded_amount = CASE v_part.what WHEN 'seed' THEN 0 ELSE seeded_amount END,
           seed_returned_amount = seed_returned_amount + CASE v_part.what WHEN 'seed' THEN v_part.amount ELSE 0 END,
           seed_returned_at = CASE v_part.what WHEN 'seed' THEN now() ELSE seed_returned_at END,
           surplus_returned = surplus_returned + CASE v_part.what WHEN 'winnings' THEN v_part.amount ELSE 0 END,
           updated_at = now()
     WHERE club_id = p_owner RETURNING balance INTO v_balance;
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label, to_type, to_entity_id, to_label, amount, category,
       club_id, union_id, description, idempotency_key,
       pre_from_balance, post_from_balance, pre_to_balance, post_to_balance, metadata)
    VALUES
      (p_actor, 'spin_reserve', v_pool.id, 'spin_bonus_pools.balance',
       -- The account is the wallet's own: promo money that comes home is promo money.
       CASE WHEN v_part.wallet = 'promo_balance' THEN 'promo_wallet'
            WHEN v_kind = 'union' AND v_part.wallet = 'chip_balance' THEN 'union_bank'
            WHEN v_kind = 'union' THEN 'union_wallet'
            ELSE 'club_treasury' END,
       p_owner, CASE v_kind WHEN 'union' THEN 'union_wallets.' ELSE 'clubs.' END || v_part.wallet,
       v_part.amount, CASE v_part.what WHEN 'seed' THEN 'reversal' ELSE 'treasury_transfer' END,
       CASE WHEN v_kind = 'club' THEN p_owner END, CASE WHEN v_kind = 'union' THEN p_owner END,
       CASE v_part.what WHEN 'seed' THEN 'Outstanding Spin Seed Returned After Deactivation And Final Settlement'
            ELSE 'Spin Winnings Returned To The Club Bank After Deactivation' END,
       CASE v_part.what WHEN 'seed'
            THEN format('spin-deactivation-seed-return:%s:%s', p_owner, COALESCE(v_pool.seed_returned_amount, 0) + v_part.amount)
            ELSE format('spin-deactivation-winnings:%s:%s', v_pool.id, COALESCE(v_pool.surplus_returned, 0) + v_part.amount) END,
       v_balance + v_part.amount, v_balance, v_after - v_part.amount, v_after,
       jsonb_build_object('economic_event', 'spin_' || v_part.what || '_return', 'live_games_at_return', v_live,
                          'source_wallet', v_part.wallet));
    INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
    VALUES (p_owner, CASE v_part.what WHEN 'seed' THEN 'seed_return' ELSE 'surplus_return' END, -v_part.amount, v_balance,
            format('Spins are off and every game is settled: %s returned to %s %s', v_part.what, v_kind, v_part.wallet));
    IF v_part.what = 'seed' THEN v_wallet_after := v_after; END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '', true);
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    PERFORM set_config('app.ledger_autoskip_spin_bonus_pools', '', true);
  END LOOP;

  -- Nothing is owed by an empty pool, so the next activation sets its own bar.
  IF v_standalone AND v_live = 0 AND v_balance = 0 THEN
    UPDATE public.spin_bonus_pools
       SET seeded_amount = 0, seed_source_wallet = NULL, required_seed_at_activation = 0
     WHERE club_id = p_owner;
  END IF;
  RETURN jsonb_build_object('live_games', v_live, 'seed_returned', v_seed, 'winnings_returned', v_rest,
                            'source_wallet_after', v_wallet_after, 'balance', v_balance);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_deactivate(p_club_id uuid, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid := public.fn_spin_reserve_pool(p_club_id);
  v_kind text := public.fn_spin_owner_kind(v_owner);
  v_actor uuid := COALESCE(p_actor, auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);
  v_game uuid;
  v_games integer := 0;
  v_seed numeric;
  r jsonb;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Spin Reserve Not Found For Owner %', p_club_id USING ERRCODE = '23502';
  END IF;
  /* THE WAITING GAMES GO FIRST (2027-01-01). The engine keeps about eight Spins open for a club
     that offers them, and each counted as running, so turning Spins off returned nothing to any
     club. In a club on its own the ones nobody has entered are cancelled here, as
     fn_close_played_club does. A Spin somebody is in is played or settled, and the pool waits for it.
     The club's lane comes before any row. */
  IF v_kind = 'club' AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = v_owner) THEN
    PERFORM public.fn_ca_lock_settlement_lane_for_club(v_owner);
    PERFORM 1 FROM public.spin_bonus_pools WHERE club_id = v_owner FOR UPDATE;
    UPDATE public.clubs SET spins_enabled = false, updated_at = now() WHERE id = v_owner;
    UPDATE public.spin_bonus_pools SET is_active = false, deactivated_at = now(), updated_at = now() WHERE club_id = v_owner;
    PERFORM set_config('app.managed_game_lifecycle', 'on', true);
    FOR v_game IN
      SELECT t.id FROM public.tournaments t
       WHERE t.club_id = v_owner AND upper(COALESCE(t.tournament_type::text, '')) = 'SPIN'
         AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED', 'RUNNING', 'BREAK', 'COMPLETING')
         AND t.started_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id)
       ORDER BY t.id
    LOOP
      r := public.atomic_cancel_tournament(v_game, v_actor);
      IF r ->> 'ok' IS DISTINCT FROM 'true' OR r ->> 'status' IS DISTINCT FROM 'CANCELLED' THEN
        RAISE EXCEPTION 'A Waiting Spin Did Not Close: %', r USING ERRCODE = '55000';
      END IF;
      v_games := v_games + 1;
    END LOOP;
    PERFORM set_config('app.managed_game_lifecycle', '', true);
  END IF;

  UPDATE public.spin_bonus_pools
     SET is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = v_owner;
  r := smarter_private.spin_pool_goes_home(v_owner, v_actor);
  v_seed := (r->>'seed_returned')::numeric;

  UPDATE public.clubs
     SET spins_enabled = false,
         spins_preseed_amount = CASE WHEN v_seed > 0 THEN 0 ELSE spins_preseed_amount END,
         updated_at = now()
   WHERE CASE v_kind WHEN 'union' THEN union_id = v_owner ELSE id = v_owner END;

  INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
  VALUES (v_owner, 'deactivation', 0, (r->>'balance')::numeric,
    CASE
      WHEN v_seed > 0 OR (r->>'winnings_returned')::numeric > 0 THEN
        format('Spins deactivated; %s seed chips returned after all live games settled', v_seed)
      WHEN (r->>'live_games')::int > 0 THEN
        format('Spins deactivated; seed remains locked behind %s live games', r->>'live_games')
      ELSE 'Spins deactivated; no outstanding refundable seed'
    END);

  RETURN jsonb_build_object('ok', true, 'owner_id', v_owner, 'waiting_games_closed', v_games) || r;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_waiting_pool_goes_home()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Spins are off in this club, which is in no union, and its pool was waiting for this game.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s JOIN public.clubs c ON c.id = s.club_id
              WHERE s.club_id = NEW.club_id AND NOT s.is_active AND s.deactivated_at IS NOT NULL AND s.balance > 0
                AND c.union_id IS NULL AND NOT COALESCE(c.is_union, false)
                AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)) THEN
    BEGIN
      PERFORM smarter_private.spin_pool_goes_home(NEW.club_id, '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);
      -- The ledger is asked here and not at commit, so a return it refuses is undone by itself.
      SET CONSTRAINTS public.zz_ca_balance_has_its_ledger_row, public.zz_ca_store_has_its_ledger_row,
        public.zz_ca_ledger_row_has_its_balance IMMEDIATE;
      SET CONSTRAINTS public.zz_ca_balance_has_its_ledger_row, public.zz_ca_store_has_its_ledger_row,
        public.zz_ca_ledger_row_has_its_balance DEFERRED;
    EXCEPTION WHEN OTHERS THEN
      -- A player's finished game is never undone for the club's own money. The pool keeps waiting.
      RAISE WARNING 'spin pool of club % did not return: %', NEW.club_id, SQLERRM;
    END;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_owner_command(p_request_id uuid, p_club_id uuid, p_owner_id uuid, p_actor uuid, p_action text, p_seed_amount numeric DEFAULT NULL::numeric, p_offered_max_stake numeric DEFAULT NULL::numeric, p_source_wallet text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_club public.clubs%ROWTYPE;
  v_owner uuid;
  v_union boolean;
  v_admin boolean;
  v_lead boolean;
  v_request jsonb;
  v_previous smarter_private.spin_owner_command_receipts%ROWTYPE;
  v_response jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'spin_owner_command_service_only' USING ERRCODE = '42501';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'spin_owner_command_requires_read_committed' USING ERRCODE = '25000';
  END IF;
  IF p_request_id IS NULL OR p_club_id IS NULL OR p_owner_id IS NULL OR p_actor IS NULL
     OR p_action IS NULL OR p_action NOT IN ('activate', 'deactivate') THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_identity' USING ERRCODE = '22023';
  END IF;
  IF p_action = 'activate' THEN
    IF p_seed_amount IS NULL OR p_seed_amount::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_seed_amount < 0 OR p_seed_amount <> trunc(p_seed_amount)
       OR p_offered_max_stake IS NULL
       OR p_offered_max_stake NOT IN (1, 2, 3, 5, 10, 20, 50, 100)
       OR p_source_wallet IS NULL THEN
      RAISE EXCEPTION 'spin_owner_command_invalid_activation' USING ERRCODE = '22023';
    END IF;
  ELSIF p_seed_amount IS NOT NULL OR p_offered_max_stake IS NOT NULL OR p_source_wallet IS NOT NULL THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_deactivation' USING ERRCODE = '22023';
  END IF;

  -- The actor/request pair is global across owners and actions. Reusing it
  -- with another payload is a conflict, never a fresh financial instruction.
  PERFORM pg_advisory_xact_lock(hashtextextended('spin-owner-command:' || p_actor::text || ':' || p_request_id::text, 0));
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'spin_owner_command_club_missing' USING ERRCODE = '22023'; END IF;
  v_owner := coalesce(v_club.union_id, v_club.id);
  SELECT v_club.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.unions WHERE id = v_owner) INTO v_union;
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role IN ('admin','superadmin')) INTO v_admin;
  SELECT EXISTS (SELECT 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor AND role = 'union_lead') INTO v_lead;
  IF v_owner IS DISTINCT FROM p_owner_id OR (v_admin OR (v_union AND v_lead) OR (NOT v_union AND v_club.owner_id = p_actor)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'spin_owner_command_not_authorized' USING ERRCODE = '42501';
  END IF;

  -- Existing financial owners lock the pool before the owner wallet. Keep
  -- that order, then pin the live club mapping and current permission rows.
  SELECT * INTO v_previous FROM smarter_private.spin_owner_command_receipts
    WHERE actor_id = p_actor AND request_id = p_request_id;
  IF NOT FOUND THEN
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'spin_owner_command_platform_frozen' USING ERRCODE = '55000';
    END IF;
    -- Turning Spins off closes the games nobody is in, and the club's lane comes before any row.
    IF p_action = 'deactivate' AND NOT v_union THEN
      PERFORM public.fn_ca_lock_settlement_lane_for_club(v_owner);
    END IF;
    PERFORM public.fn_spin_reserve_pool(p_club_id);
  END IF;
  PERFORM 1 FROM public.spin_bonus_pools WHERE club_id = v_owner FOR UPDATE;
  SELECT * INTO v_club FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  PERFORM 1 FROM public.profiles WHERE id = p_actor FOR SHARE;
  PERFORM 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor FOR SHARE;
  IF coalesce(v_club.union_id, v_club.id) IS DISTINCT FROM p_owner_id THEN
    RAISE EXCEPTION 'spin_owner_command_owner_changed' USING ERRCODE = '55000';
  END IF;
  SELECT v_club.union_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.unions WHERE id = v_owner) INTO v_union;
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor AND role IN ('admin','superadmin')) INTO v_admin;
  SELECT EXISTS (SELECT 1 FROM public.union_admins WHERE union_id = v_owner AND user_id = p_actor AND role = 'union_lead') INTO v_lead;
  IF (v_admin OR (v_union AND v_lead) OR (NOT v_union AND v_club.owner_id = p_actor)) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'spin_owner_command_not_authorized' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'activate' AND NOT (
    (v_union AND p_source_wallet IN ('chip_balance','promo_wallet','rake_wallet','spin_reserve_wallet'))
    OR (NOT v_union AND p_source_wallet IN ('chip_treasury','promo_balance'))
  ) THEN RAISE EXCEPTION 'spin_owner_command_invalid_wallet' USING ERRCODE = '22023'; END IF;

  v_request := jsonb_build_object('club_id', p_club_id, 'owner_id', p_owner_id,
    'action', p_action, 'seed_amount', p_seed_amount,
    'offered_max_stake', p_offered_max_stake, 'source_wallet', p_source_wallet);
  SELECT * INTO v_previous FROM smarter_private.spin_owner_command_receipts
    WHERE actor_id = p_actor AND request_id = p_request_id;
  IF FOUND THEN
    IF v_previous.owner_id IS DISTINCT FROM p_owner_id OR v_previous.request IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'spin_owner_command_request_conflict' USING ERRCODE = '22023';
    END IF;
    RETURN v_previous.response;
  END IF;
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'spin_owner_command_platform_frozen' USING ERRCODE = '55000';
  END IF;
  IF p_action = 'activate' THEN
    v_response := public.fn_spin_activate(p_club_id, p_seed_amount, p_offered_max_stake, p_source_wallet, p_actor);
  ELSE
    v_response := public.fn_spin_deactivate(p_club_id, p_actor);
  END IF;
  IF jsonb_typeof(v_response) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_response->'ok') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'spin_owner_command_invalid_result' USING ERRCODE = '55000';
  END IF;
  INSERT INTO smarter_private.spin_owner_command_receipts(actor_id, request_id, owner_id, request, response)
    VALUES (p_actor, p_request_id, p_owner_id, v_request, v_response);
  RETURN v_response;
END;
$function$;

-- At commit, when the game's own money has landed.
CREATE CONSTRAINT TRIGGER zz_spin_waiting_pool_goes_home
  AFTER UPDATE OF status ON public.tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('COMPLETED', 'CANCELLED')
        AND upper(NEW.tournament_type) = 'SPIN')
  EXECUTE FUNCTION public.fn_spin_waiting_pool_goes_home();

-- Who may call them is unchanged, and the two new ones are for these only.
REVOKE ALL ON FUNCTION public.fn_spin_deactivate(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_deactivate(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.spin_pool_goes_home(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_spin_waiting_pool_goes_home() FROM PUBLIC, anon, authenticated;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_deactivate(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM 'ece6e226cde6d1dff03c90548bf881fc' THEN
    RAISE EXCEPTION 'SPINS_OFF_POSTIMAGE_MISMATCH: public.fn_spin_deactivate(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.spin_pool_goes_home(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '03b8dd4bfbd085ddccd8c6d37a7059b3' THEN
    RAISE EXCEPTION 'SPINS_OFF_POSTIMAGE_MISMATCH: smarter_private.spin_pool_goes_home(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure))
     IS DISTINCT FROM '06260699b7c585ae86c75b649ec5b5ef' THEN
    RAISE EXCEPTION 'SPINS_OFF_POSTIMAGE_MISMATCH: public.fn_spin_waiting_pool_goes_home()';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)'::regprocedure))
     IS DISTINCT FROM '612413e156a32765f28161c90d0fac46' THEN
    RAISE EXCEPTION 'SPINS_OFF_POSTIMAGE_MISMATCH: public.fn_spin_owner_command(uuid,uuid,uuid,uuid,text,numeric,numeric,text)';
  END IF;
END
$after$;

-- @probe-for: public.fn_spin_deactivate
-- @probe-for: public.fn_spin_owner_command
-- @probe-for: public.fn_spin_waiting_pool_goes_home
-- @probe-for: smarter_private.spin_pool_goes_home
-- No club and no request are named, so each must stop before any row. The law plays them whole.
DO $probe$
DECLARE
  v_stopped integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    PERFORM public.fn_spin_deactivate(NULL::uuid, NULL::uuid);
  EXCEPTION WHEN not_null_violation THEN v_stopped := v_stopped + 1;
  END;
  BEGIN
    PERFORM public.fn_spin_owner_command(NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, 'deactivate');
  EXCEPTION WHEN invalid_parameter_value THEN v_stopped := v_stopped + 1;
  END;
  BEGIN
    PERFORM smarter_private.spin_pool_goes_home(gen_random_uuid(), NULL::uuid);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'Spin Reserve Not Found%' THEN v_stopped := v_stopped + 1; END IF;
  END;
  IF v_stopped <> 3 THEN
    RAISE EXCEPTION 'SPINS_OFF_PROBE_STOPPED_ONLY: %', v_stopped;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
