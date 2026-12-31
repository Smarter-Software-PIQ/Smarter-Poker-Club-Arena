-- 20261231173108_a_paid_cash_out_no_longer_keeps_a_club_open.sql
--
-- A PAID CASH OUT NO LONGER KEEPS A CLUB OPEN (2026-12-31)
--
-- fn_club_retirement_impact_core_20260906 counted every cash out request with
-- status 'approved' as an open obligation. 'approved' is the last status a cash
-- out ever has: fn_cashier_cashout_transition releases the escrow, stamps
-- completed_at and writes 'approved' in one transaction, and nothing changes it
-- afterwards. So an owner who had ever approved one cash out could never retire
-- the club ("Resolve Every Open Game, Cashier, Credit And Settlement Obligation
-- First"), with nothing left to resolve. All 19 approved rows in production on
-- 2026-12-31 were completed with their escrow released.
--
-- Now a cash out is open while it is pending, or approved without completed_at.
-- Chips still in escrow are counted by their own unchanged line.
--
-- The standalone certificate now makes this request and approves it, so its
-- retirement door accepts the owner's own wallet row once it is empty. No other
-- agent row is accepted.
--
-- Both functions keep their signature, owner and grants. One row names the
-- certificate's alert class. No club changes state by itself: retiring stays the
-- owner's own act.
--
-- Regression: tests/unit/aPaidCashOutDoesNotKeepAClubOpen.pg.test.ts and
-- tests/unit/playedStandaloneClubRetirement.pg.test.ts on real PostgreSQL.
--
-- @replaces-md5: public.fn_club_retirement_impact_core_20260906(uuid)=f978551046372bb989e046661da23e73
-- @replaces-md5: public.fn_ca_retire_standalone_fixture(uuid,text)=a66585f236336726d7fde1e88821d0da
-- @live-proof: position('cr.completed_at IS NULL' in pg_get_functiondef('public.fn_club_retirement_impact_core_20260906(uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_retirement_impact_core_20260906(uuid)'::regprocedure))
     <> 'f978551046372bb989e046661da23e73' THEN
    RAISE EXCEPTION 'fn_club_retirement_impact_core_20260906 is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_retire_standalone_fixture(uuid,text)'::regprocedure))
     <> 'a66585f236336726d7fde1e88821d0da' THEN
    RAISE EXCEPTION 'fn_ca_retire_standalone_fixture is not the reviewed definition';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_club_retirement_impact_core_20260906(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_members bigint := 0;
  v_running bigint := 0;
  v_tournaments bigint := 0;
  v_wallet numeric := 0;
  v_diamonds numeric := 0;
  v_inventory bigint := 0;
  v_open bigint := 0;
  v_union boolean := false;
  v_retired boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;

  SELECT c.owner_id, c.lifecycle_status = 'retired'
    INTO v_owner, v_retired
    FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Club not found'; END IF;
  IF v_owner IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Only the club owner can inspect retirement impact';
  END IF;

  SELECT count(*) INTO v_members FROM public.club_members WHERE club_id = p_club_id;
  SELECT count(*) INTO v_running
    FROM public.tables t
   WHERE t.club_id = p_club_id
     AND coalesce(t.is_deleted, false) = false
     AND lower(coalesce(t.status::text, '')) NOT IN ('closed', 'deleted');

  SELECT count(*) INTO v_tournaments
    FROM public.tournaments t
   WHERE t.club_id = p_club_id
     AND lower(coalesce(t.status::text, '')) NOT IN ('completed', 'cancelled', 'canceled');

  SELECT
    EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_club_id)
    OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = p_club_id)
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = p_club_id
                  AND (c.union_id IS NOT NULL
                    OR coalesce((to_jsonb(c) ->> 'is_union')::boolean, false)))
    INTO v_union;

  SELECT coalesce(abs(c.chip_treasury), 0) + coalesce(abs(c.chip_pool), 0)
       + coalesce(abs(c.promo_balance), 0) + coalesce(abs(c.insurance_balance), 0)
    INTO v_wallet FROM public.clubs c WHERE c.id = p_club_id;

  SELECT v_wallet + coalesce(sum(
           abs(coalesce(cm.chip_balance, 0)) + abs(coalesce(cm.held_chips, 0))
         + abs(coalesce(cm.locked_chips, 0)) + abs(coalesce(cm.promo_balance, 0))
         + abs(coalesce(cm.credit_used, 0))), 0)
    INTO v_wallet FROM public.club_members cm WHERE cm.club_id = p_club_id;

  SELECT v_wallet + coalesce(sum(
           abs(coalesce(a.agent_wallet_balance, 0))
         + abs(coalesce(a.promo_wallet_balance, 0))
         + abs(coalesce(a.credit_used, 0))), 0)
    INTO v_wallet FROM public.agents a WHERE a.club_id = p_club_id;

  SELECT v_wallet + coalesce(sum(
           abs(coalesce(w.chip_balance, 0))), 0)
    INTO v_wallet FROM public.club_wallets w WHERE w.club_id = p_club_id;
  SELECT v_wallet + coalesce(sum(
           abs(coalesce(b.main_balance, 0)) + abs(coalesce(b.backup_balance, 0))
         + abs(coalesce(b.promo_balance, 0))), 0)
    INTO v_wallet FROM public.bbj_pools b WHERE b.club_id = p_club_id;
  SELECT v_wallet + coalesce(sum(abs(coalesce(s.balance, 0))), 0)
    INTO v_wallet FROM public.spin_bonus_pools s WHERE s.club_id = p_club_id;
  SELECT v_wallet + coalesce(sum(abs(coalesce(ts.stack, 0))), 0)
    INTO v_wallet
    FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
   WHERE t.club_id = p_club_id
     AND t.tournament_id IS NULL
     AND ts.left_at IS NULL;
  SELECT v_wallet + coalesce(sum(abs(coalesce(h.amount, 0))), 0)
    INTO v_wallet FROM public.chip_escrow_holds h
   WHERE h.club_id = p_club_id AND h.status = 'held';
  SELECT v_wallet + coalesce(sum(abs(coalesce(ce.amount, 0))), 0)
    INTO v_wallet
    FROM public.chip_escrow ce
    JOIN public.cashout_requests cr ON cr.id = ce.cashout_request_id
   WHERE cr.club_id = p_club_id AND ce.released_at IS NULL;
  SELECT v_wallet + coalesce(sum(abs(coalesce(tt.value, 0))), 0)
    INTO v_wallet FROM public.tournament_tickets tt
   WHERE tt.club_id = p_club_id AND tt.status = 'issued';

  -- Tournament chip stacks are game units, not a second cash balance. The
  -- canonical liability is the enforced escrow balance, falling back to the
  -- legacy counters only where no escrow row exists yet.
  SELECT v_wallet + coalesce(sum(abs(coalesce(
           te.prize_balance + te.bounty_balance + te.fee_balance,
           coalesce(tr.prize_pool, 0) + coalesce(tr.bounty_pool, 0)
             - coalesce(tr.bounty_pool_paid, 0) + coalesce(tr.total_rake, 0)
         ))), 0)
    INTO v_wallet
    FROM public.tournaments tr
    LEFT JOIN public.tournament_escrow te ON te.tournament_id = tr.id
   WHERE tr.club_id = p_club_id
     AND lower(coalesce(tr.status::text, '')) NOT IN ('completed', 'cancelled', 'canceled');

  SELECT v_wallet + coalesce(sum(abs(coalesce(s.leaderboard_seed_remaining, 0))), 0)
    INTO v_wallet FROM public.club_opening_setups s WHERE s.club_id = p_club_id;

  SELECT coalesce(sum(abs(coalesce(w.balance, 0))), 0)
    INTO v_diamonds FROM public.club_diamond_wallets w WHERE w.club_id = p_club_id;
  SELECT v_diamonds + coalesce(sum(abs(coalesce(cm.diamonds, 0))), 0)
    INTO v_diamonds FROM public.club_members cm WHERE cm.club_id = p_club_id;
  SELECT coalesce(sum(coalesce(i.quantity, 0)), 0)
    INTO v_inventory FROM public.promo_vault_inventory i WHERE i.club_id = p_club_id;

  SELECT
      (SELECT count(*) FROM public.cashout_requests cr
        WHERE cr.club_id = p_club_id
          -- An approved cash out is finished: its chips left escrow when it was
          -- approved, and nothing ever changes its status again.
          AND (cr.status = 'pending' OR (cr.status = 'approved' AND cr.completed_at IS NULL)))
    + (SELECT count(*) FROM public.chip_requests r
        WHERE r.club_id = p_club_id AND r.status = 'pending')
    + (SELECT count(*) FROM public.chip_escrow_holds h
        WHERE h.club_id = p_club_id AND h.status = 'held')
    + (SELECT count(*)
         FROM public.chip_escrow ce
         JOIN public.cashout_requests cr ON cr.id = ce.cashout_request_id
        WHERE cr.club_id = p_club_id AND ce.released_at IS NULL)
    + (SELECT count(*) FROM public.tournament_tickets tt
        WHERE tt.club_id = p_club_id AND tt.status = 'issued')
    + (SELECT count(*) FROM public.settlement_periods sp
        WHERE sp.club_id = p_club_id
          AND lower(coalesce(sp.status::text, '')) IN ('open', 'processing', 'disputed'))
    + (SELECT count(*)
         FROM public.credit_invoices ci JOIN public.agents a ON a.id = ci.agent_id
        WHERE a.club_id = p_club_id
          AND lower(coalesce(ci.status::text, '')) IN ('pending', 'partial', 'overdue', 'disputed'))
    + (SELECT count(*)
         FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
        WHERE t.club_id = p_club_id AND ts.left_at IS NULL)
    + (SELECT count(*)
         FROM public.tournament_players tp
         JOIN public.tournaments tr ON tr.id = tp.tournament_id
        WHERE tr.club_id = p_club_id
          AND lower(coalesce(tp.status::text, '')) IN ('registered', 'playing'))
    + v_tournaments
    INTO v_open;

  RETURN jsonb_build_object(
    'members', v_members,
    'running_tables', v_running,
    'active_tournaments', v_tournaments,
    'wallet_chips', coalesce(v_wallet, 0),
    'diamonds', coalesce(v_diamonds, 0),
    'inventory_items', coalesce(v_inventory, 0),
    'open_obligations', v_open,
    'union_affiliated', v_union,
    'already_retired', v_retired
  );
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_retire_standalone_fixture(p_club_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '5s'
SET lock_timeout TO '150ms'
AS $function$
DECLARE
  c public.clubs%ROWTYPE;
  v_finished uuid[];
  v_retired numeric;
  v_treasury numeric;
  v_impact jsonb;
  v_result jsonb;
  v_saved jsonb;
  v_prior_claims text := current_setting('request.jwt.claims', true);
  v_prior_sub text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'service_role_only' USING ERRCODE = '42501';
  END IF;
  -- The certificate asks this before it creates anything.
  IF p_club_id IS NULL AND p_reason = 'check availability' THEN
    -- cash_out: this version retires a club whose owner approved a cash out.
    RETURN jsonb_build_object('available', true, 'cash_out', true);
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'club required');
  END IF;
  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'Platform frozen';
  END IF;

  PERFORM public.fn_ca_lock_settlement_lane_for_club(p_club_id);
  IF NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0)) THEN
    RAISE EXCEPTION 'Fixture cashier hierarchy is busy' USING ERRCODE = '55P03';
  END IF;
  -- @lifecycle-exclusive-lock: serialize final retirement against new club references and custody.
  SELECT * INTO STRICT c FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF c.name IS NULL OR c.name !~ '^Cert RH [0-9]{8}$'
     OR c.description IS DISTINCT FROM 'Standalone club certification (reserved certification accounts only)'
     OR c.asset IS DISTINCT FROM 'chips' OR c.is_public IS DISTINCT FROM false
     OR c.union_id IS NOT NULL OR COALESCE(c.is_union, false)
     OR EXISTS (SELECT FROM public.union_clubs WHERE club_id = c.id OR union_id = c.id)
     OR NOT EXISTS (SELECT FROM public.club_creation_requests WHERE club_id = c.id AND user_id = c.owner_id)
     OR NOT EXISTS (SELECT FROM public.club_welcome_package_receipts WHERE club_id = c.id) THEN
    RAISE EXCEPTION 'Not a reserved standalone fixture' USING ERRCODE = '42501';
  END IF;
  IF c.lifecycle_status = 'retired' THEN
    RETURN jsonb_build_object('success', true, 'already_retired', true, 'club_id', c.id);
  END IF;

  PERFORM 1 FROM public.club_members WHERE club_id = c.id ORDER BY user_id FOR UPDATE;
  IF NOT EXISTS (SELECT FROM public.club_members WHERE club_id = c.id AND user_id = c.owner_id AND role = 'owner')
     OR EXISTS (
       SELECT FROM public.club_members m LEFT JOIN auth.users u ON u.id = m.user_id
        WHERE m.club_id = c.id
          AND (COALESCE(u.email, '') !~ '^ca-customization-cert-postdeploy-[a-z0-9-]+@example[.]invalid$'
            OR m.role IS DISTINCT FROM CASE WHEN m.user_id = c.owner_id THEN 'owner' ELSE 'player' END
            OR m.chip_balance IS DISTINCT FROM 0 OR m.promo_balance IS DISTINCT FROM 0
            OR m.credit_used IS DISTINCT FROM 0 OR m.locked_chips IS DISTINCT FROM 0
            OR m.held_chips IS DISTINCT FROM 0))
     -- Approving a player's cash out gives the owner a wallet of their own. It
     -- is kept as a record, and must be empty; nobody else may hold one.
     OR EXISTS (
       SELECT FROM public.agents a
        WHERE a.club_id = c.id
          AND (a.user_id IS DISTINCT FROM c.owner_id
            OR a.agent_wallet_balance IS DISTINCT FROM 0
            OR COALESCE(a.promo_wallet_balance, 0) <> 0
            OR COALESCE(a.credit_used, 0) <> 0)) THEN
    RAISE EXCEPTION 'Fixture membership or balance is unsettled';
  END IF;

  -- @lifecycle-exclusive-lock: exclude new entries and seats during retirement.
  PERFORM 1 FROM public.tournaments WHERE club_id = c.id ORDER BY id FOR UPDATE;
  SELECT ARRAY(SELECT id FROM public.tournaments WHERE club_id = c.id AND status = 'COMPLETED' ORDER BY id)
    INTO v_finished;
  IF EXISTS (
       SELECT FROM public.tournaments t
        WHERE t.id = ANY (v_finished)
          AND (t.ended_at IS NULL
            OR NOT EXISTS (SELECT FROM smarter_private.tournament_create_receipts r
                            WHERE r.tournament_id = t.id AND r.club_id = c.id AND r.actor_id = c.owner_id)
            OR NOT EXISTS (SELECT FROM public.tournament_escrow e
                            WHERE e.tournament_id = t.id AND e.prize_balance = 0
                              AND e.bounty_balance = 0 AND e.fee_balance = 0)
            OR public.fn_tournament_conservation_delta(t.id) IS DISTINCT FROM 0))
     OR EXISTS (
       SELECT FROM public.tournament_players p JOIN public.tournaments t ON t.id = p.tournament_id
        WHERE t.club_id = c.id AND upper(COALESCE(t.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED'))
     OR EXISTS (
       SELECT FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
        WHERE t.club_id = c.id AND s.left_at IS NULL)
     OR EXISTS (
       SELECT FROM public.hand_history h JOIN public.tables t ON t.id = h.table_id
        WHERE t.club_id = c.id AND h.ended_at IS NULL)
     OR EXISTS (
       SELECT FROM public.hand_bank_obligation_pending o JOIN public.tables t ON t.id = o.table_id
        WHERE t.club_id = c.id)
     OR EXISTS (
       SELECT FROM public.cash_rake_pending o JOIN public.tables t ON t.id = o.table_id
        WHERE t.club_id = c.id)
     OR EXISTS (SELECT FROM public.hand_wallet_return_pending WHERE club_id = c.id) THEN
    RAISE EXCEPTION 'Fixture play or settlement is unfinished';
  END IF;

  -- The installed unwind and the settled-club door both act as the club owner.
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', c.owner_id, 'role', 'service_role')::text, true);
  PERFORM set_config('request.jwt.claim.sub', c.owner_id::text, true);
  v_result := smarter_private.unwind_heads_up_fixture(c.id, gen_random_uuid(), v_finished);
  IF v_result ->> 'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Fixture package unwind refused';
  END IF;

  -- Rake and entry fees of a club outside every union are retired as they are
  -- taken. With them, the bank must hold the whole opening grant to the cent.
  SELECT COALESCE(sum(l.amount), 0) INTO v_retired
    FROM public.chip_ledger l
   WHERE l.club_id = c.id AND l.status = 'posted'
     AND l.category = 'burn' AND l.to_type = 'chip_retirement';
  SELECT chip_treasury INTO STRICT v_treasury FROM public.clubs WHERE id = c.id;
  v_impact := public.fn_club_retirement_impact(c.id);
  IF v_treasury IS DISTINCT FROM 100000 - v_retired OR v_treasury <= 0
     OR (v_impact ->> 'wallet_chips')::numeric IS DISTINCT FROM v_treasury
     OR (v_impact ->> 'open_obligations')::bigint IS DISTINCT FROM 0
     OR (v_impact ->> 'diamonds')::numeric IS DISTINCT FROM 0
     OR (v_impact ->> 'inventory_items')::bigint IS DISTINCT FROM 0
     OR (v_impact ->> 'running_tables')::int IS DISTINCT FROM 0
     OR (v_impact ->> 'active_tournaments')::int IS DISTINCT FROM 0
     OR NOT EXISTS (
       SELECT FROM public.ca_mint_ledger
        WHERE op_id = 'club-opening-grant:' || c.id AND holder_type = 'club' AND holder_id = c.id
          AND asset = 'chips' AND action = 'mint' AND amount = 100000
          AND balance_before = 0 AND balance_after = 100000) THEN
    RAISE EXCEPTION 'Fixture chips do not reconcile with its opening grant: bank %, retired %, %',
      v_treasury, v_retired, v_impact;
  END IF;

  v_saved := public.fn_ca_ledger_declaration_save(ARRAY[]::text[]);
  PERFORM public.fn_ca_declare_ledger('burn', 'chip_retirement', NULL, NULL,
    'cert-standalone-retire:' || c.id, NULL);
  UPDATE public.clubs SET chip_treasury = 0, updated_at = now()
   WHERE id = c.id AND chip_treasury = v_treasury;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fixture treasury changed';
  END IF;
  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  v_result := public.fn_retire_settled_club(c.id, c.name, p_reason);
  IF v_result ->> 'success' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Fixture retirement refused: %', v_result;
  END IF;
  PERFORM set_config('request.jwt.claims', COALESCE(v_prior_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_prior_sub, ''), true);
  RETURN v_result || jsonb_build_object('club_id', c.id,
    'treasury_retired', v_treasury, 'rake_and_fees_retired', v_retired);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_club_retirement_impact_core_20260906(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_retirement_impact_core_20260906(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_retire_standalone_fixture(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_retire_standalone_fixture(uuid, text) TO service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_retirement_impact_core_20260906(uuid)'::regprocedure))
     <> '24046032d3843a7b3eac5c07107da89e'
     OR md5(pg_get_functiondef('public.fn_ca_retire_standalone_fixture(uuid,text)'::regprocedure))
     <> '7914738fd0897cbb4a5779235600dd4a' THEN
    RAISE EXCEPTION 'installed: % %',
      md5(pg_get_functiondef('public.fn_club_retirement_impact_core_20260906(uuid)'::regprocedure)),
      md5(pg_get_functiondef('public.fn_ca_retire_standalone_fixture(uuid,text)'::regprocedure));
  END IF;
END $post$;

-- The certificate's own workflow reports to the operational inbox under its own
-- name; it belongs with the other certificates, in the release class.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 200, 'club-arena.standalone-club-certification', '%', '%', 'release',
       'warning', false, true, 'Production standalone club certification workflow alerts (20261231173108)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'club-arena.standalone-club-certification' AND alertname_pattern = '%'
      AND severity_pattern = '%');

-- Reads only: the owner of a club whose cash outs are all finished no longer
-- sees them as open. Undone either way.
-- @probe-for: public.fn_club_retirement_impact_core_20260906
-- @probe-for: public.fn_ca_retire_standalone_fixture
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_impact jsonb;
BEGIN
  IF public.fn_ca_retire_standalone_fixture(NULL, 'check availability')
     IS DISTINCT FROM '{"available": true, "cash_out": true}'::jsonb THEN
    RAISE EXCEPTION 'the availability answer is wrong';
  END IF;
  SELECT c.id, c.owner_id INTO v_club, v_owner FROM public.clubs c
   WHERE c.name ~ '^Cert (RH|HU) [0-9]{8}$' AND c.owner_id IS NOT NULL ORDER BY c.id LIMIT 1;
  v_owner := COALESCE(v_owner, gen_random_uuid());
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  BEGIN
    v_impact := public.fn_club_retirement_impact_core_20260906(COALESCE(v_club, gen_random_uuid()));
    IF v_impact ->> 'open_obligations' IS NULL THEN
      RAISE EXCEPTION 'the impact read answered nothing';
    END IF;
  EXCEPTION WHEN raise_exception THEN
    -- A database with no certification club answers exactly this.
    IF v_club IS NOT NULL OR SQLERRM <> 'Club not found' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
