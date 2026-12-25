-- @live-proof: NOT has_function_privilege('authenticated', 'public.fn_club_role(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_rejoin_floor(uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_rejoin_floor(uuid,uuid)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.tournament_schedule_spawns', 'SELECT') AND NOT has_table_privilege('anon', 'public.commander_checkins', 'SELECT')
--
-- 20261210053025_server_only_helper_predicates_leave_the_browser_roles.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- SERVER-ONLY HELPER PREDICATES LEAVE THE BROWSER ROLES (2026-12-10).
-- Security review findings F5.11 and F4.11 (helper functions), continuation of
-- docs/changelog/2026-12-08-database-access-rules.md. Grants and bodies read
-- from production's catalog on 2026-12-09 (pg_proc, pg_policies, pg_views; no
-- user rows).
--
-- WHAT WAS WRONG:
--   Fifteen SECURITY DEFINER helpers took a person's id (or a pair of ids) from
--   the caller and answered about that person without asking who was calling,
--   and `authenticated` held EXECUTE on every one. Through PostgREST any
--   signed-in account could ask, for any account id:
--     fn_club_role, fn_has_club_role, fn_ca_club_actor_role,
--     fn_audit_actor_role, fn_ca_is_club_staff        which role that person
--                                                     holds in any club;
--     fn_is_agent_ancestor, fn_is_agent_of_player,
--     fn_resolve_player_club_for_agent                who is whose agent, and
--                                                     which club a person's
--                                                     agent book sits in;
--     fn_are_friends                                  whether two people are
--                                                     friends;
--     fn_home_is_approved_member                      whether a person belongs
--                                                     to a home game group;
--     fn_cash_rejoin_floor                            the stack a person left a
--                                                     cash game with (the
--                                                     no-rathole floor), and
--                                                     whether they are barred;
--     fn_ca_entry_scope_ok                            whether a person belongs
--                                                     to a club or its union;
--     sp_theme_asset_is_owned                         what a person has bought;
--     ca_is_reserved_certification_identity           whether an account's
--                                                     sign-in address is a
--                                                     certification fixture
--                                                     (it reads auth.users);
--     check_duplicate_clips                           the posted-clip register.
--
-- WHY A REVOKE IS THE WHOLE FIX:
--   None of the fifteen is named by a policy, a view, a column default, a check
--   constraint or a SECURITY INVOKER function (one pass over pg_policies,
--   pg_views, pg_proc, pg_attrdef and pg_constraint on 2026-12-09), and no
--   code in Club Arena, the engine, the World Hub, Commander or the workers
--   calls one as an RPC (the engine names fn_cash_rejoin_floor and
--   fn_ca_entry_scope_ok only in comments: it reaches them through the seat
--   and entry RPCs). Their callers are other SECURITY DEFINER functions, which
--   run as the owner and keep EXECUTE; service_role keeps EXECUTE as well.
--   GRANT and REVOKE do not reload PostgREST (CLAUDE.md section 2 rule 5) and
--   take no table lock.
--
-- ALSO HERE, the same shape on two tables (grants only):
--   tournament_schedule_spawns  read by the engine only
--     (ScheduledTournamentService, orphanSpawnClaims), yet SELECT was granted
--     to anon and authenticated with a USING (true) policy for authenticated:
--     every schedule's spawned tournament ids, private clubs included.
--   commander_checkins  anon held SELECT on four columns with no policy that
--     admits anon. The grant is withdrawn; the authenticated read rule is
--     replaced in 20261210053032.
--
-- WHAT A USER OR ROOM WILL NOTICE: nothing. No screen calls these.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $revoke$
DECLARE
  v_sig text;
  v_missing text := '';
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.ca_is_reserved_certification_identity(uuid)',
    'public.check_duplicate_clips(text[])',
    'public.fn_are_friends(uuid,uuid)',
    'public.fn_audit_actor_role(uuid,uuid)',
    'public.fn_ca_club_actor_role(uuid,uuid)',
    'public.fn_ca_entry_scope_ok(uuid,uuid)',
    'public.fn_ca_is_club_staff(uuid,uuid)',
    'public.fn_cash_rejoin_floor(uuid,uuid)',
    'public.fn_club_role(uuid,uuid)',
    'public.fn_has_club_role(uuid,uuid,text)',
    'public.fn_home_is_approved_member(uuid,uuid)',
    'public.fn_is_agent_ancestor(uuid,uuid,uuid)',
    'public.fn_is_agent_of_player(uuid,uuid)',
    'public.fn_resolve_player_club_for_agent(uuid,uuid,uuid)',
    'public.sp_theme_asset_is_owned(uuid,text,text)'
  ] LOOP
    IF to_regprocedure(v_sig) IS NULL THEN
      v_missing := v_missing || ' ' || v_sig;
      CONTINUE;
    END IF;
    -- PUBLIC is named with anon: a revoke from anon alone leaves the default
    -- grant every role inherits (tests/a-revoke-from-anon-must-name-public).
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;
  IF v_missing <> '' THEN
    RAISE EXCEPTION 'HELPER_GRANTS_PRECONDITION: a helper this migration closes is not installed under the signature it was read with:%', v_missing;
  END IF;
END
$revoke$;

REVOKE ALL ON public.tournament_schedule_spawns FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.commander_checkins FROM PUBLIC, anon;

-- The installed result is what this migration meant to install.
DO $post$
DECLARE
  v_open text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text || ' -> ' || r.rolname, ', ') INTO v_open
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) r
   WHERE n.nspname = 'public'
     AND p.proname IN (
       'ca_is_reserved_certification_identity', 'check_duplicate_clips', 'fn_are_friends',
       'fn_audit_actor_role', 'fn_ca_club_actor_role', 'fn_ca_entry_scope_ok', 'fn_ca_is_club_staff',
       'fn_cash_rejoin_floor', 'fn_club_role', 'fn_has_club_role', 'fn_home_is_approved_member',
       'fn_is_agent_ancestor', 'fn_is_agent_of_player', 'fn_resolve_player_club_for_agent',
       'sp_theme_asset_is_owned')
     AND has_function_privilege(r.rolname, p.oid, 'EXECUTE');
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'HELPER_GRANTS_POSTCONDITION: a browser role can still execute: %', v_open;
  END IF;
  IF NOT has_function_privilege('service_role', 'public.fn_cash_rejoin_floor(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_ca_entry_scope_ok(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'HELPER_GRANTS_POSTCONDITION: the server lost a helper';
  END IF;
  IF has_table_privilege('anon', 'public.tournament_schedule_spawns', 'SELECT')
     OR has_table_privilege('authenticated', 'public.tournament_schedule_spawns', 'SELECT')
     OR has_any_column_privilege('anon', 'public.commander_checkins', 'SELECT') THEN
    RAISE EXCEPTION 'HELPER_GRANTS_POSTCONDITION: a table grant this migration withdraws is still held';
  END IF;
END
$post$;

COMMIT;
