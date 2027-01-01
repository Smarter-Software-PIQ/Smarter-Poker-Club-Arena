-- 20270101042049_a_club_crosses_a_union_with_its_week_whole.sql
--
-- A CLUB CROSSES A UNION WITH ITS WEEK WHOLE (2026-12-31)
--
-- Joining and leaving a union were walked end to end for the first time, on a
-- private PostgreSQL with production's own bodies. No club has ever left Midway.
-- Chips were always conserved. These were wrong:
--
-- LEAVING
--   1. A club that had ever run an event under the union's name could not be
--      removed. The removal took the union off its finished games too, and a
--      finished tournament with entrants refuses that (72 and 142 of them for two
--      member clubs). Finished games now keep the union they were played in.
--   2. "Unsettled Rake This Period" was always zero. It read the union's wallet,
--      whose credits name the union's own club. It now reads the club's earnings.
--   3. Force went through with players still in union games or the week still open.
--      The earning contract then refuses each of their hands, and the rakeback book
--      refuses a week recorded under two books
--      (multiple_recorded_coordinators_require_split_period), so the WHOLE union's
--      Monday close stops. Force now covers agent credit only.
--   4. The union's club count was taken down twice.
--   5. The club's jackpot pool stayed retired: no jackpot on any screen, and its
--      Mini Jackpot switch failed on the pool's unique key.
--   6. "Spins" stayed on with no Spins pool behind it.
--   7. The club's own weekly book would have opened an empty second close for every
--      week the union had already closed.
--
-- JOINING
--   8. A club with a must-move or Lightning game was refused: the join closed the
--      game's tables and left the game on. The owner's rule is that every club game
--      stops first (2026-10-22). The join now switches it off.
--   9. A club that had taken rake of its own this week was let in, which makes the
--      same two-book week as 3. It now joins once the week has turned.
--  10. A club that left and joined again kept the union's owner when it left a
--      second time: his membership came back with its first date, and read as his
--      own from before the union.
--
-- MONEY. Nothing here moves a chip. No rate, rake, rakeback, pool or wallet rule
-- changes, and no existing row is changed by installing it. When a club leaves, its
-- empty jackpot row becomes active again and club_settlement_floor names the first
-- week its own book closes; a week of its own that is still open is never skipped.
--
-- Regression: tests/unit/aClubCrossesAUnionWhole.pg.test.ts.
--
-- @replaces-md5: public.fn_ca_union_join_removes_club_games()=854e044e7726e9009b5115254bfce9e2
-- @replaces-md5: public.fn_enforce_club_enters_union_empty()=65a9db0989537c0a56ca6818fbbc79ee
-- @replaces-md5: public.fn_spin_pool_follows_union_membership()=e75fb18ad642da209188ab5347b9fa82
-- @replaces-md5: public.fn_union_expel_club(uuid,uuid,text,boolean)=424eb8cbf35e820bbc548675f2c1887e
-- @replaces-md5: public.fn_union_club_exit_blockers(uuid,uuid)=f009f3e11197ce47b839611e59817e53
-- @replaces-md5: public.fn_union_owner_holds_membership(uuid,uuid)=95bb3c776be5cb6bd29df85af15669c8
-- @live-proof: position('can_force' in pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) > 0 AND to_regprocedure('smarter_private.club_stands_alone_again(uuid)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_union_join_removes_club_games()'::regprocedure)) <> '854e044e7726e9009b5115254bfce9e2' THEN
    RAISE EXCEPTION 'fn_ca_union_join_removes_club_games is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure)) <> '65a9db0989537c0a56ca6818fbbc79ee' THEN
    RAISE EXCEPTION 'fn_enforce_club_enters_union_empty is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_pool_follows_union_membership()'::regprocedure)) <> 'e75fb18ad642da209188ab5347b9fa82' THEN
    RAISE EXCEPTION 'fn_spin_pool_follows_union_membership is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) <> '424eb8cbf35e820bbc548675f2c1887e' THEN
    RAISE EXCEPTION 'fn_union_expel_club is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_club_exit_blockers(uuid,uuid)'::regprocedure)) <> 'f009f3e11197ce47b839611e59817e53' THEN
    RAISE EXCEPTION 'fn_union_club_exit_blockers is not the reviewed definition';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_owner_holds_membership(uuid,uuid)'::regprocedure)) <> '95bb3c776be5cb6bd29df85af15669c8' THEN
    RAISE EXCEPTION 'fn_union_owner_holds_membership is not the reviewed definition';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION smarter_private.club_rake_recorded(
  p_club uuid, p_union uuid, p_from timestamptz, p_to timestamptz)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_union IS NULL THEN
    RETURN EXISTS (SELECT 1 FROM public.accounting_cash_rake_sources s
                    WHERE s.club_id = p_club AND s.coordinator_union_id IS NULL
                      AND s.earned_at >= p_from AND s.earned_at < p_to)
        OR EXISTS (WITH w AS MATERIALIZED (
                     SELECT r.source_id FROM public.accounting_tournament_recognized_sources r
                      WHERE r.recognized_at >= p_from AND r.recognized_at < p_to AND r.disposition = 'earned')
                   SELECT 1 FROM w JOIN public.accounting_tournament_fee_sources s ON s.id = w.source_id
                    WHERE s.club_id = p_club AND s.coordinator_union_id IS NULL);
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.accounting_cash_rake_sources s
                  WHERE s.club_id = p_club AND s.coordinator_union_id = p_union
                    AND s.earned_at >= p_from AND s.earned_at < p_to)
      OR EXISTS (WITH w AS MATERIALIZED (
                   SELECT r.source_id FROM public.accounting_tournament_recognized_sources r
                    WHERE r.recognized_at >= p_from AND r.recognized_at < p_to AND r.disposition = 'earned')
                 SELECT 1 FROM w JOIN public.accounting_tournament_fee_sources s ON s.id = w.source_id
                  WHERE s.club_id = p_club AND s.coordinator_union_id = p_union);
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.club_stands_alone_again(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_week timestamptz := public.fn_union_week_start(now());
  v_floor timestamptz;
  v_owed_from timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club) THEN
    RETURN;
  END IF;

  -- Its jackpot pool was retired when it joined. A club keeps one pool row for
  -- life, and every screen and switch reads the active one, so the same row is
  -- opened again at the balance it has. merged_into_pool_id is history the
  -- jackpot's conservation check reads, and is left.
  UPDATE public.bbj_pools SET status = 'active', updated_at = now()
   WHERE club_id = p_club AND union_id IS NULL AND status <> 'active';

  -- While it was a member this flag followed the union's Spins. On its own it says
  -- whether its own Spins are on.
  UPDATE public.clubs c SET spins_enabled = false, spins_preseed_amount = 0, updated_at = now()
   WHERE c.id = p_club AND c.spins_enabled
     AND NOT EXISTS (SELECT 1 FROM public.spin_bonus_pools p WHERE p.club_id = c.id AND p.is_active);

  -- THE UNION CLOSED THE WEEKS IT WAS A MEMBER. A standalone book starts at its
  -- last standalone week, or at the oldest unpaid rakeback, and walks forward, so
  -- without this it would open an empty second book for every union week. It starts
  -- at the week it left in, unless it still has a week of its own from before the
  -- union to close: those are never skipped.
  SELECT f.earliest_period_start INTO v_floor FROM public.club_settlement_floor f WHERE f.club_id = p_club;
  SELECT GREATEST(COALESCE(v_floor, '-infinity'), COALESCE(max(q.period_end), '-infinity')) INTO v_owed_from
    FROM public.union_accounting_runs q WHERE q.standalone_club_id = p_club AND q.status = 'complete';
  IF (v_floor IS NULL OR v_floor < v_week)
     AND NOT EXISTS (SELECT 1 FROM public.union_accounting_runs q
                      WHERE q.standalone_club_id = p_club AND q.status <> 'complete'
                        AND q.period_start >= COALESCE(v_floor, '-infinity') AND q.period_start < v_week)
     AND NOT smarter_private.club_rake_recorded(p_club, NULL, v_owed_from, v_week) THEN
    BEGIN
      INSERT INTO public.club_settlement_floor (club_id, earliest_period_start, reason)
      VALUES (p_club, v_week, 'The club left its union this week. The union closed every week before it.')
      ON CONFLICT (club_id) DO UPDATE
        SET earliest_period_start = EXCLUDED.earliest_period_start,
            reason = EXCLUDED.reason || ' Before: ' || club_settlement_floor.reason;
    EXCEPTION WHEN check_violation THEN
      -- fn_settlement_floor_refuses_owed_agent_commission: an agent is still owed
      -- for a skipped week. He is paid first; the empty books are only untidy.
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES ('warning', 'club_stands_alone_again',
              'A club left its union with agent commission still unsettled',
              jsonb_build_object('club_id', p_club, 'error', SQLERRM));
    END;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_union_join_removes_club_games()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blocking integer;
  v_tables jsonb;
  r record;
BEGIN
  IF NEW.club_id IS NULL OR NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
     AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id THEN
    RETURN NEW;
  END IF;

  -- Club events that cannot be removed without moving players' money.
  SELECT count(*) INTO v_blocking
    FROM public.tournaments t
   WHERE (t.club_id = NEW.club_id
          OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
     AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     AND (upper(coalesce(t.status, '')) IN ('RUNNING','STARTING','PAUSED','FINAL_TABLE','BREAK')
          OR EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id));
  IF v_blocking > 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club still has tournaments with players and cannot join a union yet.',
      DETAIL  = format('%s club tournament(s) are running or have entrants.', v_blocking),
      HINT    = 'Every club cash game and tournament is removed before a club joins a union. Let them finish or cancel them first.';
  END IF;

  UPDATE public.tournament_schedules
     SET active = false
   WHERE club_id = NEW.club_id AND active;

  -- Every not-started club event goes through the one cancellation authority,
  -- which writes the immutable receipt (none of these has an entrant).
  FOR r IN
    SELECT t.id FROM public.tournaments t
     WHERE (t.club_id = NEW.club_id
            OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
       AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     ORDER BY t.id
  LOOP
    BEGIN
      PERFORM set_config('app.managed_game_lifecycle', 'on', true);
      PERFORM public.atomic_cancel_tournament(r.id, NULL);
      PERFORM set_config('app.managed_game_lifecycle', '', true);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = 'check_violation',
        MESSAGE = 'A club tournament could not be removed, so the club cannot join a union yet.',
        DETAIL  = format('tournament %s: %s', r.id, SQLERRM),
        HINT    = 'Every club cash game and tournament is removed before a club joins a union. Cancel it first.';
    END;
  END LOOP;

  -- A must-move or Lightning game is a row of its own, and it opens a new table
  -- whenever it has none. Its tables used to be closed below while it stayed
  -- switched on, and the join was then refused for it. It is switched off first,
  -- as closing its last table by hand does.
  IF EXISTS (SELECT 1 FROM public.lightning_pool_session s
               JOIN public.cash_games g ON g.id = s.cluster_id
              WHERE g.club_id = NEW.club_id AND s.exited_at IS NULL) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club still has players in a Lightning game and cannot join a union yet.',
      HINT    = 'Let them leave the game first.';
  END IF;
  UPDATE public.cash_games
     SET enabled = false, state = 'dormant', closed_at = now(), updated_at = now()
   WHERE club_id = NEW.club_id AND (enabled OR state <> 'dormant');

  -- Closing tables marks them deleted: the sanctioned managed-game lifecycle
  -- door (fn_guard_managed_game_lifecycle), open for this step only.
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  v_tables := public.fn_union_close_club_tables_for_join(NEW.club_id);
  IF NOT coalesce((v_tables->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'Club cash games could not be closed before the union join: %', v_tables
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);

  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- Match the mint's row lock before checking the balances the union receives.
  -- @lifecycle-exclusive-lock: nothing may reach the club's balances between this check and the join.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;

  -- ONE WEEK, ONE BOOK. The rakeback book holds one row per player per week and
  -- refuses a week whose rake was recorded under two books, and that refusal stops
  -- the union's whole close. A club that took rake on its own this week joins
  -- once the week has turned.
  IF smarter_private.club_rake_recorded(NEW.club_id, NULL, public.fn_union_week_start(now()), 'infinity') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club has taken rake of its own this week and cannot join a union until the week turns.',
      HINT    = 'The accounting week turns Monday at 12:00 AM Pacific. Join after that, before the club deals a raked game.';
  END IF;

  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This club still holds chips and cannot join a union yet.',
    DETAIL  = format(
      'treasury %s, club promo %s, member wallets %s across %s members, horse bankrolls %s across %s horses, agent wallets %s across %s agents, %s on the felt in %s open seats, BBJ pool %s. Total %s.',
      b->>'club_treasury', b->>'club_promo',
      b->>'member_wallets', b->>'member_count',
      b->>'horse_wallets', b->>'horse_count',
      b->>'agent_wallets', b->>'agent_count',
      b->>'chips_on_felt', b->>'open_seats',
      b->>'bbj_pool', b->>'total'),
    HINT    = 'Cash your players and agents down to zero, close the tables and empty the treasury first. Once the club is in the union, the union funds it.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_pool_follows_union_membership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.union_id IS NOT NULL AND OLD.union_id IS DISTINCT FROM NEW.union_id THEN
    PERFORM public.fn_close_club_wallets_on_union_join(NEW.id, NEW.union_id);
  ELSIF NEW.union_id IS NULL AND OLD.union_id IS NOT NULL AND OLD.union_id <> NEW.id THEN
    PERFORM smarter_private.club_stands_alone_again(NEW.id);
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_expel_club(p_union_id uuid, p_club_id uuid, p_reason text DEFAULT NULL::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_blockers jsonb; v_is_member boolean;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_is_union_overseer(p_union_id, auth.uid()) AND NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;

  PERFORM 1 FROM union_clubs WHERE union_id = p_union_id AND club_id = p_club_id FOR UPDATE;
  v_is_member := FOUND;
  IF NOT v_is_member THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_in_union');
  END IF;

  v_blockers := public.fn_union_club_exit_blockers(p_union_id, p_club_id);

  IF NOT (v_blockers->>'clear_to_exit')::boolean AND NOT p_force THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_quiet',
                              'blockers', v_blockers,
                              'hint', 'settle and empty the club, or call with p_force => true');
  END IF;

  -- FORCE SETTLES NOTHING, SO IT CANNOT OVERRIDE WHAT WOULD BE LEFT UNSETTLED.
  -- A player still in a union game has chips there, and every later hand of his is
  -- refused by the earning contract, because his club is no longer in the union. An
  -- open week is refused by the rakeback book as soon as the club rakes on its own.
  -- Either one stops the whole union's Monday close. Agent credit is between the
  -- club and its agents and goes with the club, so force still covers it.
  IF NOT (v_blockers->>'can_force')::boolean THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_week_open',
                              'blockers', v_blockers,
                              'hint', 'the club leaves once its players are out of union games and its last union week is closed');
  END IF;

  DELETE FROM union_clubs WHERE union_id = p_union_id AND club_id = p_club_id;
  UPDATE clubs SET union_id = NULL, updated_at = now()
   WHERE id = p_club_id AND union_id = p_union_id;

  -- The club stops hosting union games. A finished game keeps the union it was
  -- played in: that is its history, and a tournament with entrants refuses the
  -- change, which refused the whole removal.
  UPDATE tables SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club_id AND union_id = p_union_id
     AND lower(COALESCE(status, '')) NOT IN ('closed', 'deleted', 'completed', 'cancelled', 'finished');
  UPDATE tournaments SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club_id AND union_id = p_union_id
     AND upper(COALESCE(status, '')) NOT IN ('COMPLETED', 'COMPLETING', 'CANCELLED', 'CANCELED', 'FAILED');

  -- unions.club_count is counted again by trg_recompute_union_level_on_club_change
  -- when the membership row goes. Taking one off here as well left it one short.

  INSERT INTO audit_trail (actor_id, actor_role, action, target_type, target_id, reason)
  VALUES (auth.uid(), 'union_owner', 'expel_club_from_union', 'club', p_club_id,
          COALESCE(p_reason,'no reason given')
            || CASE WHEN p_force THEN ' [FORCED over blockers: ' || v_blockers::text || ']' ELSE '' END);

  INSERT INTO financial_alerts (severity, source, message, context)
  VALUES (CASE WHEN p_force THEN 'critical' ELSE 'warning' END,
          'fn_union_expel_club',
          'Club removed from union' || CASE WHEN p_force THEN ' (FORCED)' ELSE '' END,
          jsonb_build_object('union_id', p_union_id, 'club_id', p_club_id,
                             'reason', p_reason, 'blockers', v_blockers));

  RETURN jsonb_build_object('success', true, 'club_id', p_club_id,
                            'forced', p_force, 'blockers_at_exit', v_blockers);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_union_club_exit_blockers(p_union_id uuid, p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_seated bigint; v_entries bigint; v_unsettled numeric; v_credit numeric;
  v_week timestamptz := public.fn_union_week_start(now());
  v_raked boolean; v_last_open boolean;
BEGIN
  IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR ( NOT public.fn_is_union_overseer(p_union_id, auth.uid()))) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  SELECT count(*) INTO v_seated
    FROM table_seats ts JOIN tables t ON t.id = ts.table_id
   WHERE ts.left_at IS NULL AND ts.club_id = p_club_id AND t.union_id = p_union_id;

  SELECT count(*) INTO v_entries
    FROM tournament_players tp JOIN tournaments t ON t.id = tp.tournament_id
   WHERE tp.club_id = p_club_id AND t.union_id = p_union_id
     AND upper(COALESCE(t.status, '')) NOT IN ('COMPLETED','CANCELLED','CANCELED','FAILED');

  -- THE CLUB'S RAKE IS ON ITS OWN EARNING ROWS. This read the union's rake
  -- wallet, whose credits name the union's own club (7,657 of 7,657 in six hours
  -- on 2026-12-31), so it answered zero for every member club. The amount is for
  -- the screen and stops at 20,000 rows; whether there is any is exact.
  v_raked := smarter_private.club_rake_recorded(p_club_id, p_union_id, v_week, 'infinity');
  IF v_raked THEN
    SELECT COALESCE(SUM(x.rake_credit), 0) INTO v_unsettled FROM (
      SELECT s.rake_credit FROM accounting_cash_rake_sources s
       WHERE s.club_id = p_club_id AND s.coordinator_union_id = p_union_id AND s.earned_at >= v_week
       LIMIT 20000) x;
  ELSE
    v_unsettled := 0;
  END IF;

  -- The last union week has to be closed while the club is still on the roster
  -- its statements and settled periods are written from.
  v_last_open := EXISTS (SELECT 1 FROM union_clubs uc
                          WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
                            AND COALESCE(uc.joined_at, '-infinity') < v_week)
             AND EXISTS (SELECT 1 FROM union_accounting_runs q WHERE q.union_id = p_union_id)
             AND NOT EXISTS (SELECT 1 FROM union_accounting_runs q
                              WHERE q.union_id = p_union_id AND q.period_end = v_week AND q.status = 'complete');

  SELECT COALESCE(SUM(credit_used),0) INTO v_credit
    FROM agents WHERE club_id = p_club_id AND status = 'active';

  RETURN jsonb_build_object(
    'players_seated_in_union_games', v_seated,
    'live_tournament_entries', v_entries,
    'unsettled_rake_this_period', round(v_unsettled,2),
    'agent_credit_outstanding', round(v_credit,2),
    'rake_recorded_this_week', v_raked,
    'last_week_not_closed', v_last_open,
    'can_force', (v_seated = 0 AND v_entries = 0 AND NOT v_raked AND NOT v_last_open),
    'clear_to_exit', (v_seated = 0 AND v_entries = 0 AND NOT v_raked AND NOT v_last_open AND v_credit = 0)
  );
END $function$;

CREATE OR REPLACE FUNCTION public.fn_union_owner_holds_membership(p_union_id uuid, p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_owner uuid;
  v_is_union boolean;
  v_asset text;
  v_row public.club_members%ROWTYPE;
  v_exists boolean;
  v_prev_source text := COALESCE(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
  v_result text;
BEGIN
  -- Serialize a join with ownership transfer before choosing the owner.
  -- Without this row lock, a transfer can miss an uncommitted club link and
  -- the join can still insert the previous owner's membership afterward.
  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = p_union_id FOR SHARE;
  IF v_owner IS NULL THEN
    RETURN 'no_owner';
  END IF;

  SELECT COALESCE(c.is_union, false), c.asset INTO v_is_union, v_asset
    FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND OR v_is_union OR p_club_id = p_union_id OR v_asset = 'diamonds' THEN
    RETURN 'not_a_member_club';
  END IF;

  -- The cap's own lock, then the row: the same order as Join A Club.
  PERFORM public.fn_club_membership_lock(v_owner);
  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_owner
   FOR UPDATE;
  v_exists := FOUND;

  IF v_exists THEN
    IF v_row.membership_lifecycle_status = 'active'
       AND COALESCE(v_row.status, 'active') IN ('active', 'approved')
       AND COALESCE(v_row.is_active, true) THEN
      RETURN 'kept';
    END IF;
    IF v_row.membership_lifecycle_status = 'active' AND v_row.status = 'banned' THEN
      RAISE EXCEPTION 'UNION_OWNER_BANNED_IN_CLUB: The Union Owner Is Banned In This Club, So It Cannot Join The Union'
        USING ERRCODE = 'check_violation',
              HINT = 'The club unbans the union owner first; a ban is never lifted silently.';
    END IF;
    IF v_row.membership_lifecycle_status = 'active' AND v_row.status = 'suspended' THEN
      RAISE EXCEPTION 'UNION_OWNER_SUSPENDED_IN_CLUB: The Union Owner Is Suspended In This Club, So It Cannot Join The Union'
        USING ERRCODE = 'check_violation',
              HINT = 'The club reinstates the union owner first; a suspension is never lifted silently.';
    END IF;
  END IF;

  PERFORM set_config('app.club_membership_source', 'union_owner_membership', true);
  PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
  BEGIN
    IF v_exists THEN
      -- Pending, inactive or departed: activated, role kept, exactly as the
      -- ordinary rejoin (fn_join_club) keeps it.
      UPDATE public.club_members cm
         SET membership_lifecycle_status = 'active',
             status = 'active',
             is_active = true,
             departed_at = NULL,
             departed_by = NULL,
             departure_reason = NULL,
             -- A departed membership the union brings back starts with the union,
             -- so it ends with it. Keeping the old date made it read as his own
             -- from before, and he was left inside when the club left again.
             joined_at = CASE WHEN cm.membership_lifecycle_status = 'departed'
                              THEN clock_timestamp() ELSE cm.joined_at END,
             updated_at = clock_timestamp()
       WHERE cm.club_id = p_club_id
         AND cm.user_id = v_owner;
      v_result := 'activated';
    ELSE
      INSERT INTO public.club_members (club_id, user_id, role, status, is_active, chip_balance)
      VALUES (p_club_id, v_owner, 'player', 'active', true, 0);
      v_result := 'inserted';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.club_membership_source', v_prev_source, true);
    PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
    RAISE;
  END;
  PERFORM set_config('app.club_membership_source', v_prev_source, true);
  PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
  RETURN v_result;
END;
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_union_join_removes_club_games()'::regprocedure)) <> 'd32e1e7207add8feae96cfc59810a04c' THEN
    RAISE EXCEPTION 'installed fn_ca_union_join_removes_club_games: %', md5(pg_get_functiondef('public.fn_ca_union_join_removes_club_games()'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure)) <> 'e9364155aefe5105d8e2ac9bcfecdd9b' THEN
    RAISE EXCEPTION 'installed fn_enforce_club_enters_union_empty: %', md5(pg_get_functiondef('public.fn_enforce_club_enters_union_empty()'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_pool_follows_union_membership()'::regprocedure)) <> 'd69cbd14c8bdfdd4275e7713ca35f977' THEN
    RAISE EXCEPTION 'installed fn_spin_pool_follows_union_membership: %', md5(pg_get_functiondef('public.fn_spin_pool_follows_union_membership()'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure)) <> 'a10aacc32a59a2f8b7f67e0022ac90fb' THEN
    RAISE EXCEPTION 'installed fn_union_expel_club: %', md5(pg_get_functiondef('public.fn_union_expel_club(uuid,uuid,text,boolean)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_club_exit_blockers(uuid,uuid)'::regprocedure)) <> '5be5480d4d20f5fb4f349e2d7597c5fe' THEN
    RAISE EXCEPTION 'installed fn_union_club_exit_blockers: %', md5(pg_get_functiondef('public.fn_union_club_exit_blockers(uuid,uuid)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_owner_holds_membership(uuid,uuid)'::regprocedure)) <> 'dc04eaab3bdb9430e8ca2ba6cdbdd163' THEN
    RAISE EXCEPTION 'installed fn_union_owner_holds_membership: %', md5(pg_get_functiondef('public.fn_union_owner_holds_membership(uuid,uuid)'::regprocedure));
  END IF;
END $post$;

REVOKE ALL ON FUNCTION public.fn_ca_union_join_removes_club_games() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_union_join_removes_club_games() TO service_role;
REVOKE ALL ON FUNCTION public.fn_enforce_club_enters_union_empty() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_enforce_club_enters_union_empty() TO service_role;
REVOKE ALL ON FUNCTION public.fn_spin_pool_follows_union_membership() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_pool_follows_union_membership() TO service_role;
REVOKE ALL ON FUNCTION public.fn_union_expel_club(uuid,uuid,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_expel_club(uuid,uuid,text,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_union_club_exit_blockers(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_club_exit_blockers(uuid,uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_union_owner_holds_membership(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_owner_holds_membership(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.club_rake_recorded(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.club_stands_alone_again(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Reads only: a stranger is refused, and a club nobody has heard of has no rake,
-- no membership to make and nothing to open again.
-- @probe-for: public.fn_union_expel_club
-- @probe-for: public.fn_union_club_exit_blockers
-- @probe-for: public.fn_union_owner_holds_membership
-- @probe-for: smarter_private.club_rake_recorded
-- @probe-for: smarter_private.club_stands_alone_again
DO $probe$
DECLARE v_refused integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM public.fn_union_club_exit_blockers(gen_random_uuid(), gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN v_refused := v_refused + 1;
  END;
  BEGIN
    PERFORM public.fn_union_expel_club(gen_random_uuid(), gen_random_uuid(), NULL, true);
  EXCEPTION WHEN OTHERS THEN v_refused := v_refused + 1;
  END;
  PERFORM smarter_private.club_stands_alone_again(gen_random_uuid());
  IF v_refused <> 2
     OR public.fn_union_owner_holds_membership(gen_random_uuid(), gen_random_uuid()) <> 'no_owner'
     OR smarter_private.club_rake_recorded(gen_random_uuid(), NULL, now(), 'infinity')
     OR smarter_private.club_rake_recorded(gen_random_uuid(), gen_random_uuid(), now(), 'infinity') THEN
    RAISE EXCEPTION 'a union crossing is judged wrongly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
