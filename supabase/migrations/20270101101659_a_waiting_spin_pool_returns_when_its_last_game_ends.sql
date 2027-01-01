-- @install-window: daily-maintenance
-- A Spins pool that waits comes home when its last game ends.
--
-- WHY. Turning Spins off in a club in no union returns the pool at once, unless somebody is playing a
-- Spin (20270101082220). The page shows no switch once Spins are off, so nobody could ask again and
-- the pool would wait for good.
-- WHAT. When a Spin ends, at commit, after the game's own money has landed: if Spins are off in its
-- club, the club is in no union and its pool still holds chips, the pool is returned. The last of
-- two Spins that end together returns it. A return that fails, or that the ledger check refuses, is
-- undone by itself: a player's finished game is never undone for the club's own money.
-- ORDER. After 20270101082220, and refuses without it. Until this is installed a waiting pool waits.
-- The trigger is on tournaments, so it goes in the daily window.
-- @standalone-clubs: a club in no union gets more here, not less. In a union the wallet is the union's.
-- One line is added to ca_declared_money_triggers.
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure)) = '06260699b7c585ae86c75b649ec5b5ef'
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND tgname = 'zz_spin_waiting_pool_goes_home' AND tgenabled = 'O' AND tgdeferrable AND tginitdeferred) = 1
-- @live-proof: NOT has_function_privilege('anon','public.fn_spin_waiting_pool_goes_home()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_spin_waiting_pool_goes_home()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF to_regprocedure('smarter_private.spin_pool_goes_home(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'INSTALL_20270101082220_FIRST';
  END IF;
END
$before$;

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
  IF md5(pg_get_functiondef('public.fn_spin_waiting_pool_goes_home()'::regprocedure))
     IS DISTINCT FROM '06260699b7c585ae86c75b649ec5b5ef' THEN
    RAISE EXCEPTION 'WAITING_POOL_POSTIMAGE_MISMATCH: public.fn_spin_waiting_pool_goes_home()';
  END IF;
END
$after$;

COMMIT;
