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
-- Two sessions that met (a deadlock, a lock not free) are not a failure: the finish is asked again.
-- AND NOW. A Spin that ended after 20270101082220 and before this file had no trigger to bring its
-- pool home. The last step returns every such pool through the same function.
-- ORDER. After 20270101082220, and refuses without it. Until this is installed a waiting pool waits.
-- The trigger is on tournaments, so it goes in the daily window.
-- @standalone-clubs: a club in no union gets more here, not less. In a union the wallet is the union's.
-- One line is added to ca_declared_money_triggers.
-- @live-proof: md5(pg_get_functiondef('smarter_private.waiting_spin_pool_comes_home(uuid)'::regprocedure)) = '47f8ed0e8348b47072f660f392f88977'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.waiting_spin_pool_comes_home(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.waiting_spin_pool_comes_home(uuid)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure)) = 'fdd5acccf12d3467801b22bc5ef85639'
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND tgname = 'zz_spin_waiting_pool_goes_home' AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) = 1
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_waiting_pool_goes_home()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_waiting_pool_goes_home()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $before$
BEGIN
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
    RETURN NOT EXISTS (SELECT 1 FROM public.spin_bonus_pools s WHERE s.club_id = p_club AND s.balance > 0);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_why = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    -- A busy moment is not a failure. The finish is asked again whole, as for any lock it meets, and
    -- the pool comes home then. Nobody is alarmed.
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
  END;
  -- Refused: a player's finished game is not undone for the club's own money. The pool keeps waiting, and the
  -- owner and the staff are both told. Telling them may not undo the game either.
  BEGIN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'spin_waiting_pool', format('The Spins pool of club %s did not come home: %s', p_club, v_why),
            jsonb_build_object('club_id', p_club, 'chips', v_chips, 'error', v_why));
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
    RAISE WARNING 'spin pool of club % did not return: %, and the staff were not told: %', p_club, v_why, SQLERRM;
  END;
  BEGIN
    PERFORM public.fn_raise_notification(v_owner, 'cashier', 'Your Spins Wallet Has Not Come Back Yet',
      format('%s Chips Are Still In Your Spins Wallet After Your Last Spin Ended. They Are Safe, And Our Team Has Been Told.',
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
END;
$function$;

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
  IF md5(pg_get_functiondef('smarter_private.waiting_spin_pool_comes_home(uuid)'::regprocedure))
     IS DISTINCT FROM '47f8ed0e8348b47072f660f392f88977' THEN
    RAISE EXCEPTION 'WAITING_POOL_POSTIMAGE_MISMATCH: smarter_private.waiting_spin_pool_comes_home(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure))
     IS DISTINCT FROM 'fdd5acccf12d3467801b22bc5ef85639' THEN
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
    PERFORM smarter_private.waiting_spin_pool_comes_home(v_club);
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
END
$waiting$;

-- @probe-for: smarter_private.waiting_spin_pool_comes_home
-- @probe-for: public.fn_spin_waiting_pool_goes_home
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
