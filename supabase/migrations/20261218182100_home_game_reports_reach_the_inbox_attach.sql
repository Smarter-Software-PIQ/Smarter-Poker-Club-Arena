-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgfoid = to_regprocedure('smarter_private.hg_report_to_inbox()') AND NOT tgisinternal) = 4
--
-- TIER:    3
-- AFFECTS: one AFTER INSERT trigger on each of hg_safety_alerts, hg_age_flags,
--          hg_reports and hg_help.
-- NEEDS:   20261218182000_home_game_reports_reach_the_inbox.
-- WHAT THIS DOES: attaches the function that sends each new report to the
-- owner's Messenger "Report A Bug" chat. Kept apart from the function so this
-- DDL names no table written during play.
-- periodic-work: none.
--
-- UNDO: DROP TRIGGER zz_hg_report_reaches_inbox on each of the four tables.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.hg_report_to_inbox()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218182000_home_game_reports_reach_the_inbox first';
  END IF;
END $pre$;

CREATE TRIGGER zz_hg_report_reaches_inbox AFTER INSERT ON public.hg_safety_alerts
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_report_to_inbox();
CREATE TRIGGER zz_hg_report_reaches_inbox AFTER INSERT ON public.hg_age_flags
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_report_to_inbox();
CREATE TRIGGER zz_hg_report_reaches_inbox AFTER INSERT ON public.hg_reports
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_report_to_inbox();
CREATE TRIGGER zz_hg_report_reaches_inbox AFTER INSERT ON public.hg_help
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_report_to_inbox();

COMMIT;
