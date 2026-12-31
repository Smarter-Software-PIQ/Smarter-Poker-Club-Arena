-- 20261231085204_an_abandoned_club_closes_itself_after_seven_days.sql
--
-- AN ABANDONED CLUB CLOSES ITSELF (owner order, Dan, 2026-12-31 02:48 Chicago:
-- "AUTO CLOSE A CLUB AFTER 7 DAYS IF THEY DON'T DO ANYTHING, OR NOBODY JOINS IT").
--
-- WHAT WAS TRUE. Ten clubs outside every union had one member each, their owner.
-- Each still held its 100,000 opening grant and had the engine build and cancel
-- a daily tournament for nobody; the oldest had done so for 48 days.
--
-- THE RULE. Seven days after it was created a club closes when nobody but its
-- owner has ever been in it, or when people are in it and nothing has ever
-- happened there. A club that has been played, or sent anybody a chip, never
-- closes this way. Neither does a union, a club in a union, the platform's own
-- club, or any club of the platform owner.
--
-- HOW. close_abandoned_club stops the club's games, cancels its unplayed events
-- through the receipted cancel, returns the Spin seed and jackpot opening to the
-- bank, takes the opening grant back out of circulation, and hands the club to
-- fn_retire_settled_club, the door an owner uses, which rechecks every balance
-- and keeps every record. The chips must add up to the cent or nothing changes.
-- A club holding diamonds, inventory or an open cashier request is refused.
--
-- PROVED on production in one self-aborting block, 2026-12-31: three of the ten
-- (no welcome package, 63 daily events, and one whose owner had won 5.50)
-- closed with exactly 100,000.00 retired each, 0.4 to 2.7 seconds a club.
--
-- One club per run, ten minutes apart, 9 to 11:59 AM Chicago (standard time).
--
-- @replaces-md5: smarter_private.abandoned_club_reason(uuid)=none
-- @replaces-md5: smarter_private.close_abandoned_club(uuid)=none
-- @replaces-md5: smarter_private.close_abandoned_clubs_tick()=none
-- @live-proof: to_regprocedure('smarter_private.close_abandoned_club(uuid)') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'close-abandoned-clubs' AND active)
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.close_abandoned_club(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Why a club may close itself, or NULL when it may not. Seven full days after it
-- was created: nobody but its owner has ever been in it, or people are in it and
-- nothing has ever happened (no seat, no entry, no chip moved but its own opening).
CREATE OR REPLACE FUNCTION smarter_private.abandoned_club_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
           WHEN NOT EXISTS (SELECT 1 FROM public.club_members m
                             WHERE m.club_id = c.id AND m.user_id <> c.owner_id)
             THEN 'Closed Automatically: Nobody Joined Within 7 Days'
           WHEN NOT EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
                             WHERE t.club_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM public.tournament_players p JOIN public.tournaments t ON t.id = p.tournament_id
                             WHERE t.club_id = c.id)
            AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                             WHERE l.club_id = c.id AND l.category NOT IN ('mint', 'club_opening_allocation'))
             THEN 'Closed Automatically: Nothing Happened Within 7 Days'
         END
    FROM public.clubs c
   WHERE c.id = p_club_id
     AND c.lifecycle_status = 'active'
     AND c.asset = 'chips'
     AND c.created_at <= now() - interval '7 days'
     AND c.union_id IS NULL
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id)
     -- Never a club the platform owner owns.
     AND NOT EXISTS (SELECT 1 FROM public.ca_incident_recipients r
                      WHERE r.scope = 'platform' AND r.active AND r.user_id = c.owner_id);
$function$;

-- Close one abandoned club. Everything it holds is its own opening grant, so the
-- grant goes back out of circulation to the cent, and the installed owner door
-- (fn_retire_settled_club) rechecks every balance and keeps every record. Any
-- refusal rolls all of it back and the club stays open.
CREATE OR REPLACE FUNCTION smarter_private.close_abandoned_club(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '500ms'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op uuid := gen_random_uuid();
  v_before numeric;
  v_owner_chips numeric := 0;
  v_bank numeric;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric := 0;
  v_after numeric;
  v_event uuid;
  v_events integer := 0;
  v_saved jsonb;
  v_result jsonb;
  v_prior_claims text := current_setting('request.jwt.claims', true);
  v_prior_sub text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: platform frozen' USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0)) THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: cashier busy' USING ERRCODE = '55P03';
  END IF;
  -- Spawns before the club row, the order their own writers use.
  PERFORM 1 FROM public.tournament_schedule_spawns sp
    JOIN public.tournament_schedules s ON s.id = sp.schedule_id
   WHERE s.club_id = p_club_id ORDER BY sp.id FOR UPDATE OF sp;
  -- @lifecycle-exclusive-lock: a player joining now waits here and then meets a closed club.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  v_reason := smarter_private.abandoned_club_reason(p_club_id);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: this club is not abandoned' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
              WHERE t.club_id = c.id AND s.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.tournaments t
                 WHERE t.club_id = c.id AND (upper(COALESCE(t.status::text, '')) IN ('RUNNING', 'BREAK', 'COMPLETING')
                   OR (t.started_at IS NOT NULL AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')))) THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: somebody is playing here now' USING ERRCODE = '55000';
  END IF;

  -- The installed doors below act for the club owner.
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', c.owner_id, 'role', 'service_role')::text, true);
  PERFORM set_config('request.jwt.claim.sub', c.owner_id::text, true);
  v_before := (public.fn_club_retirement_impact(c.id) ->> 'wallet_chips')::numeric;

  -- Stop everything that makes new games, then cancel the ones nobody played.
  UPDATE public.tournament_schedules SET active = false, updated_at = now() WHERE club_id = c.id AND active;
  UPDATE public.wheel_configs SET enabled = false, updated_at = now(), updated_by = c.owner_id
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.diamond_game_configs SET enabled = false, updated_at = now(), updated_by = c.owner_id
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.clubs SET spins_enabled = false, bbj_enabled = false, bbj_rake_enabled = false, updated_at = now()
   WHERE id = c.id;
  UPDATE public.spin_bonus_pools SET is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = c.id AND is_active;
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  UPDATE public.cash_games SET enabled = false, state = 'dormant', closed_at = COALESCE(closed_at, now()),
         closed_by = c.owner_id, updated_at = now()
   WHERE club_id = c.id AND (enabled OR state <> 'dormant');
  FOR v_event IN
    SELECT t.id FROM public.tournaments t
     WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY t.id
  LOOP
    v_result := public.atomic_cancel_tournament(v_event, c.owner_id);
    IF v_result ->> 'ok' IS DISTINCT FROM 'true' OR v_result ->> 'fully_settled' IS DISTINCT FROM 'true'
       OR v_result ->> 'status' IS DISTINCT FROM 'CANCELLED' THEN
      RAISE EXCEPTION 'ABANDONED_CLUB: event % did not cancel: %', v_event, v_result USING ERRCODE = '55000';
    END IF;
    v_events := v_events + 1;
  END LOOP;
  UPDATE public.tables SET status = 'closed', current_players = 0, updated_at = now()
   WHERE club_id = c.id AND lower(COALESCE(status, '')) NOT IN ('closed', 'deleted');
  UPDATE public.managed_game_schedules ms SET status = 'cancelled', completed_at = now(),
         result = jsonb_build_object('ok', false, 'reason', 'club_closed')
   WHERE ms.status IN ('scheduled', 'executing')
     AND ((ms.game_kind = 'table' AND EXISTS (SELECT 1 FROM public.tables t WHERE t.id = ms.game_id AND t.club_id = c.id))
       OR (ms.game_kind = 'tournament' AND EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = ms.game_id AND t.club_id = c.id)));

  -- The Spin seed and the jackpot opening go back to the club bank.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    PERFORM public.fn_spin_deactivate(c.id, c.owner_id);
  END IF;
  SELECT * INTO v_pool FROM public.bbj_pools WHERE club_id = c.id AND union_id IS NULL AND status = 'active' FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
    IF v_jackpot > 0 THEN
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'ABANDONED_CLUB: jackpot opening did not return' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot opening returned to the club bank before closing', v_after,
              jsonb_build_object('reason', 'abandoned_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
    END IF;
    UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, status = 'retired', updated_at = now()
     WHERE id = v_pool.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- The welcome package is unwound here, so the owner door is told it is done.
  UPDATE public.club_welcome_package_items SET retired_at = now(), reset_operation_id = v_op
   WHERE club_id = c.id AND retired_at IS NULL;
  IF EXISTS (SELECT 1 FROM public.club_welcome_package_receipts WHERE club_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.club_welcome_reset_receipts r
                      WHERE r.club_id = c.id AND COALESCE((r.result ->> 'ok')::boolean, false)) THEN
    INSERT INTO public.club_welcome_reset_receipts (club_id, operation_id, actor_id, result)
    VALUES (c.id, v_op, c.owner_id, jsonb_build_object('ok', true, 'replayed', false, 'club_id', c.id,
      'package_version', 'welcome-v1', 'operation_id', v_op, 'opening_grant_unwound', false,
      'reason', 'abandoned_club_closed', 'completed_at', transaction_timestamp()));
  END IF;

  -- Every chip left is the opening grant: the bank, and any the owner won from it.
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'abandoned-club-owner:' || c.id, NULL);
  SELECT COALESCE(m.chip_balance, 0) INTO v_owner_chips
    FROM public.club_members m WHERE m.club_id = c.id AND m.user_id = c.owner_id FOR UPDATE;
  v_owner_chips := COALESCE(v_owner_chips, 0);
  IF v_owner_chips > 0 THEN
    UPDATE public.club_members SET chip_balance = 0, updated_at = now()
     WHERE club_id = c.id AND user_id = c.owner_id;
  END IF;
  SELECT COALESCE(chip_treasury, 0) + COALESCE(chip_pool, 0) + COALESCE(promo_balance, 0) + COALESCE(insurance_balance, 0)
    INTO v_bank FROM public.clubs WHERE id = c.id;
  IF v_bank + v_owner_chips IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: chips do not reconcile: had %, bank %, owner %', v_before, v_bank, v_owner_chips
      USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'abandoned-club-bank:' || c.id, NULL);
  UPDATE public.clubs SET chip_treasury = 0, chip_pool = 0, promo_balance = 0, insurance_balance = 0, updated_at = now()
   WHERE id = c.id;
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  v_result := public.fn_retire_settled_club(c.id, c.name, v_reason);
  IF v_result ->> 'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'ABANDONED_CLUB: the club door refused: %', v_result USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_prior_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_prior_sub, ''), true);
  RETURN jsonb_build_object('success', true, 'club_id', c.id, 'name', c.name, 'reason', v_reason,
    'chips_retired', v_before, 'events_cancelled', v_events);
END
$function$;

-- One club per transaction (a club lane holds one club). A club that is refused
-- stays exactly as it was and never stands in front of the next one.
CREATE OR REPLACE FUNCTION smarter_private.close_abandoned_clubs_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('closed', NULL, 'reason', 'platform_frozen');
  END IF;
  FOR v_club IN
    SELECT c.id FROM public.clubs c
     WHERE c.lifecycle_status = 'active' AND c.created_at <= now() - interval '7 days'
       AND smarter_private.abandoned_club_reason(c.id) IS NOT NULL
     ORDER BY random() LIMIT 5
  LOOP
    BEGIN
      RETURN jsonb_build_object('closed', smarter_private.close_abandoned_club(v_club), 'refused', v_refused);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '57014', '53300') THEN
        RAISE;
      END IF;
      v_refused := v_refused || jsonb_build_object('club_id', v_club, 'why', SQLERRM);
      RAISE WARNING 'abandoned club % stays open: %', v_club, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('closed', NULL, 'refused', v_refused);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.abandoned_club_reason(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.close_abandoned_club(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.close_abandoned_clubs_tick() FROM PUBLIC, anon, authenticated;

INSERT INTO public.ca_money_rpc_registry(proname, status, notes) VALUES
  ('close_abandoned_club', 'system',
   'Private. Retires the untouched opening grant of a club nobody joined or used within 7 days, then closes it through fn_retire_settled_club.')
ON CONFLICT (proname) DO NOTHING;

-- periodic-work: the clock is the product: a club that is still unused seven days after it was created closes (owner order 2026-12-31).
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'close-abandoned-clubs',
      '7-57/10 15-17 * * *',
      $job$SET statement_timeout = '25s'; SET lock_timeout = '1s'; SELECT smarter_private.close_abandoned_clubs_tick();$job$
    );
  END IF;
END
$cron$;

-- A club that is not abandoned is refused before anything is written, and none of
-- the platform owner's clubs is ever a candidate.
-- @probe-for: smarter_private.close_abandoned_club
DO $probe$
DECLARE
  v_club uuid;
  v_refused boolean := false;
BEGIN
  IF EXISTS (SELECT 1 FROM public.clubs c JOIN public.ca_incident_recipients r ON r.user_id = c.owner_id
              WHERE r.scope = 'platform' AND r.active AND smarter_private.abandoned_club_reason(c.id) IS NOT NULL) THEN
    RAISE EXCEPTION 'a club of the platform owner could close itself';
  END IF;
  IF NOT public.fn_platform_frozen() THEN
    SELECT id INTO v_club FROM public.clubs WHERE lifecycle_status = 'retired' ORDER BY created_at LIMIT 1;
    BEGIN
      PERFORM smarter_private.close_abandoned_club(COALESCE(v_club, gen_random_uuid()));
    EXCEPTION WHEN insufficient_privilege THEN
      v_refused := true;
    END;
    IF NOT v_refused THEN
      RAISE EXCEPTION 'a club that is not abandoned was accepted';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: smarter_private.close_abandoned_clubs_tick it would close a real club inside the install; the close was proved on production in a self-aborting block and the tick runs in tests/unit/anAbandonedClubClosesItself.pg.test.ts

COMMIT;
