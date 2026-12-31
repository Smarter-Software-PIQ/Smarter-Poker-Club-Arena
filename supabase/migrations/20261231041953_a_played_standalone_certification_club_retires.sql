-- 20261231041953_a_played_standalone_certification_club_retires.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PLAYED STANDALONE CERTIFICATION CLUB RETIRES (2026-12-31)
--
-- The daily certificate now runs one standalone club from start to finish: a
-- cash game, a tournament its owner created, a cash out and the owner's
-- financial screen (scripts/ci/standalone-club-case.mjs). No installed door can
-- retire that club afterwards. fn_ca_retire_cash_fixture refuses any club with
-- a tournament entry, fn_ca_retire_heads_up_fixture accepts only the heads-up
-- board game, and the owner's own fn_retire_settled_club accepts only an
-- untouched 100,000 grant, while rake and entry fees have left this one.
--
-- This adds one service-only door for exactly that fixture. It replaces no
-- function and changes no table. It proves the club is the reserved fixture and
-- everyone in it a reserved identity with nothing left in a wallet, that every
-- finished event was created by the owner through the owner's own request and
-- paid out to a zero escrow, and that the bank plus every chip already retired
-- as rake and fees is the whole opening grant. Only then does it unwind the
-- unused welcome package (the installed private unwind) and hand the club to
-- fn_retire_settled_club, which keeps every record.
--
-- Regression: tests/unit/playedStandaloneClubRetirement.pg.test.ts on real
-- PostgreSQL.
--
-- @replaces-md5: public.fn_ca_retire_standalone_fixture(uuid,text)=none
-- @live-proof: to_regprocedure('public.fn_ca_retire_standalone_fixture(uuid,text)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.ca_money_rpc_registry(proname, status, notes) VALUES
  ('fn_ca_retire_standalone_fixture', 'system',
   'Service only. Retires the played standalone certification club: reserved owner and members, settled play, and the bank plus every retired chip equal to the opening grant.')
ON CONFLICT (proname) DO NOTHING;

CREATE FUNCTION public.fn_ca_retire_standalone_fixture(p_club_id uuid, p_reason text)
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
    RETURN jsonb_build_object('available', true);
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
     OR EXISTS (SELECT FROM public.agents WHERE club_id = c.id) THEN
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

COMMENT ON FUNCTION public.fn_ca_retire_standalone_fixture(uuid, text) IS
  '2026-12-31: service only. Retires the played standalone certification club once its bank plus every retired chip is the whole opening grant.';

REVOKE ALL ON FUNCTION public.fn_ca_retire_standalone_fixture(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_retire_standalone_fixture(uuid, text) TO service_role;

-- The certificate's own question, then a real club that is not the fixture,
-- which must be refused before anything is written. Undone either way.
-- @probe-for: public.fn_ca_retire_standalone_fixture
DO $probe$
DECLARE
  v_club uuid;
  v_refused boolean := false;
BEGIN
  IF public.fn_ca_retire_standalone_fixture(NULL, 'check availability') ->> 'available'
     IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'the availability answer is wrong';
  END IF;
  SELECT id INTO v_club FROM public.clubs
   WHERE lifecycle_status = 'retired' AND name ~ '^Cert HU [0-9]{8}$' ORDER BY id LIMIT 1;
  IF v_club IS NOT NULL AND NOT public.fn_platform_frozen() THEN
    BEGIN
      PERFORM public.fn_ca_retire_standalone_fixture(v_club, 'probe');
    EXCEPTION WHEN insufficient_privilege THEN
      v_refused := true;
    END;
    IF NOT v_refused THEN
      RAISE EXCEPTION 'another certification club was accepted';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
