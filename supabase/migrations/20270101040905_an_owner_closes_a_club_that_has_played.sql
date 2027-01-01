-- 20270101040905_an_owner_closes_a_club_that_has_played
--
-- AN OWNER CLOSES A CLUB THAT HAS PLAYED. Owner order, Dan, 2026-12-31: a club
-- outside the union does everything a club does, and every check that stands in
-- for an owner is built, not assumed.
--
-- WHAT WAS WRONG. Club Settings has Retire Club, and fn_retire_settled_club
-- behind it. It closes a club nobody has played in: it unwinds the untouched
-- welcome package and takes back exactly 100,000 chips. One hand or one entry in
-- a welcome game and that unwind refuses for good
-- (WELCOME_PACKAGE_HAS_PLAY_OR_REGISTRATION_HISTORY), and the rest of the door
-- wants every chip in the club at zero, the club's own bank included, while no
-- door lets an owner take chips out of his own bank. Production, 2026-12-31: of
-- ten clubs retired by anybody but a certificate, none had been played and
-- closed by its owner. A played club could never close.
--
-- WHAT THIS ADDS. Two doors, replacing nothing:
--   fn_played_club_closing_state(club)  the owner asks what still stands in the
--     way, in one sentence, and how many of the club's own chips go with it.
--   fn_close_played_club(club, name, reason)  closes it. Nobody else's chips are
--     ever touched: while any player, agent or the owner holds a chip, promo
--     chip, credit, ticket, seat, entry, waiting cash out or diamond in the
--     club, it says so and changes nothing. Then it stops every game, cancels the
--     events nobody entered through the receipted cancel, returns the Spins
--     money and the jackpot to the bank, takes the club's own chips out of
--     circulation, and hands the club to fn_retire_settled_club, the installed
--     door, which checks every balance again and keeps every record. What was
--     counted before must equal what is taken out, to the cent, or none of it
--     happens. The steps are close_abandoned_club's (20261231085204), proven on
--     production that morning.
--
-- ONLY a club outside every union, in chips, that is not the platform's. A club
-- in a union leaves it first. Rake and fees already retired are not counted
-- twice: they left the club as they were taken, and the week's accounting reads
-- them from their own receipts (fn_bank_standalone_week_rake), never from here.
--
-- @standalone-clubs: this door exists only for a club outside every union. A club
-- in the union leaves it first, because its games and its week belong to both.
--
-- A CLOSED CLUB GIVES ITS PLACE BACK. A player may be in ten clubs, and the count
-- read every active membership, a closed club's included; those rows are kept as
-- records and cannot be left, so each club that closed took a place for good. 304
-- accounts held such a place when this was written. Closed clubs no longer count.
--
-- @replaces-md5: public.fn_club_membership_count(uuid,uuid)=3e9b2104d51842cfd202bd30e0a1c9a1
-- @live-proof: position('retired' in pg_get_functiondef('public.fn_club_membership_count(uuid,uuid)'::regprocedure)) > 0
-- @replaces-md5: public.fn_close_played_club(uuid,text,text)=none
-- @replaces-md5: public.fn_played_club_closing_state(uuid)=none
-- @live-proof: to_regprocedure('public.fn_close_played_club(uuid,text,text)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_close_played_club(uuid,text,text)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.played_club_close_reason(uuid)', 'EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.ca_money_rpc_registry(proname, status, notes) VALUES
  ('fn_close_played_club', 'approved',
   'Owner only, by name. Retires the own chips of a settled club outside every union (bank, promo, jackpot, Spins) after everybody else in it holds nothing, then closes it through fn_retire_settled_club.')
ON CONFLICT (proname) DO NOTHING;

-- Whose money or game still stands in the way, in the owner's words, or NULL.
CREATE FUNCTION smarter_private.played_club_close_reason(p_club_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  n bigint;
  v numeric;
BEGIN
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id;
  IF NOT FOUND OR c.lifecycle_status IS DISTINCT FROM 'active' THEN
    RETURN 'This Club Is Already Closed.';
  END IF;
  IF c.union_id IS NOT NULL OR COALESCE(c.is_union, false) OR COALESCE(c.is_platform, false)
     OR c.asset IS DISTINCT FROM 'chips'
     OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)
     OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id OR uc.union_id = c.id) THEN
    RETURN 'Leave The Union Before Closing This Club.';
  END IF;

  SELECT count(*) INTO n FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
   WHERE t.club_id = c.id AND s.left_at IS NULL;
  IF n > 0 THEN
    RETURN format('%s %s Still Seated. Close Their Tables First.', n, CASE n WHEN 1 THEN 'Player Is' ELSE 'Players Are' END);
  END IF;
  SELECT count(DISTINCT t.id) INTO n FROM public.tournaments t
    LEFT JOIN public.tournament_players p ON p.tournament_id = t.id
   WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     AND (p.id IS NOT NULL OR t.started_at IS NOT NULL
       OR upper(COALESCE(t.status::text, '')) IN ('RUNNING', 'BREAK', 'COMPLETING'));
  IF n > 0 THEN
    RETURN format('%s %s Players In. Finish Or Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Tournament Has' ELSE 'Tournaments Have' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.hand_bank_obligation_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.cash_rake_pending o JOIN public.tables t ON t.id = o.table_id
                 WHERE t.club_id = c.id)
     OR EXISTS (SELECT 1 FROM public.hand_wallet_return_pending w WHERE w.club_id = c.id) THEN
    RETURN 'The Last Hand Is Still Being Settled. Try Again In A Minute.';
  END IF;

  SELECT count(*) INTO n FROM public.cashout_requests r
   WHERE r.club_id = c.id AND (r.status = 'pending' OR (r.status = 'approved' AND r.completed_at IS NULL));
  IF n > 0 THEN
    RETURN format('%s Cash %s Waiting. Approve Or Decline %s First.', n,
      CASE n WHEN 1 THEN 'Out Is' ELSE 'Outs Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT count(*) INTO n FROM public.chip_requests r WHERE r.club_id = c.id AND r.status = 'pending';
  IF n > 0 THEN
    RETURN format('%s Chip %s Waiting. Answer %s First.', n,
      CASE n WHEN 1 THEN 'Request Is' ELSE 'Requests Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.credit_used, 0))), 0) FROM public.club_members m WHERE m.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(a.credit_used, 0))), 0) FROM public.agents a WHERE a.club_id = c.id) INTO v;
  IF v <> 0 OR EXISTS (SELECT 1 FROM public.credit_invoices i JOIN public.agents a ON a.id = i.agent_id
                        WHERE a.club_id = c.id AND lower(COALESCE(i.status::text, '')) IN ('pending', 'partial', 'overdue', 'disputed')) THEN
    RETURN 'Settle Every Open Credit Line First.';
  END IF;
  SELECT (SELECT COALESCE(sum(abs(COALESCE(m.chip_balance, 0)) + abs(COALESCE(m.held_chips, 0))
                            + abs(COALESCE(m.locked_chips, 0)) + abs(COALESCE(m.promo_balance, 0))), 0)
            FROM public.club_members m WHERE m.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(a.agent_wallet_balance, 0)) + abs(COALESCE(a.promo_wallet_balance, 0))), 0)
            FROM public.agents a WHERE a.club_id = c.id)
       + (SELECT COALESCE(sum(abs(COALESCE(h.amount, 0))), 0) FROM public.chip_escrow_holds h
           WHERE h.club_id = c.id AND h.status = 'held')
       + (SELECT COALESCE(sum(abs(COALESCE(e.amount, 0))), 0) FROM public.chip_escrow e
            JOIN public.cashout_requests r ON r.id = e.cashout_request_id
           WHERE r.club_id = c.id AND e.released_at IS NULL) INTO v;
  IF v <> 0 THEN
    RETURN format('Players, Agents Or You Still Hold %s Chips Here. Claim Them Back To The Club Bank First.',
      to_char(v, 'FM999,999,999,990.00'));
  END IF;
  SELECT count(*) INTO n FROM public.tournament_tickets k WHERE k.club_id = c.id AND k.status = 'issued';
  IF n > 0 THEN
    RETURN format('%s Tournament %s Still Unused. Cancel %s First.', n,
      CASE n WHEN 1 THEN 'Ticket Is' ELSE 'Tickets Are' END, CASE n WHEN 1 THEN 'It' ELSE 'Them' END);
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_diamond_wallets d WHERE d.club_id = c.id AND COALESCE(d.balance, 0) <> 0)
     OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = c.id AND COALESCE(m.diamonds, 0) <> 0) THEN
    RETURN 'Move Or Redeem The Diamonds Held In This Club First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.promo_vault_inventory i WHERE i.club_id = c.id AND COALESCE(i.quantity, 0) <> 0) THEN
    RETURN 'Give Out Or Return The Items In The Promo Vault First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.diamond_game_pools g WHERE g.host_id = c.id AND COALESCE(g.reserved_chips, 0) <> 0) THEN
    RETURN 'A Diamond Game Round Is Still Open. Try Again When It Ends.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_opening_setups o WHERE o.club_id = c.id AND COALESCE(o.leaderboard_seed_remaining, 0) <> 0) THEN
    RETURN 'Pay Out The Leaderboard Prize Money First.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.settlement_periods s WHERE s.club_id = c.id
              AND lower(COALESCE(s.status::text, '')) IN ('open', 'processing', 'disputed')) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  RETURN NULL;
END
$function$;

-- What the owner's screen asks before it offers to close a played club.
CREATE FUNCTION public.fn_played_club_closing_state(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_impact jsonb;
  v_reason text;
BEGIN
  -- Refuses anybody but the owner.
  v_impact := public.fn_club_retirement_impact(p_club_id);
  IF (v_impact ->> 'already_retired')::boolean OR (v_impact ->> 'union_affiliated')::boolean
     OR (v_impact ->> 'pristine_welcome_retire_available')::boolean THEN
    RETURN jsonb_build_object('applies', false);
  END IF;
  v_reason := smarter_private.played_club_close_reason(p_club_id);
  RETURN jsonb_build_object('applies', true, 'ready', v_reason IS NULL, 'reason', v_reason,
    'club_chips', CASE WHEN v_reason IS NULL THEN (v_impact ->> 'wallet_chips')::numeric END);
END
$function$;

CREATE FUNCTION public.fn_close_played_club(p_club_id uuid, p_confirm_name text, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  c public.clubs%ROWTYPE;
  v_reason text;
  v_op uuid := gen_random_uuid();
  v_before numeric;
  v_bank numeric;
  v_wallet numeric;
  v_pool public.bbj_pools%ROWTYPE;
  v_jackpot numeric;
  v_spins numeric;
  v_after numeric;
  v_event uuid;
  v_events integer := 0;
  v_saved jsonb;
  v_result jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_club_id IS NULL OR NULLIF(btrim(COALESCE(p_confirm_name, '')), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Confirm The Club Name');
  END IF;
  IF length(COALESCE(p_reason, '')) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Reason Is Too Long');
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Platform Is On A Short Break. Try Again In A Few Minutes.');
  END IF;

  -- The order every club-wide money door takes: lane, cashier, spawns, club.
  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  PERFORM 1 FROM public.tournament_schedule_spawns sp
    JOIN public.tournament_schedules s ON s.id = sp.schedule_id
   WHERE s.club_id = p_club_id ORDER BY sp.id FOR UPDATE OF sp;
  -- @lifecycle-exclusive-lock: a player joining, sitting or registering now waits here and then meets a closed club.
  SELECT * INTO c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
  END IF;
  IF c.owner_id IS DISTINCT FROM v_me THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner Can Close This Club');
  END IF;
  IF btrim(p_confirm_name) IS DISTINCT FROM btrim(c.name) THEN
    RETURN jsonb_build_object('success', false, 'error', 'The Club Name Confirmation Does Not Match');
  END IF;
  IF c.lifecycle_status = 'retired' THEN
    RETURN jsonb_build_object('success', true, 'already_retired', true, 'club_id', c.id, 'retired_at', c.retired_at);
  END IF;
  PERFORM 1 FROM public.club_members WHERE club_id = c.id ORDER BY user_id FOR UPDATE;
  PERFORM 1 FROM public.agents WHERE club_id = c.id ORDER BY id FOR UPDATE;
  v_reason := smarter_private.played_club_close_reason(c.id);
  IF v_reason IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_reason);
  END IF;
  v_before := (public.fn_club_retirement_impact(c.id) ->> 'wallet_chips')::numeric;

  -- Stop everything that makes new games, then cancel the ones nobody entered.
  UPDATE public.tournament_schedules SET active = false, updated_at = now() WHERE club_id = c.id AND active;
  UPDATE public.wheel_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.diamond_game_configs SET enabled = false, updated_at = now(), updated_by = v_me
   WHERE host_kind = 'club' AND host_id = c.id AND enabled;
  UPDATE public.clubs SET spins_enabled = false, bbj_enabled = false, bbj_rake_enabled = false, updated_at = now()
   WHERE id = c.id;
  UPDATE public.spin_bonus_pools SET is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = c.id AND is_active;
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  UPDATE public.cash_games SET enabled = false, state = 'dormant', closed_at = COALESCE(closed_at, now()),
         closed_by = v_me, updated_at = now()
   WHERE club_id = c.id AND (enabled OR state <> 'dormant');
  FOR v_event IN
    SELECT t.id FROM public.tournaments t
     WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
     ORDER BY t.id
  LOOP
    v_result := public.atomic_cancel_tournament(v_event, v_me);
    IF v_result ->> 'ok' IS DISTINCT FROM 'true' OR v_result ->> 'fully_settled' IS DISTINCT FROM 'true'
       OR v_result ->> 'status' IS DISTINCT FROM 'CANCELLED' THEN
      RAISE EXCEPTION 'CLOSE_CLUB: event % did not cancel: %', v_event, v_result USING ERRCODE = '55000';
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

  -- The Spins seed goes back to the bank through its own door, and the jackpot
  -- follows it. What play added to either stays the club's own until here.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = c.id) THEN
    PERFORM public.fn_spin_deactivate(c.id, v_me);
  END IF;
  SELECT * INTO v_pool FROM public.bbj_pools
   WHERE club_id = c.id AND union_id IS NULL AND COALESCE(status, 'active') <> 'retired' FOR UPDATE;
  IF v_pool.id IS NOT NULL THEN
    v_jackpot := COALESCE(v_pool.main_balance, 0) + COALESCE(v_pool.backup_balance, 0) + COALESCE(v_pool.promo_balance, 0);
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
    IF v_jackpot > 0 THEN
      PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool.id, NULL, NULL, ARRAY['bbj_pools']);
      PERFORM set_config('app.ledger_counterparty_label', 'bbj_pools.main_balance', true);
      v_after := public.fn_spin_move_owner_wallet(c.id, 'club', 'chip_treasury', v_jackpot);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'CLOSE_CLUB: the jackpot did not return to the bank' USING ERRCODE = '55000';
      END IF;
      INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), c.id, v_jackpot, 'bbj_promo_sweep',
              'Jackpot returned to the club bank before its owner closed the club', v_after,
              jsonb_build_object('reason', 'played_club_closed', 'operation_id', v_op, 'pool_id', v_pool.id));
    END IF;
    UPDATE public.bbj_pools SET main_balance = 0, backup_balance = 0, promo_balance = 0, status = 'retired', updated_at = now()
     WHERE id = v_pool.id;
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  -- The welcome package is finished with here, so the door below is told it is done.
  UPDATE public.club_welcome_package_items SET retired_at = now(), reset_operation_id = v_op
   WHERE club_id = c.id AND retired_at IS NULL;
  IF EXISTS (SELECT 1 FROM public.club_welcome_package_receipts WHERE club_id = c.id)
     AND NOT EXISTS (SELECT 1 FROM public.club_welcome_reset_receipts r
                      WHERE r.club_id = c.id AND COALESCE((r.result ->> 'ok')::boolean, false)) THEN
    INSERT INTO public.club_welcome_reset_receipts (club_id, operation_id, actor_id, result)
    VALUES (c.id, v_op, v_me, jsonb_build_object('ok', true, 'replayed', false, 'club_id', c.id,
      'package_version', 'welcome-v1', 'operation_id', v_op, 'opening_grant_unwound', false,
      'reason', 'played_club_closed', 'completed_at', transaction_timestamp()));
  END IF;

  -- Everything left is the club's own. It leaves circulation, to the cent.
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-spins:' || c.id, NULL);
  SELECT COALESCE(sum(balance), 0) INTO v_spins FROM public.spin_bonus_pools WHERE club_id = c.id;
  IF v_spins <> 0 THEN
    UPDATE public.spin_bonus_pools SET balance = 0, seeded_amount = 0, updated_at = now() WHERE club_id = c.id;
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-wallet:' || c.id, NULL);
  SELECT COALESCE(sum(chip_balance), 0) INTO v_wallet FROM public.club_wallets WHERE club_id = c.id;
  IF v_wallet <> 0 THEN
    UPDATE public.club_wallets SET chip_balance = 0 WHERE club_id = c.id AND chip_balance <> 0;
  END IF;
  SELECT COALESCE(chip_treasury, 0) + COALESCE(chip_pool, 0) + COALESCE(promo_balance, 0) + COALESCE(insurance_balance, 0)
    INTO v_bank FROM public.clubs WHERE id = c.id;
  IF v_bank + v_spins + v_wallet IS DISTINCT FROM v_before OR v_bank < 0 THEN
    RAISE EXCEPTION 'CLOSE_CLUB: chips do not reconcile: had %, bank %, Spins %, wallet %', v_before, v_bank, v_spins, v_wallet
      USING ERRCODE = '55000';
  END IF;
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL, 'closed-club-bank:' || c.id, NULL);
  IF COALESCE(c.chip_pool, 0) <> 0 THEN
    PERFORM set_config('app.bypass_wallet_guard', 'on', true);
  END IF;
  UPDATE public.clubs SET chip_treasury = 0, chip_pool = 0, promo_balance = 0, insurance_balance = 0, updated_at = now()
   WHERE id = c.id;
  PERFORM set_config('app.bypass_wallet_guard', '', true);
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  v_result := public.fn_retire_settled_club(c.id, c.name, COALESCE(NULLIF(btrim(p_reason), ''), 'Closed By Its Owner'));
  IF v_result ->> 'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'CLOSE_CLUB: the club door refused: %', v_result USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);
  RETURN v_result || jsonb_build_object('chips_retired', v_before, 'events_cancelled', v_events);
END
$function$;

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_membership_count(uuid,uuid)'::regprocedure))
     NOT IN ('3e9b2104d51842cfd202bd30e0a1c9a1', 'a2664ce381750bf22a132be572856056') THEN
    RAISE EXCEPTION 'fn_club_membership_count is not the reviewed one';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_club_membership_count(p_user_id uuid, p_excluding_club uuid DEFAULT NULL::uuid)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT count(*)::integer
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.status::text IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     AND (p_excluding_club IS NULL OR cm.club_id <> p_excluding_club)
     -- A closed club keeps its memberships as records and takes up no place.
     AND NOT EXISTS (SELECT 1 FROM public.clubs c
                      WHERE c.id = cm.club_id AND c.lifecycle_status = 'retired')
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_membership_count(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM 'a2664ce381750bf22a132be572856056' THEN
    RAISE EXCEPTION 'POSTIMAGE: fn_club_membership_count is not the one this file installs';
  END IF;
END $post$;

REVOKE ALL ON FUNCTION smarter_private.played_club_close_reason(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_played_club_closing_state(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_close_played_club(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_played_club_closing_state(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_close_played_club(uuid, text, text) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_close_played_club(uuid, text, text) IS
  '2026-12-31: the owner of a club outside every union closes it after play. Refuses, in a sentence, while anybody else holds anything in it; then retires the club''s own chips to the cent and closes it through fn_retire_settled_club.';

-- Nobody signed in, and a club in a union, are refused before anything is written.
-- @probe-for: public.fn_close_played_club
-- @probe-for: public.fn_played_club_closing_state
-- @probe-for: public.fn_club_membership_count
-- @probe-for: smarter_private.played_club_close_reason
DO $probe$
DECLARE
  v_club uuid;
  v_reason text;
  v_ok boolean := false;
BEGIN
  SELECT c.id INTO v_club FROM public.clubs c JOIN public.union_clubs uc ON uc.club_id = c.id
   WHERE c.lifecycle_status = 'active' LIMIT 1;
  v_reason := smarter_private.played_club_close_reason(COALESCE(v_club, gen_random_uuid()));
  IF v_reason IS NULL
     OR (v_club IS NOT NULL AND v_reason IS DISTINCT FROM 'Leave The Union Before Closing This Club.') THEN
    RAISE EXCEPTION 'a club in a union could be closed this way';
  END IF;
  BEGIN
    PERFORM public.fn_played_club_closing_state(COALESCE(v_club, gen_random_uuid()));
  EXCEPTION WHEN raise_exception THEN
    v_ok := true;
  END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'somebody who is not signed in was answered';
  END IF;
  BEGIN
    IF public.fn_close_played_club(v_club, 'probe', NULL) ->> 'success' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'somebody who is not signed in was let in';
    END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN
    NULL;
  END;
  PERFORM public.fn_club_membership_count(gen_random_uuid(), NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
