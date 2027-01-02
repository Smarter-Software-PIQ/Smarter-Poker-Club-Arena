-- 20270102070559_the_owner_reads_club_health_in_one_place.sql
--
-- CLUB HEALTH IN ONE PLACE (owner order, January 2, 2027).
--
-- An owner opened the Cashier for the bank, Player Management for the wallets, Table
-- Management for the felt and the tournament list to see what never filled. This is the
-- part of Club Health nothing else answers: where the club's chips are, and how many of its
-- events did not fill. The rake comes from ca_club_financials, the check that everything
-- balances from fn_cashier_conservation_report and the Horse record from its own read, so
-- no figure is worked out twice. It writes nothing.
--
-- WHO IT ANSWERS: the owner and a co-owner in force (fn_club_bank_role), of a chip club, in
-- a union or not. Everybody else is refused in words and given no figure.
--
-- WHAT COUNTS
--   bank          the club bank now.
--   in_wallets    chips in its members' wallets, as Club Operations counts them
--                 (ca_club_operations_overview member_chips), without a Horse the bank lent itself.
--   at_tables     their stacks in cash games, at this club's tables and at its union's. A
--                 tournament stack is not chips.
--   with_horses   what Horses the bank has lent hold now, wallet and stack.
--   members       its roster, by the rule ca_club_members lists it, without a Horse the bank
--                 lent itself: he is a member for one visit and nobody the club gained.
--   members_seen  of those, the ones at a table now, or heard from in the last seven days.
--   events_due    events this club hosts whose start fell in the last seven days and that
--                 either started or did not fill.
--   events_short  of those, the ones cancelled at or after their start with fewer players
--                 than they need and never dealt. One cancelled before its start was called
--                 off by somebody, so it is neither.
--
-- @standalone-clubs: a club outside a union and a club inside one are answered the same way, each for its own members and its own events.
-- @live-proof: to_regprocedure('public.fn_club_health(uuid)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_club_health(uuid)', 'EXECUTE')
-- @live-proof: has_function_privilege('authenticated', 'public.fn_club_health(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_club_health(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_bank numeric;
  v_wallets numeric;
  v_tables numeric;
  v_horses numeric;
  v_members bigint;
  v_seen bigint;
  v_due bigint;
  v_short bigint;
BEGIN
  IF auth.uid() IS NULL OR COALESCE(public.fn_club_bank_role(p_club_id), '') NOT IN ('owner', 'co_owner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only The Owner Or A Co-Owner Can See This');
  END IF;
  SELECT COALESCE(c.chip_treasury, 0) INTO v_bank
    FROM public.clubs c WHERE c.id = p_club_id AND c.asset = 'chips';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'This Is Not A Chip Club');
  END IF;

  WITH lent AS MATERIALIZED (
    SELECT v.horse_id FROM smarter_private.club_horse_visits v
     WHERE v.club_id = p_club_id AND v.status = 'open'
  ), wallets AS (
    SELECT COALESCE(sum(m.chip_balance) FILTER (WHERE l.horse_id IS NULL
             AND COALESCE(m.status, 'active') NOT IN ('banned', 'suspended')), 0) AS players,
           COALESCE(sum(m.chip_balance) FILTER (WHERE l.horse_id IS NOT NULL), 0) AS horses
      FROM public.club_members m LEFT JOIN lent l ON l.horse_id = m.user_id
     WHERE m.club_id = p_club_id
  ), stacks AS (
    SELECT COALESCE(sum(s.stack) FILTER (WHERE l.horse_id IS NULL), 0) AS players,
           COALESCE(sum(s.stack) FILTER (WHERE l.horse_id IS NOT NULL), 0) AS horses
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
      LEFT JOIN lent l ON l.horse_id = s.user_id
     WHERE s.club_id = p_club_id AND s.left_at IS NULL AND s.user_id IS NOT NULL
  )
  SELECT w.players, k.players, w.horses + k.horses INTO v_wallets, v_tables, v_horses
    FROM wallets w CROSS JOIN stacks k;

  SELECT count(*), count(*) FILTER (WHERE r.seen)
    INTO v_members, v_seen
    FROM (
      SELECT bool_or(COALESCE(GREATEST(p.last_login, p.last_seen, m.last_active_at) >= now() - interval '7 days', false)
               OR EXISTS (SELECT 1 FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
                           WHERE s.user_id = m.user_id AND s.left_at IS NULL AND t.status IN ('waiting', 'running')
                             AND (s.club_id = p_club_id OR t.club_id = p_club_id))) AS seen
        FROM public.club_members m LEFT JOIN public.profiles p ON p.id = m.user_id
       WHERE m.club_id = p_club_id
         AND COALESCE(m.status, 'approved') IN ('active', 'approved')
         AND p.status IS DISTINCT FROM 'deleted' AND public.fn_ca_listed_player(m.user_id)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.club_horse_visits v
                          WHERE v.club_id = p_club_id AND v.horse_id = m.user_id AND v.status = 'open')
       GROUP BY m.user_id
    ) r;

  SELECT count(*) FILTER (WHERE e.started OR e.short), count(*) FILTER (WHERE e.short)
    INTO v_due, v_short
    FROM (
      SELECT t.started_at IS NOT NULL AS started,
             t.started_at IS NULL AND upper(t.status::text) = 'CANCELLED'
               AND r.settled_at >= t.start_time
               AND r.source_player_count < GREATEST(COALESCE(NULLIF(t.min_players, 0), 3), 2) AS short
        FROM public.tournaments t
        LEFT JOIN public.tournament_cancellation_receipts r ON r.tournament_id = t.id
       WHERE t.club_id = p_club_id
         AND t.start_time > now() - interval '7 days' AND t.start_time <= now()
    ) e;

  RETURN jsonb_build_object(
    'success', true, 'club_id', p_club_id, 'bank', v_bank, 'in_wallets', v_wallets,
    'at_tables', v_tables, 'with_horses', v_horses,
    'members', v_members, 'members_seen', v_seen, 'events_due', v_due, 'events_short', v_short);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_health(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_health(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_club_health
DO $probe$
DECLARE
  v_club uuid;
  v_sub text := gen_random_uuid()::text;
  v_answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  SELECT c.id, c.owner_id::text INTO v_club, v_sub FROM public.clubs c
   WHERE c.lifecycle_status = 'active' AND c.asset = 'chips'
   ORDER BY c.created_at DESC LIMIT 1;
  v_answer := public.fn_club_health(COALESCE(v_club, gen_random_uuid()));
  IF v_answer ->> 'success' IS DISTINCT FROM 'false' OR v_answer ? 'bank' THEN
    RAISE EXCEPTION 'somebody outside the club was answered %', v_answer;
  END IF;
  IF v_club IS NOT NULL AND v_sub IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_sub, true);
    v_answer := public.fn_club_health(v_club);
    IF v_answer ->> 'success' IS DISTINCT FROM 'true'
       OR (v_answer ->> 'members_seen')::bigint > (v_answer ->> 'members')::bigint
       OR (v_answer ->> 'events_short')::bigint > (v_answer ->> 'events_due')::bigint THEN
      RAISE EXCEPTION 'the owner was answered %', v_answer;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
