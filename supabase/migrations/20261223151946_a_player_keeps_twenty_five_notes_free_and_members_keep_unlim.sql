-- 20261223151946_a_player_keeps_twenty_five_notes_free_and_members_keep_unlim.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Player notes have no limit for anybody. The wall in the VIP document is 25
-- notes free, unlimited for members, passes and the free week. The browser
-- writes player_notes directly under RLS, so only the database can decide.
--
--   fn_player_notes_free_allowance()   the number, written once.
--   trg_player_notes_free_allowance    BEFORE INSERT. The 26th NEW note of a
--     player whose fn_vip_entitlement says player_notes is false is refused
--     with PLAYER_NOTES_LIMIT and nothing else changes.
--
-- WHAT IT NEVER DOES: it never reads, hides, edits or deletes a note. Reading,
-- editing, recolouring and deleting stay open at any count, for everybody, and
-- so does an upsert onto a note that exists. A player whose membership ends
-- with 300 notes keeps all 300.
--
-- UNKNOWN IS NOT A WALL: only an explicit false refuses. A failed entitlement
-- read fails the save as an error; it is never reported as the limit.
--
-- Read 2026-12-23: 42 notes on the platform, the most held by one player is 12,
-- so nobody is over the allowance when this installs.
--
-- LOCKS: SHARE ROW EXCLUSIVE on player_notes to attach the trigger (42 rows). At
-- run time one advisory lock per player, held for one insert, so two saves at
-- the same moment cannot both be the 25th.
-- MONEY: none.
-- ROLLBACK: a new migration that drops the trigger and both functions.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.player_notes'::regclass AND tgname = 'trg_player_notes_free_allowance' AND tgenabled = 'O')
-- @live-proof: COALESCE(NOT has_function_privilege('authenticated', to_regprocedure('public.fn_player_notes_enforce_allowance()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.fn_player_notes_enforce_allowance()'), 'EXECUTE'), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_player_notes_enforce_allowance()') IS NOT NULL
     OR to_regprocedure('public.fn_player_notes_free_allowance()') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-image moved: the notes allowance already exists';
  END IF;
  IF to_regprocedure('public.fn_vip_entitlement(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'fn_vip_entitlement is not installed';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_player_notes_free_allowance()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$ SELECT 25 $function$;
REVOKE ALL ON FUNCTION public.fn_player_notes_free_allowance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_player_notes_free_allowance() TO authenticated, service_role;

CREATE FUNCTION public.fn_player_notes_enforce_allowance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_free     integer := public.fn_player_notes_free_allowance();
  v_held     integer;
  v_included text;
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('player_notes:' || NEW.user_id::text, 0));
  -- An upsert fires this before it finds the note it is about to edit.
  IF NEW.target_user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.player_notes n
     WHERE n.user_id = NEW.user_id AND n.target_user_id = NEW.target_user_id
  ) THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO v_held FROM public.player_notes n WHERE n.user_id = NEW.user_id;
  IF v_held < v_free THEN
    RETURN NEW;
  END IF;
  SELECT e.features ->> 'player_notes' INTO v_included
    FROM public.fn_vip_entitlement(NEW.user_id) e;
  IF v_included IS DISTINCT FROM 'false' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = 'PLAYER_NOTES_LIMIT',
    DETAIL = jsonb_build_object('free', v_free, 'held', v_held)::text;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_player_notes_enforce_allowance() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_player_notes_free_allowance
  BEFORE INSERT ON public.player_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_player_notes_enforce_allowance();

-- @probe-for: public.fn_player_notes_enforce_allowance
DO $probe$
DECLARE
  v_user   uuid;
  v_target uuid;
BEGIN
  -- One real player's next note goes through the trigger; the unwind removes it.
  SELECT n.user_id INTO v_user FROM public.player_notes n
   GROUP BY n.user_id HAVING count(*) < 25 LIMIT 1;
  SELECT p.id INTO v_target FROM public.profiles p
   WHERE p.id <> v_user AND NOT EXISTS (
     SELECT 1 FROM public.player_notes n WHERE n.user_id = v_user AND n.target_user_id = p.id)
   LIMIT 1;
  IF v_user IS NOT NULL AND v_target IS NOT NULL THEN
    INSERT INTO public.player_notes (user_id, target_user_id, notes) VALUES (v_user, v_target, 'probe');
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
