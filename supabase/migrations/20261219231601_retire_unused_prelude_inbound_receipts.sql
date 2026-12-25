-- Retire the unused Prelude inbound-receipt schema (owner order 2026-12-19).
--
-- Owner instruction (2026-12-19): Twilio is fully back and Prelude, a stand-in
-- while the Twilio account was locked out, is removed everywhere it exists.
--
-- 20261213103347_commander_prelude_inbound_receipts.sql installed two objects
-- for Commander PR #493 (Prelude Notify inbound commands), which was closed
-- unmerged on 2026-12-19:
--   * public.commander_sms_inbound_receipts - keyed by Prelude inbound message
--     ids ('im_...'); 0 rows on 2026-12-19;
--   * public.commander_sms_join_waitlist(integer, uuid, text, text) - called
--     only by that unmerged Prelude webhook.
-- No code on main of Club Arena, Commander, commander-shared or World Hub
-- references either object (checked 2026-12-19). Commander texts and replies
-- now go through Twilio (World Hub's signed commander-sms relay and Twilio's
-- own inbound webhooks), which never used them.
--
-- Lock footprint: one empty, unreferenced table and one function. No live
-- table, index or view is touched. The precheck refuses if the table ever
-- received a row, so nothing recorded is ever dropped.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'commander_sms_inbound_receipts')
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'commander_sms_join_waitlist')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $precheck$
BEGIN
  IF to_regclass('public.commander_sms_inbound_receipts') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.commander_sms_inbound_receipts) THEN
    RAISE EXCEPTION 'commander_sms_inbound_receipts holds rows; refusing to drop recorded receipts';
  END IF;
END
$precheck$;

DROP FUNCTION IF EXISTS public.commander_sms_join_waitlist(integer, uuid, text, text);
DROP TABLE IF EXISTS public.commander_sms_inbound_receipts;

COMMIT;
