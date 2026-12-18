-- @install-window: daily-maintenance
-- @locks: public.profiles
-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_trigger WHERE NOT tgisinternal AND tgrelid = 'public.profiles'::regclass AND tgname IN ('a_hg_profile_leaves_home_games', 'hg_closed_account_closes_home_games'))
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.contype = 'f' AND c.confdeltype IN ('a', 'r') AND c.confrelid IN ('auth.users'::regclass, 'public.profiles'::regclass) AND (c.conrelid::regclass::text LIKE 'commander_home\_%' OR c.conrelid::regclass::text LIKE 'hg\_%'))
--
-- 20261217211736_home_game_account_deletion_attaches_in_the_daily_window
--
-- TIER:    3
-- AFFECTS: commander_home_groups.owner_id and commander_home_games.host_id
--          become nullable with ON DELETE SET NULL; four foreign keys to
--          auth.users change delete action (three SET NULL, seat
--          reservations CASCADE); new CHECK hg_owned_or_closed; two triggers
--          on the profile relation.
-- NEEDS:   20261217211527_home_game_account_deletion (the three functions;
--          an ordinary install that lands at merge).
--
-- WHAT WAS WRONG: see 20261217211527. An account that had hosted or joined a
-- Home Game could not be deleted, because two Home Games foreign keys
-- RESTRICT the profile delete and four block auth.users.
--
-- WHAT THIS CHANGES: the six foreign keys get a delete action, a group may
-- have no owner only once it is closed (hg_owned_or_closed), and the profile
-- relation gains one BEFORE DELETE trigger and one AFTER UPDATE OF status
-- trigger that fires only when status becomes 'deleted'. Neither trigger
-- runs on any other profile write.
--
-- WHY THE DAILY WINDOW: CREATE TRIGGER and a foreign key to the profile
-- relation take SHARE ROW EXCLUSIVE on it, and it is written in every
-- instant of play (CLAUDE.md section 2 rules 9 and 10). The Home Games
-- relations whose keys are re-validated hold a few hundred rows.
--
-- WHAT A USER WILL NOTICE: deleting an account that hosts Home Games now
-- works; its upcoming games are cancelled and its groups closed.
-- periodic-work: none added.
--
-- UNDO: drop the two triggers; restore the previous NO ACTION and RESTRICT
-- definitions only after confirming no group has a NULL owner_id and no game
-- a NULL host_id.

BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.hg_account_leaves(uuid,boolean)') IS NULL
     OR to_regprocedure('smarter_private.hg_profile_deleted()') IS NULL
     OR to_regprocedure('smarter_private.hg_profile_closed()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217211527_home_game_account_deletion first';
  END IF;
  IF (SELECT count(*) FROM public.commander_home_groups WHERE owner_id IS NULL) > 0 THEN
    RAISE EXCEPTION 'pre-flight failed: a group already has no owner';
  END IF;
END $pre$;

-- Each constraint is added NOT VALID and validated in its own statement, so
-- the add itself never scans, and the validation takes only SHARE UPDATE
-- EXCLUSIVE on the Home Games relation (0 to 21 rows in production).
ALTER TABLE public.commander_home_groups ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE public.commander_home_groups ADD CONSTRAINT hg_owned_or_closed
 CHECK (owner_id IS NOT NULL OR is_active IS NOT TRUE) NOT VALID;
ALTER TABLE public.commander_home_groups VALIDATE CONSTRAINT hg_owned_or_closed;
ALTER TABLE public.commander_home_games ALTER COLUMN host_id DROP NOT NULL;
ALTER TABLE public.commander_home_groups DROP CONSTRAINT fk_commander_home_groups_owner_id_profiles;
ALTER TABLE public.commander_home_groups ADD CONSTRAINT fk_commander_home_groups_owner_id_profiles
 FOREIGN KEY (owner_id) REFERENCES public.profiles(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commander_home_groups VALIDATE CONSTRAINT fk_commander_home_groups_owner_id_profiles;
ALTER TABLE public.commander_home_games DROP CONSTRAINT fk_commander_home_games_host_id_profiles;
ALTER TABLE public.commander_home_games ADD CONSTRAINT fk_commander_home_games_host_id_profiles
 FOREIGN KEY (host_id) REFERENCES public.profiles(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commander_home_games VALIDATE CONSTRAINT fk_commander_home_games_host_id_profiles;
ALTER TABLE public.commander_home_members DROP CONSTRAINT commander_home_members_added_by_user_id_fkey;
ALTER TABLE public.commander_home_members ADD CONSTRAINT commander_home_members_added_by_user_id_fkey
 FOREIGN KEY (added_by_user_id) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commander_home_members VALIDATE CONSTRAINT commander_home_members_added_by_user_id_fkey;
ALTER TABLE public.commander_home_game_tables DROP CONSTRAINT commander_home_game_tables_created_by_fkey;
ALTER TABLE public.commander_home_game_tables ADD CONSTRAINT commander_home_game_tables_created_by_fkey
 FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commander_home_game_tables VALIDATE CONSTRAINT commander_home_game_tables_created_by_fkey;
ALTER TABLE public.commander_home_seat_reservations DROP CONSTRAINT commander_home_seat_reservations_user_id_fkey;
ALTER TABLE public.commander_home_seat_reservations ADD CONSTRAINT commander_home_seat_reservations_user_id_fkey
 FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.commander_home_seat_reservations VALIDATE CONSTRAINT commander_home_seat_reservations_user_id_fkey;
ALTER TABLE public.commander_home_seat_reservations DROP CONSTRAINT commander_home_seat_reservations_claimed_by_user_id_fkey;
ALTER TABLE public.commander_home_seat_reservations ADD CONSTRAINT commander_home_seat_reservations_claimed_by_user_id_fkey
 FOREIGN KEY (claimed_by_user_id) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public.commander_home_seat_reservations VALIDATE CONSTRAINT commander_home_seat_reservations_claimed_by_user_id_fkey;

CREATE TRIGGER a_hg_profile_leaves_home_games BEFORE DELETE ON public.profiles
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_profile_deleted();
CREATE TRIGGER hg_closed_account_closes_home_games AFTER UPDATE OF status ON public.profiles
 FOR EACH ROW WHEN (NEW.status = 'deleted' AND OLD.status IS DISTINCT FROM 'deleted')
 EXECUTE FUNCTION smarter_private.hg_profile_closed();

DO $$
BEGIN
 IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal
     AND tgname IN ('a_hg_profile_leaves_home_games','hg_closed_account_closes_home_games')) <> 2 THEN
   RAISE EXCEPTION 'post-apply assertion failed: account triggers';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint c WHERE c.contype = 'f' AND c.confdeltype IN ('a','r')
     AND c.confrelid IN ('auth.users'::regclass, 'public.profiles'::regclass)
     AND (c.conrelid::regclass::text LIKE 'commander_home\_%' OR c.conrelid::regclass::text LIKE 'hg\_%')) THEN
   RAISE EXCEPTION 'post-apply assertion failed: a Home Games foreign key still blocks account deletion';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint c WHERE NOT c.convalidated
     AND (c.conrelid::regclass::text LIKE 'commander_home\_%' OR c.conrelid::regclass::text LIKE 'hg\_%')
     AND c.conname IN ('hg_owned_or_closed','fk_commander_home_groups_owner_id_profiles','fk_commander_home_games_host_id_profiles',
       'commander_home_members_added_by_user_id_fkey','commander_home_game_tables_created_by_fkey',
       'commander_home_seat_reservations_user_id_fkey','commander_home_seat_reservations_claimed_by_user_id_fkey')) THEN
   RAISE EXCEPTION 'post-apply assertion failed: a constraint was left unvalidated';
 END IF;
END $$;

COMMIT;
