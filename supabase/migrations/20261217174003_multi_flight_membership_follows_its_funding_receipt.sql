-- 20261217174003_multi_flight_membership_follows_its_funding_receipt.sql
-- @install-window: daily-maintenance
-- @locks: public.tournament_participant_funding_receipts
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- MULTI-FLIGHT, STEP 3 (the membership half of the registration door).
-- Design: MULTI-DAY-DESIGN.md sections 12.5 and 12.6. Requires 20261217173915.
--
-- WHAT THIS CHANGES. One AFTER INSERT row trigger on
-- tournament_participant_funding_receipts, calling
-- fn_flight_membership_from_funding_receipt (20261217173915): every entry or
-- re-entry receipt of a multi-flight event writes that entry's flight
-- membership in the same transaction, through every door that records a
-- funding receipt (human core, horse core, rematch core, chip purchase), so a
-- horse and a human are admitted, refused and counted by the same row. A
-- receipt with no flight taking entries, or from a player who already holds a
-- live membership (a qualifier, or an entry in progress), aborts the whole
-- purchase: nothing is charged. Receipts of every other event return at once.
--
-- WHY THE WINDOW. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on the receipt
-- table, which every registration writes. fn_flight_registration_open answers
-- false until this trigger exists, so a later flight cannot take an entry
-- without its membership in the hours before the window.
--
-- ROLLBACK: DROP TRIGGER tournament_participant_funding_receipts_flight_membership
-- ON public.tournament_participant_funding_receipts (in the daily window).
--
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.tournament_participant_funding_receipts'::regclass AND tgname = 'tournament_participant_funding_receipts_flight_membership' AND tgenabled = 'O' AND tgfoid = 'public.fn_flight_membership_from_funding_receipt()'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_flight_membership_from_funding_receipt()') IS NULL
     OR to_regclass('public.tournament_participant_funding_receipts') IS NULL THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_RECEIPT_TRIGGER_PREREQUISITES_MISSING (20261217173915)' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger
              WHERE tgrelid = 'public.tournament_participant_funding_receipts'::regclass
                AND tgname = 'tournament_participant_funding_receipts_flight_membership') THEN
    RAISE EXCEPTION 'MULTI_FLIGHT_RECEIPT_TRIGGER_NAME_TAKEN' USING ERRCODE = '42710';
  END IF;
END
$pre$;

CREATE TRIGGER tournament_participant_funding_receipts_flight_membership
  AFTER INSERT ON public.tournament_participant_funding_receipts
  FOR EACH ROW
  WHEN (NEW.operation IN ('entry', 'reentry'))
  EXECUTE FUNCTION public.fn_flight_membership_from_funding_receipt();

COMMIT;
