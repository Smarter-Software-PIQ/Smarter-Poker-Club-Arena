-- @install-window: daily-maintenance
-- A Spins pool that waits comes home when its last game ends.
--
-- WHY. Turning Spins off in a club in no union returns the pool at once, unless somebody is playing a
-- Spin (20270101082220). The page shows no switch once Spins are off, so nobody could ask again and
-- the pool would wait for good.
-- WHAT. When a Spin ends, at commit, after the game's own money has landed: if Spins are off in its
-- club, the club is in no union and its pool still holds chips, the pool is returned. The last of
-- two Spins that end together returns it. A return that fails, or that the ledger check refuses, is
-- undone by itself: a player's finished game is never undone for the club's own money. The owner gets
-- a notice and the staff a critical alert, in place of a log line nobody reads.
-- Two sessions that met (a deadlock, a lock not free) are not a failure. The game ends all the same,
-- nobody is told, and fn_spin_expire_unfilled, which the engine runs every ten minutes, asks again.
-- AND NOW. A Spin that ended after 20270101082220 and before this file had no trigger to bring its
-- pool home. The last step returns every such pool through the same function.
-- ORDER. After 20270101082220, and refuses without it. Until this is installed a waiting pool waits.
-- The trigger is on tournaments, so it goes in the daily window.
-- @standalone-clubs: a club in no union gets more here, not less. In a union the wallet is the union's.
-- One line is added to ca_declared_money_triggers.
-- @replaces-md5: public.fn_spin_expire_unfilled(integer)=6f7ec84ad4c5b1f2734ceb2e6b457743
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_expire_unfilled(integer)'::regprocedure)) = '715d16f57d87788a00a5dd5dc6889ebf'
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_expire_unfilled(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_expire_unfilled(integer)','EXECUTE') AND has_function_privilege('service_role','public.fn_spin_expire_unfilled(integer)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('smarter_private.waiting_spin_pool_comes_home(uuid)'::regprocedure)) = '44b899afb1c9a8ec4de238ae2d2d1821'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.waiting_spin_pool_comes_home(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.waiting_spin_pool_comes_home(uuid)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure)) = '58a4ce0ba2beac2bae4923a8840d7aa0'
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND tgname = 'zz_spin_waiting_pool_goes_home' AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) = 1
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_waiting_pool_goes_home()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_waiting_pool_goes_home()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_expire_unfilled(integer)'::regprocedure))
     IS DISTINCT FROM '6f7ec84ad4c5b1f2734ceb2e6b457743' THEN
    RAISE EXCEPTION 'WAITING_POOL_PREIMAGE_MISMATCH: public.fn_spin_expire_unfilled(integer)';
  END IF;
  IF to_regprocedure('smarter_private.spin_pool_goes_home(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'INSTALL_20270101082220_FIRST';
  END IF;
END
$before$;

-- One club, and the only way a waiting pool comes home: the trigger and the line at the end both use it.
CREATE OR REPLACE FUNCTION smarter_private.waiting_spin_pool_comes_home(p_club uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid;
  v_chips numeric;
  v_why text;
  v_state text;
BEGIN
  -- Spins are off in this club, which is in no union, no Spin is open and its pool still holds chips.
  SELECT c.owner_id, s.balance INTO v_owner, v_chips
    FROM public.spin_bonus_pools s JOIN public.clubs c ON c.id = s.club_id
   WHERE s.club_id = p_club AND NOT s.is_active AND s.deactivated_at IS NOT NULL AND s.balance > 0
     AND c.union_id IS NULL AND NOT COALESCE(c.is_union, false)
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  BEGIN
    PERFORM smarter_private.spin_pool_goes_home(p_club, '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);
    -- The ledger is asked here and not at commit, so a return it refuses is undone by itself.
    SET CONSTRAINTS public.zz_ca_balance_has_its_ledger_row, public.zz_ca_store_has_its_ledger_row,
      public.zz_ca_ledger_row_has_its_balance IMMEDIATE;
    SET CONSTRAINTS public.zz_ca_balance_has_its_ledger_row, public.zz_ca_store_has_its_ledger_row,
      public.zz_ca_ledger_row_has_its_balance DEFERRED;
    IF EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = p_club AND s.balance > 0) THEN
      RETURN false; -- A Spin is still open. It brings the pool home when it ends.
    END IF;
    UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'The Spins pool came home.'
     WHERE source = 'spin_waiting_pool' AND context->>'club_id' = p_club::text AND resolved IS NOT TRUE;
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_why = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    -- A busy moment is not a failure and alarms nobody. Who asked decides: the finish goes on without
    -- it, and the sweep asks again (fn_spin_expire_unfilled, every ten minutes).
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
  END;
  -- Refused: a player's finished game is not undone for the club's own money. The pool keeps waiting, and the
  -- owner and the staff are both told. Telling them may not undo the game either.
  BEGIN
    -- Once: the sweep asks every ten minutes, and the alert stays open until the pool is home.
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'spin_waiting_pool', format('The Spins pool of club %s did not come home: %s', p_club, v_why),
           jsonb_build_object('club_id', p_club, 'chips', v_chips, 'error', v_why)
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts a WHERE a.source = 'spin_waiting_pool'
                          AND a.context->>'club_id' = p_club::text AND a.resolved IS NOT TRUE);
    IF NOT FOUND THEN RETURN false; END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'spin pool of club % did not return: %, and the staff were not told: %', p_club, v_why, SQLERRM;
  END;
  BEGIN
    PERFORM public.fn_raise_notification(v_owner, 'cashier', 'Your Spins Wallet Has Not Come Back Yet',
      format('%s Chips Are Still In Your Spins Wallet After Your Last Spin Ended. They Are Safe, And Our Team Has Been Told. We Keep Trying. You Can Also Turn Spins On And Off Again In Club Settings.',
             to_char(v_chips, 'FM999,999,999,990.00')),
      '/hub/club-arena/clubs/' || p_club || '/settings', jsonb_build_object('club_id', p_club, 'chips', v_chips));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'spin pool of club % did not return: %, and its owner was not told: %', p_club, v_why, SQLERRM;
  END;
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_waiting_pool_goes_home()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM smarter_private.waiting_spin_pool_comes_home(NEW.club_id);
  RETURN NULL;
EXCEPTION WHEN deadlock_detected OR serialization_failure OR lock_not_available THEN
  RETURN NULL; -- Busy. The players' game ends all the same, and the sweep asks for the pool again.
END;
$function$;

-- The sweep that refunds Spins nobody filled. The engine runs it every ten minutes, as the service.
CREATE OR REPLACE FUNCTION public.fn_spin_expire_unfilled(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_minutes integer;
  g record;
  v_current record;
  v_skipped integer := 0;
  res jsonb;
  v_expired integer := 0;
  v_failed integer := 0;
  v_refunded numeric := 0;
  v_ids jsonb := '[]'::jsonb;
  v_club uuid;
  v_pools integer := 0;
BEGIN
  SELECT unfilled_timeout_minutes INTO v_minutes FROM public.spin_fill_policy LIMIT 1;
  v_minutes := COALESCE(v_minutes, 30);

  -- 0 (or a missing row) means the operator has switched the sweep off.
  IF v_minutes <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'disabled', true, 'expired', 0);
  END IF;

  -- THE FREEZE IS TOTAL (2026-11-21, H10): never vacate table_seats or refund
  -- unfilled Spins during a maintenance freeze (or when the freeze predicate is
  -- unreadable), whether invoked by the engine or an external cron.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RETURN jsonb_build_object(
      'ok', true,
      'platform_frozen', true,
      'expired', 0,
      'failed', 0,
      'skipped_raced', 0,
      'chips_refunded_estimate', 0,
      'timeout_minutes', v_minutes,
      'tournament_ids', '[]'::jsonb);
  END IF;

  -- A SPINS POOL THAT MET A BUSY MOMENT IS ASKED FOR AGAIN (2027-01-01). In a club in no union whose
  -- Spins are off, the last Spin to end brings the pool home. When a lock was in the way it ended
  -- without it, and no other Spin will ever end there. Nothing waits here in the ordinary case.
  FOR v_club IN
    SELECT s.club_id FROM public.spin_bonus_pools s
     WHERE NOT s.is_active AND s.deactivated_at IS NOT NULL AND s.balance > 0 ORDER BY s.club_id
  LOOP
    BEGIN
      IF smarter_private.waiting_spin_pool_comes_home(v_club) THEN v_pools := v_pools + 1; END IF;
    EXCEPTION WHEN deadlock_detected OR serialization_failure OR lock_not_available THEN
      NULL; -- Still busy: the next pass asks again.
    END;
  END LOOP;

  FOR g IN
    SELECT t.id,
           t.buy_in_amount,
           (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id = s.table_id
             WHERE tb.tournament_id = t.id AND s.left_at IS NULL) AS live_seats
      FROM public.tournaments t
     WHERE t.variant = 'spin'
       AND t.status IN ('REGISTERING', 'ANNOUNCED')
       AND t.started_at IS NULL
       -- somebody has actually been waiting too long
       AND EXISTS (SELECT 1 FROM public.table_seats s
                     JOIN public.tables tb ON tb.id = s.table_id
                    WHERE tb.tournament_id = t.id
                      AND s.left_at IS NULL
                      AND s.joined_at < now() - make_interval(mins => v_minutes))
       -- and the game is NOT full: a full unstarted spin is about to deal.
       AND (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id = s.table_id
             WHERE tb.tournament_id = t.id AND s.left_at IS NULL)
           < COALESCE(t.max_players, 3)
     ORDER BY t.created_at
     LIMIT GREATEST(COALESCE(p_limit, 50), 1)
  LOOP
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      EXIT;
    END IF;
    -- THE SWEEP TAKES ONE SPIN'S LANE AT A TIME (2026-09-17). This used to
    -- take the whole platform's lane (G and B exclusive) per candidate, so
    -- each pass drained every hand settlement behind it (68 waiters for six
    -- seconds at 11:52 UTC). It now takes the finish lane for THIS Spin - G
    -- shared, F exclusive, T(id) exclusive - in the candidate scan's order,
    -- and the cancellation's own global-lane call re-enters it. Still before
    -- any parent row lock, so an expiry holding the parent cannot deadlock
    -- with a terminal lane owner.
    PERFORM public.fn_ca_lock_settlement_lane_for_sweep_member(g.id);
    -- The scan is only a candidate list. A final join or launch may commit
    -- before cancellation reaches this parent. Busy parents belong to that
    -- work; the next sweep may reconsider them.
    -- @lifecycle-exclusive-lock: serializes 3 AM lobby-close cancellation against concurrent registration/start
  PERFORM 1 FROM public.tournaments t WHERE t.id=g.id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
      EXIT;
    END IF;
    -- Read in a new statement AFTER acquiring the parent, so seat subqueries
    -- cannot retain the candidate scan's earlier snapshot.
    SELECT t.status,t.variant,t.started_at,t.spin_multiplier,t.buy_in_amount,
           COALESCE(t.max_players,3) AS max_players,
           (SELECT count(*) FROM public.table_seats s
              JOIN public.tables tb ON tb.id=s.table_id
             WHERE tb.tournament_id=t.id AND s.left_at IS NULL) AS live_seats,
           EXISTS(SELECT 1 FROM public.table_seats s
              JOIN public.tables tb ON tb.id=s.table_id
             WHERE tb.tournament_id=t.id AND s.left_at IS NULL
               AND s.joined_at < now()-make_interval(mins=>v_minutes)) AS has_expired_waiter,
           EXISTS(SELECT 1 FROM public.spin_reserve_ledger l
             WHERE l.tournament_id=t.id AND l.kind='jackpot_draw')
             OR EXISTS(SELECT 1 FROM public.spin_draw_receipts r
               WHERE r.tournament_id=t.id) AS has_booked_draw
      INTO v_current FROM public.tournaments t WHERE t.id=g.id;
    -- A drawn Spin is never expired. tournaments.spin_multiplier has DEFAULT 0
    -- and the seat-first creator omits the column, so `IS NOT NULL` read every
    -- undrawn Spin as drawn and this sweep expired nothing since 2026-09-08.
    -- Every other reader uses COALESCE(...,0) > 0 (2026-09-10, C-stuck-spins D3).
    IF v_current.variant IS DISTINCT FROM 'spin'
       OR v_current.status NOT IN ('REGISTERING','ANNOUNCED')
       OR v_current.status IS NULL OR v_current.started_at IS NOT NULL
       OR v_current.live_seats >= v_current.max_players
       OR NOT v_current.has_expired_waiter
       OR COALESCE(v_current.spin_multiplier, 0) > 0 OR v_current.has_booked_draw THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    BEGIN
      res := public.atomic_cancel_tournament(g.id, NULL);
      v_expired := v_expired + 1;
      v_refunded := v_refunded + (COALESCE(v_current.buy_in_amount, 0) * COALESCE(v_current.live_seats, 0));
      v_ids := v_ids || to_jsonb(g.id::text);
    EXCEPTION WHEN OTHERS THEN
      -- Loud, never fatal: one stuck game must not stop the rest being freed.
      v_failed := v_failed + 1;
      RAISE WARNING 'fn_spin_expire_unfilled: could not cancel %: %', g.id, SQLERRM;
    END;
    -- The counter derives from the seats either way (see 20260830110000).
    PERFORM public.fn_sync_seat_first_player_count(g.id);
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'expired', v_expired,
    'failed', v_failed,
    'skipped_raced', v_skipped,
    'chips_refunded_estimate', round(v_refunded, 2),
    'timeout_minutes', v_minutes,
    'tournament_ids', v_ids,
    'pools_returned', v_pools);
END;
$function$;

-- Who may call it is unchanged.
REVOKE ALL ON FUNCTION public.fn_spin_expire_unfilled(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_expire_unfilled(integer) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.waiting_spin_pool_comes_home(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_spin_waiting_pool_goes_home() FROM PUBLIC, anon, authenticated;

INSERT INTO public.ca_declared_money_triggers (table_name, trigger_name, note)
VALUES ('tournaments', 'zz_spin_waiting_pool_goes_home',
        'Deferred, when a Spin ends: in a club in no union whose Spins are off, returns the waiting Spins pool to the club. Writes no tournament row, and a return that fails undoes only itself.')
ON CONFLICT DO NOTHING;

CREATE CONSTRAINT TRIGGER zz_spin_waiting_pool_goes_home
  AFTER UPDATE OF status ON public.tournaments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('COMPLETED', 'CANCELLED')
        AND upper(NEW.tournament_type) = 'SPIN')
  EXECUTE FUNCTION public.fn_spin_waiting_pool_goes_home();

DO $after$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_expire_unfilled(integer)'::regprocedure))
     IS DISTINCT FROM '715d16f57d87788a00a5dd5dc6889ebf' THEN
    RAISE EXCEPTION 'WAITING_POOL_POSTIMAGE_MISMATCH: public.fn_spin_expire_unfilled(integer)';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.waiting_spin_pool_comes_home(uuid)'::regprocedure))
     IS DISTINCT FROM '44b899afb1c9a8ec4de238ae2d2d1821' THEN
    RAISE EXCEPTION 'WAITING_POOL_POSTIMAGE_MISMATCH: smarter_private.waiting_spin_pool_comes_home(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure))
     IS DISTINCT FROM '58a4ce0ba2beac2bae4923a8840d7aa0' THEN
    RAISE EXCEPTION 'WAITING_POOL_POSTIMAGE_MISMATCH: public.fn_spin_waiting_pool_goes_home()';
  END IF;
END
$after$;

-- Every pool whose last Spin ended before the trigger was here. The chips stay in the same club. The
-- maintenance break refuses chip moves from a session that is not the service, so this names itself.
DO $waiting$
DECLARE
  v_club uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOR v_club IN
    SELECT s.club_id FROM public.spin_bonus_pools s
     WHERE NOT s.is_active AND s.deactivated_at IS NOT NULL AND s.balance > 0 ORDER BY s.club_id
  LOOP
    BEGIN
      PERFORM smarter_private.waiting_spin_pool_comes_home(v_club);
    EXCEPTION WHEN deadlock_detected OR serialization_failure OR lock_not_available THEN
      NULL; -- Busy: the sweep asks again.
    END;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
END
$waiting$;

-- @probe-for: smarter_private.waiting_spin_pool_comes_home
-- @probe-for: public.fn_spin_waiting_pool_goes_home
-- @probe-exempt: public.fn_spin_expire_unfilled takes the lanes of live Spins nobody filled; tests/turning-spins-off-returns-the-whole-pool.law.test.ts runs it whole on PostgreSQL.
-- A club that is not there has no pool, so nothing moves. The law ends real Spins and watches the pool.
DO $probe$
BEGIN
  IF smarter_private.waiting_spin_pool_comes_home(gen_random_uuid()) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'WAITING_POOL_PROBE_MOVED_SOMETHING';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
