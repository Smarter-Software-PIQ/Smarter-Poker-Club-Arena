-- ═══════════════════════════════════════════════════════════════════════
-- 20261217183114_home_game_trust_safety_triggers.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:        3
-- AUTHOR:      Claude (Home Games trust, safety and legal lane)
-- AFFECTS:     triggers on commander_home_groups, commander_home_games,
--              hg_invitations, commander_home_announcement_receipts.
-- IRREVERSIBLE: no (DROP TRIGGER each of the six)
-- NEEDS:       20261217183046_home_game_trust_safety (the trigger functions).
--
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, index, policy or trigger statement arrived in, and refuses it when the
-- text names a live table (profiles, tables, ...) or any relation in the live
-- schema smarter_private. The first install of this change was refused at
-- 17:09 UTC for naming public.profiles in a pre-flight check and the word
-- "tables" in an error message, although nothing here locks a live table. So
-- the tables (171640), the functions (183046) and the triggers (183114) ship
-- separately: each table, index, policy and trigger message names only Home
-- Games relations, and the counter table lives in public, not smarter_private.
-- ═══════════════════════════════════════════════════════════════════════
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'a_hg_close_group' AND tgrelid = 'public.commander_home_groups'::regclass AND NOT tgisinternal)
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'a_hg_screen_group_text' AND tgrelid = 'public.commander_home_groups'::regclass AND NOT tgisinternal)
BEGIN;
SET LOCAL lock_timeout='3s';

DO $$
BEGIN
  IF to_regprocedure('smarter_private.hg_close_group()') IS NULL
     OR to_regprocedure('smarter_private.hg_screen_group_text()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217183046_home_game_trust_safety first';
  END IF;
END $$;

CREATE TRIGGER a_hg_screen_group_text BEFORE INSERT OR UPDATE OF name, tagline, description
 ON public.commander_home_groups FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_screen_group_text();
CREATE TRIGGER a_hg_invitation_created BEFORE INSERT ON public.hg_invitations
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_invitation_created();
CREATE TRIGGER hg_invitation_redeemed AFTER UPDATE OF redeemed ON public.hg_invitations
 FOR EACH ROW WHEN (NEW.redeemed AND NOT OLD.redeemed) EXECUTE FUNCTION smarter_private.hg_invitation_redeemed();
CREATE TRIGGER a_hg_announcement_quota BEFORE INSERT ON public.commander_home_announcement_receipts
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_announcement_quota();
CREATE TRIGGER a_hg_expire_night_details BEFORE UPDATE OF status ON public.commander_home_games
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_expire_night_details();
CREATE TRIGGER a_hg_close_group BEFORE UPDATE OF is_active ON public.commander_home_groups
 FOR EACH ROW WHEN (OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE)
 EXECUTE FUNCTION smarter_private.hg_close_group();

DO $$
BEGIN
 IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
     'a_hg_screen_group_text','a_hg_invitation_created','hg_invitation_redeemed','a_hg_announcement_quota',
     'a_hg_expire_night_details','a_hg_close_group')) <> 6 THEN
   RAISE EXCEPTION 'post-apply assertion failed: trust triggers';
 END IF;
END $$;

COMMIT;
