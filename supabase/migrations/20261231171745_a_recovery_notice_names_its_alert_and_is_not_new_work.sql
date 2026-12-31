-- A recovery notice names its alert and is not new work (2026-12-31).
--
-- WHAT BROKE. When a monitor recovers it records a second row that names, in
-- payload.resolves, the alert it ends. Those rows arrived as `new`, the state that
-- means "nobody has looked at this", so the alerts lane opened and closed each one
-- by hand. 46 of the 71 that arrived from December 24 to 31 were closed that way,
-- and 15 of 18 from the publishing monitor alone.
--
-- WHY. fn_operational_alert_mirror_classify recognises a recovery on arrival, but
-- only for Alertmanager, the engine and the financial mirrors, by comparing
-- fingerprints. The monitors that name the exact alert they end were never added.
--
-- WHAT CHANGES. One more trigger on arrival. A resolved row whose payload.resolves
-- is the event_key of an earlier alert from the same source is stored as
-- `informational`, with that alert's id in investigation.receipt_of. The alert
-- itself is not touched: its cause is still investigated on its own row. A recovery
-- that names no alert, or one the inbox does not hold, still arrives as `new`.
-- Incident intake reads every row whatever its state, so recoveries reach it as
-- before.
--
-- PROOF, read-only on production at 17:17Z: of 191 recoveries that named an alert
-- since December 1, 188 name one the inbox holds from the same source. The lookup
-- uses the unique index on (source, event_key).
--
-- Regression: tests/a-recovery-notice-is-not-new-work.law.test.ts.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.operational_alert_events'::regclass AND tgname = 'a0_operational_alert_receipt_names_its_alert' AND tgenabled = 'O')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_operational_alert_receipt_names_its_alert()') IS NOT NULL THEN
    RAISE EXCEPTION 'fn_operational_alert_receipt_names_its_alert already exists; this file declares it new';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_operational_alert_receipt_names_its_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_alert bigint;
BEGIN
  SELECT e.id INTO v_alert
    FROM public.operational_alert_events e
   WHERE e.source = NEW.source
     AND e.event_key = NEW.payload ->> 'resolves'
     AND e.event_key <> NEW.event_key;
  IF v_alert IS NOT NULL THEN
    NEW.investigation_status := 'informational';
    NEW.investigation := COALESCE(NEW.investigation, '{}'::jsonb) || jsonb_build_object(
      'rule', 'receipt_names_its_alert',
      'closed_by', 'classified on arrival',
      'receipt_of', jsonb_build_array(v_alert),
      'evidence', 'This notice ends the alert it names. The cause is investigated on that row.');
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_operational_alert_receipt_names_its_alert() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER a0_operational_alert_receipt_names_its_alert
  BEFORE INSERT ON public.operational_alert_events
  FOR EACH ROW
  WHEN (NEW.investigation_status = 'new'
        AND NEW.status = 'resolved'
        AND jsonb_typeof(NEW.payload -> 'resolves') = 'string')
  EXECUTE FUNCTION public.fn_operational_alert_receipt_names_its_alert();

COMMIT;
