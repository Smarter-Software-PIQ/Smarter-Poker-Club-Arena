-- 20270102135841_an_event_that_is_over_and_a_paid_cash_out_hold_nobody.sql
--
-- WHAT IS STILL OPEN HOLDS, NEVER WHAT IS ON RECORD (2027-01-02).
--
-- WHY. The certificate of the 7 AM cycle could not remove a player who had once had a cash out approved: the removal counted
-- the finished request as an open one. 'approved' is the last status a cash out has (completed_at is stamped with it), and
-- closing a club had met the same fault on December 31 (20261231173108) and been fixed alone. So every function that reads
-- cash outs or entries was read this time. The removal itself is fixed in 20270102132029, which already replaces it. Here:
--   1. fn_club_retirement_impact_core_20260906 counted a player's entry as open without asking whether its event is over. 46
--      entries of events cancelled in August still say registered or playing, so their club could never be closed.
--   2. union_owner_leaves_with_the_union read entries the same way, and would have left a union's owner inside a club.
--   3. get_club_financial_summary added every cash out ever paid to the ones waiting, and to the chips in circulation.
-- WHAT. An entry counts while its event is not completed or cancelled. A cash out counts while it is pending, or approved
-- without its completion. Nothing else in the three bodies changes. No chip moves and no row is written by installing it.
-- @standalone-clubs: the same for every club, in a union or not.
-- @replaces-md5: public.fn_club_retirement_impact_core_20260906(uuid)=24046032d3843a7b3eac5c07107da89e
-- @replaces-md5: smarter_private.union_owner_leaves_with_the_union()=6dff7b608f10855c2cc1802127d90cbf
-- @replaces-md5: public.get_club_financial_summary(uuid)=7cd55617a46cef5b50087a92bcc3d755
-- @live-proof: md5(pg_get_functiondef('public.fn_club_retirement_impact_core_20260906(uuid)'::regprocedure)) = 'e3a96d3a232ffe5356081e2f57d50e2d'
-- @live-proof: md5(pg_get_functiondef('smarter_private.union_owner_leaves_with_the_union()'::regprocedure)) = '3009579db1fd95c96eab7737d9dce798'
-- @live-proof: md5(pg_get_functiondef('public.get_club_financial_summary(uuid)'::regprocedure)) = '6b2dcdbc9e8f23b5e5b47d6c0df95afb'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_club_retirement_impact_core_20260906(uuid)', '24046032d3843a7b3eac5c07107da89e'),
    ('smarter_private.union_owner_leaves_with_the_union()', '6dff7b608f10855c2cc1802127d90cbf'),
    ('public.get_club_financial_summary(uuid)', '7cd55617a46cef5b50087a92bcc3d755')) x(sig, was)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.was THEN
      RAISE EXCEPTION 'FENCE_PREIMAGE_MISMATCH: %', r.sig;
    END IF;
  END LOOP;
END
$before$;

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
          AND lower(coalesce(tp.status::text, '')) IN ('registered', 'playing')
          -- An entry of an event that is over is a record, whatever its row still says.
          AND lower(coalesce(tr.status::text, '')) NOT IN ('completed', 'cancelled', 'canceled'))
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

CREATE OR REPLACE FUNCTION smarter_private.union_owner_leaves_with_the_union()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_owner uuid;
  v_row public.club_members%ROWTYPE;
  v_previous text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
    RETURN NULL;
  END IF;

  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = OLD.union_id;
  IF v_owner IS NULL
     -- The club itself is being deleted, or it is his own club.
     OR NOT EXISTS (SELECT 1 FROM public.clubs c
                     WHERE c.id = OLD.club_id AND c.owner_id IS DISTINCT FROM v_owner)
     -- Still in a union he owns.
     OR EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
                 WHERE uc.club_id = OLD.club_id AND u.owner_id = v_owner) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner
   FOR UPDATE;
  IF NOT FOUND
     OR v_row.membership_lifecycle_status <> 'active'
     OR COALESCE(v_row.status, 'active') NOT IN ('active', 'approved')
     OR v_row.role IS DISTINCT FROM 'player'
     -- A member before the club ever entered the union: his own choice.
     OR v_row.joined_at IS NULL OR OLD.joined_at IS NULL OR v_row.joined_at < OLD.joined_at
     OR abs(COALESCE(v_row.chip_balance, 0)) + abs(COALESCE(v_row.promo_balance, 0))
        + abs(COALESCE(v_row.held_chips, 0)) + abs(COALESCE(v_row.locked_chips, 0))
        + abs(COALESCE(v_row.credit_used, 0)) + abs(COALESCE(v_row.diamonds, 0)) <> 0
     OR EXISTS (SELECT 1 FROM public.agents a
                 WHERE a.club_id = OLD.club_id AND a.user_id = v_owner)
     OR EXISTS (SELECT 1 FROM public.club_members d
                 WHERE d.club_id = OLD.club_id AND d.membership_lifecycle_status = 'active'
                   AND (d.agent_id = v_owner OR d.parent_agent_id = v_owner))
     OR EXISTS (SELECT 1 FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                 WHERE t.club_id = OLD.club_id AND ts.user_id = v_owner AND ts.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                  JOIN public.tournaments tr ON tr.id = tp.tournament_id
                 WHERE tr.club_id = OLD.club_id AND tp.user_id = v_owner
                   AND lower(COALESCE(tp.status::text, '')) IN ('registered', 'playing')
                   -- An entry of an event that is over is a record, whatever its row still says.
                   AND lower(COALESCE(tr.status::text, '')) NOT IN ('completed', 'cancelled', 'canceled')) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state, reason
  ) VALUES (
    COALESCE(auth.uid(), v_owner), 'system', 'depart_club_member', 'membership', v_owner, OLD.club_id,
    jsonb_build_object('role', v_row.role, 'status', v_row.status, 'membership_lifecycle_status', 'active'),
    jsonb_build_object('departed', true, 'membership_lifecycle_status', 'departed'),
    'The Club Left The Union, So The Union Owner''s Membership Ended'
  );

  PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
  UPDATE public.club_members cm
     SET status = 'suspended',
         is_active = false,
         membership_lifecycle_status = 'departed',
         departed_at = clock_timestamp(),
         departed_by = v_owner,
         departure_reason = 'The Club Left The Union',
         updated_at = clock_timestamp()
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner;
  PERFORM set_config('app.club_membership_lifecycle_write', v_previous, true);
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_club_financial_summary(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_club RECORD; v_total_member_chips NUMERIC; v_total_agent_balances NUMERIC;
  v_pending_cashouts NUMERIC; v_agent_count INTEGER; v_player_count INTEGER;
BEGIN
  SELECT * INTO v_club FROM clubs WHERE id = p_club_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Club not found'); END IF;
  SELECT COALESCE(SUM(chip_balance), 0) INTO v_total_member_chips FROM club_members WHERE club_id = p_club_id;
  SELECT COALESCE(SUM(business_balance), 0) INTO v_total_agent_balances FROM agents WHERE club_id = p_club_id AND status = 'active';
  SELECT COALESCE(SUM(amount), 0) INTO v_pending_cashouts FROM cashout_requests WHERE club_id = p_club_id
     -- An approved cash out is finished: its chips moved when it was approved.
     AND (status IN ('pending', 'cancelling', 'completing') OR (status = 'approved' AND completed_at IS NULL));
  SELECT COUNT(*) INTO v_agent_count FROM agents WHERE club_id = p_club_id AND status = 'active';
  SELECT COUNT(*) INTO v_player_count FROM club_members WHERE club_id = p_club_id AND role = 'player';
  RETURN jsonb_build_object('success', true, 'treasury', COALESCE(v_club.chip_treasury, 0), 'promo_balance', COALESCE(v_club.promo_balance, 0), 'total_rake', COALESCE(v_club.total_rake, 0), 'total_member_chips', v_total_member_chips, 'total_agent_balances', v_total_agent_balances, 'pending_cashouts', v_pending_cashouts, 'agent_count', v_agent_count, 'player_count', v_player_count, 'chips_in_circulation', v_total_member_chips + v_pending_cashouts);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_retirement_impact_core_20260906(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_retirement_impact_core_20260906(uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.union_owner_leaves_with_the_union() FROM PUBLIC, anon, authenticated, service_role;
-- It reads what its caller may read. Nobody signed out has a club to ask about.
REVOKE ALL ON FUNCTION public.get_club_financial_summary(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_club_financial_summary(uuid) TO authenticated, service_role;

-- Each runs once before this commits, for a club that does not exist. Whole cases run on real PostgreSQL in
-- tests/unit/whatIsOverHoldsNobody.pg.test.ts.
-- @probe-for: public.fn_club_retirement_impact_core_20260906
-- @probe-for: public.get_club_financial_summary
-- @probe-for: smarter_private.union_owner_leaves_with_the_union
DO $probe$
DECLARE v_said text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  BEGIN PERFORM public.fn_club_retirement_impact_core_20260906(gen_random_uuid());
  EXCEPTION WHEN raise_exception THEN v_said := SQLERRM; END;
  IF v_said IS DISTINCT FROM 'Club not found' THEN RAISE EXCEPTION 'the impact of a club that does not exist: %', v_said; END IF;
  IF public.get_club_financial_summary(gen_random_uuid()) ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a summary of nothing'; END IF;
  -- A trigger body: the proof is that it is wired where it was.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgfoid = 'smarter_private.union_owner_leaves_with_the_union()'::regprocedure AND t.tgenabled <> 'D') THEN
    RAISE EXCEPTION 'union_owner_leaves_with_the_union is not wired'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
