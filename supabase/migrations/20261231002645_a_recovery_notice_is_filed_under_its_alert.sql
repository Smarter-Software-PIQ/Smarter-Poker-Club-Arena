-- 20261231002645_a_recovery_notice_is_filed_under_its_alert.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A RECOVERY NOTICE IS FILED UNDER ITS ALERT (2026-12-31)
--
-- When a fault ends, its sender stores a second, resolved row that names the
-- alert it ends: payload.resolves (its event_key) or payload.resolves_event_ids.
-- a0_operational_alert_mirror_classify files such a row as a receipt, but its
-- trigger lists eight sources. Every other sender (scheduled jobs, main is red,
-- certifications, signup health, Open Claw and more) got its recoveries stored
-- as new, so the queue of alerts to investigate filled with good news: 41 of
-- the 118 resolved rows still marked new on December 31, from 16 senders.
--
-- This files the receipt by identity, never by label. It must be resolved, still
-- new, and name a row that exists and has the same source. The rows it names are
-- written on it. A notice that names nothing we hold stays new. The original
-- alert is not touched: whether its cause was fixed is still for a person or a
-- lane to establish.
--
-- Regression: tests/unit/aRecoveryNoticeIsFiledUnderItsAlert.pg.test.ts.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.operational_alert_events'::regclass AND tgname = 'a1_operational_alert_named_receipt' AND tgenabled = 'O')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_operational_alert_named_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_named bigint[] := '{}';
  v_held bigint[];
BEGIN
  IF jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' THEN
    SELECT COALESCE(array_agg(e::bigint), '{}') INTO v_named
      FROM jsonb_array_elements_text(NEW.payload -> 'resolves_event_ids') e
     WHERE e ~ '^[0-9]{1,18}$';
  END IF;

  SELECT array_agg(h.id ORDER BY h.id) INTO v_held
    FROM (
      SELECT p.id FROM public.operational_alert_events p
       WHERE p.id = ANY (v_named) AND p.source = NEW.source
      UNION
      SELECT p.id FROM public.operational_alert_events p
       WHERE jsonb_typeof(NEW.payload -> 'resolves') = 'string'
         AND p.source = NEW.source AND p.event_key = NEW.payload ->> 'resolves'
    ) h;
  IF v_held IS NULL THEN RETURN NEW; END IF;

  NEW.investigation_status := 'informational';
  NEW.investigation := COALESCE(NEW.investigation, '{}'::jsonb) || jsonb_build_object(
    'rule', 'receipt_names_its_alert',
    'receipt_of', to_jsonb(v_held),
    'evidence', 'Classified on arrival: this notice ends the alerts it names. Their cause is investigated on their own rows.');
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- An alert is never lost to its own classification; a lock or timeout is retried.
  IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_operational_alert_named_receipt() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER a1_operational_alert_named_receipt
  BEFORE INSERT ON public.operational_alert_events
  FOR EACH ROW
  WHEN (NEW.investigation_status = 'new' AND NEW.status = 'resolved'
        AND (jsonb_typeof(NEW.payload -> 'resolves') = 'string'
             OR jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array'))
  EXECUTE FUNCTION public.fn_operational_alert_named_receipt();

COMMIT;
