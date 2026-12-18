-- 20261217211527_home_game_account_deletion
-- @live-proof: to_regprocedure('smarter_private.hg_account_leaves(uuid,boolean)') IS NOT NULL
-- @live-proof: to_regprocedure('smarter_private.hg_profile_deleted()') IS NOT NULL AND to_regprocedure('smarter_private.hg_profile_closed()') IS NOT NULL
--
-- TIER:    3
-- AFFECTS: three new functions in smarter_private. No table, row, trigger,
--          index or table grant changes here.
-- NEEDS:   20261217183046_home_game_trust_safety (the closing-a-group path).
-- NEXT:    20261217211736_home_game_account_deletion_attaches_in_the_daily_window,
--          which attaches these inside the daily break.
--
-- WHAT WAS WRONG: no account that had ever hosted or joined a Home Game could
-- be deleted. commander_home_groups.owner_id and commander_home_games.host_id
-- RESTRICT the profile delete, four columns block auth.users with NO ACTION
-- keys, and nine more user columns hold ids with no key at all.
--
-- WHAT THIS CHANGES: the work an account leaving has to do, as functions.
-- A deleted host's games are cancelled, their groups are closed through the
-- normal closing path and un-owned, and every other Home Games reference to
-- the person is nulled or removed. Closing an account (status 'deleted')
-- closes the groups it owns. Nothing calls these until the next file attaches
-- its two triggers, so installing this file changes no behaviour.
--
-- WHY TWO FILES: the triggers and the foreign key changes take locks on the
-- profile relation, which is written in every instant of play (CLAUDE.md
-- section 2 rules 9 and 10), so they wait for the daily break. The functions
-- take no such lock and install at merge, the same split as
-- 20261211012558 and 20261211012603.
--
-- MEASURED: proven on PostgreSQL 17 by World Hub
-- __tests__/home-game-trust-postgres.test.mjs (delete a host, delete a
-- player, close an account). The probe below runs both branches of
-- hg_account_leaves against production's own columns before COMMIT.
-- periodic-work: none added.
--
-- UNDO (after the next file's triggers are gone): drop the three functions.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.hg_close_group()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217183046_home_game_trust_safety first';
  END IF;
END $pre$;

-- Ends what the person runs: cancels the nights they host and closes the
-- groups they own (path 6a). p_forget also removes every remaining Home Games
-- reference that has no foreign key to cascade through.
CREATE FUNCTION smarter_private.hg_account_leaves(p_user uuid, p_forget boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
DECLARE previous_sub text := current_setting('request.jwt.claim.sub', true);
 previous_claims text := current_setting('request.jwt.claims', true);
BEGIN
 -- A system correction, not the caller's own edit: the identity guards on
 -- these tables treat a request without claims as internal.
 PERFORM set_config('request.jwt.claim.sub', '', true);
 PERFORM set_config('request.jwt.claims', '', true);
 UPDATE public.commander_home_games SET status = 'cancelled', cancelled_at = now(),
   cancellation_reason = 'The Host Is No Longer Available'
  WHERE host_id = p_user AND status IN ('draft','scheduled','confirmed','in_progress');
 IF p_forget THEN
   UPDATE public.commander_home_groups SET is_active = false, owner_id = NULL WHERE owner_id = p_user;
   UPDATE public.commander_home_games SET host_id = NULL WHERE host_id = p_user;
   UPDATE public.commander_home_members SET invited_by = NULL WHERE invited_by = p_user;
   UPDATE public.commander_home_members SET added_by_user_id = NULL WHERE added_by_user_id = p_user;
   DELETE FROM public.hg_seat_preferences WHERE user_id = p_user;
   DELETE FROM public.hg_second_table WHERE user_id = p_user;
   DELETE FROM public.hg_invitations WHERE creator = p_user;
   DELETE FROM public.hg_album_items WHERE uploader = p_user;
   DELETE FROM public.commander_home_announcement_receipts WHERE sender = p_user;
   UPDATE public.hg_help SET resolved_by = NULL WHERE resolved_by = p_user;
   UPDATE public.hg_plans SET helper = NULL WHERE helper = p_user;
   UPDATE public.hg_plans SET allowed = array_remove(allowed, p_user) WHERE p_user = ANY (allowed);
   UPDATE public.hg_private_attendance SET changed_by = NULL WHERE changed_by = p_user;
   UPDATE public.commander_home_group_share_log SET caller_uid = NULL WHERE caller_uid = p_user;
   UPDATE public.commander_home_group_view_log SET caller_uid = NULL WHERE caller_uid = p_user;
   UPDATE public.commander_home_audit_log SET target_id = NULL WHERE target_id = p_user;
 ELSE
   UPDATE public.commander_home_groups SET is_active = false WHERE owner_id = p_user AND is_active;
 END IF;
 PERFORM set_config('request.jwt.claim.sub', coalesce(previous_sub, ''), true);
 PERFORM set_config('request.jwt.claims', coalesce(previous_claims, ''), true);
END $$;

CREATE FUNCTION smarter_private.hg_profile_deleted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 PERFORM smarter_private.hg_account_leaves(OLD.id, true);
 RETURN OLD;
END $$;

CREATE FUNCTION smarter_private.hg_profile_closed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, public AS $$
BEGIN
 PERFORM smarter_private.hg_account_leaves(NEW.id, false);
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION smarter_private.hg_account_leaves(uuid,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_profile_deleted() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.hg_profile_closed() FROM PUBLIC, anon, authenticated;

-- Function probe (law a-migration-proves-its-functions-before-commit): runs
-- both branches for an id nobody holds, so every statement is planned against
-- production's own columns and no row changes. Always undone.
-- @probe-for: smarter_private.hg_account_leaves
DO $probe$
BEGIN
  PERFORM smarter_private.hg_account_leaves(gen_random_uuid(), false);
  PERFORM smarter_private.hg_account_leaves(gen_random_uuid(), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
