-- 20270101191500_a_report_never_repeats_what_the_door_held.sql
--
-- A REPORT NEVER REPEATS WHAT THE DOOR HELD (2027-01-01). Installs after
-- 20270101190500_the_monday_close_is_judged_when_it_is_finished, and refuses without it.
--
-- WHAT WAS TRUE. A money finding now proves itself before he hears of it. Three
-- reports went round that:
--   reliability_owner_money_summary, 8 AM, 17 sent since December 1. It lists every
--     critical money alert. On December 28 it repeated the false Monday close check, and
--     on January 1 the false promo leak and the false Diamond balance.
--   fn_ca_daily_attestation, 12:10 AM, 32 sent. 14 said "all green" and 18 "attention
--     needed", which was a count of open incidents, held and unproven ones included.
--   fn_weekly_accounting_owner_summary_tick, Mondays at 4:30 AM, first due January 4.
--     It says "Weekly Close Needs Attention" unless the close is complete. On the last
--     four Mondays the close was complete at 4:47, 4:52, 4:34 and 8:17 AM: it would have
--     been wrong every time. When it is right it is an all-clear.
--
-- WHAT THIS CHANGES (no chips, no Diamonds, no players):
--   An alert whose finding the door kept for the agents is not in the 8 AM list.
--   The attestation files a finding when ledger writes failed, the chain of rows is
--     broken or chips moved unclassified, and is otherwise silent.
--   The Monday 4:30 summary sends nothing. Its job still runs and returns what it read;
--     the open alerts and the leaks it counted are findings and alerts of their own.
--
-- Messenger: this file sends nothing. It removes two kinds of all-clear.
--
-- @replaces-md5: smarter_private.reliability_owner_hears(uuid)=67ea324786cb5b0d2bce09c606737f96
-- @replaces-md5: public.fn_ca_daily_attestation()=124ba38b7f5e42164770d543c4a5fb8b
-- @replaces-md5: public.fn_weekly_accounting_owner_summary_tick()=a8eb9e590a1f03048f01b8fbab271b3b
-- @live-proof: md5(pg_get_functiondef('smarter_private.reliability_owner_hears(uuid)'::regprocedure)) = '474233e0537d8d8b65685e51b5563ca4'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_daily_attestation()'::regprocedure)) = '4846e888393192e70ee63cb0025cebd7'
-- @live-proof: md5(pg_get_functiondef('public.fn_weekly_accounting_owner_summary_tick()'::regprocedure)) = '39213efcf0ebb0e83bfb4e1ed142730d'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  IF to_regprocedure('smarter_private.weekly_close_part_now(uuid,timestamptz,text)') IS NULL THEN
    RAISE EXCEPTION 'A_REPORT_NEVER_REPEATS_WHAT_THE_DOOR_HELD_20270101: install 20270101190500_the_monday_close_is_judged_when_it_is_finished first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.reliability_owner_hears(uuid)', '67ea324786cb5b0d2bce09c606737f96'),
    ('public.fn_ca_daily_attestation()', '124ba38b7f5e42164770d543c4a5fb8b'),
    ('public.fn_weekly_accounting_owner_summary_tick()', 'a8eb9e590a1f03048f01b8fbab271b3b')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_REPORT_NEVER_REPEATS_WHAT_THE_DOOR_HELD_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

-- True only when every source of the alert is a finding the door read and kept for the
-- agents. One that was sent, is still waiting, or never came to the door is not held.
CREATE OR REPLACE FUNCTION smarter_private.ca_money_finding_is_held(p_incident_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH alert AS (
    SELECT i.fingerprint, i.opened_at FROM smarter_private.reliability_incidents i WHERE i.id = p_incident_id
  ), member AS (
    SELECT m.member_key AS k, a.opened_at, substring(m.member_key FROM '([0-9a-f]{8}-[0-9a-f-]{27})$')::uuid AS id
      FROM alert a JOIN smarter_private.reliability_alert_members m ON m.fingerprint = a.fingerprint AND m.last_firing_at >= a.opened_at
  ), finding AS (
    SELECT m.k, CASE
        WHEN starts_with(m.k, 'drift-incidents:') THEN ARRAY[m.id]
        WHEN starts_with(m.k, 'financial-alerts:drift_incident:') THEN ARRAY(SELECT f.context ->> 'incident_id' FROM public.financial_alerts f WHERE f.id = m.id)::uuid[]
        -- The agents' own alerts that stand beside a finding.
        ELSE ARRAY(SELECT d.id FROM public.ca_drift_incidents d WHERE d.last_seen_at >= m.opened_at - interval '5 minutes' AND d.source = CASE
            WHEN starts_with(m.k, 'promo-leak-watch:') THEN 'promo_job:untracked_leak'
            WHEN starts_with(m.k, 'weekly-payout:close-check-ran:') THEN 'weekly-close:not_running'
            WHEN starts_with(m.k, 'weekly-payout:close-check:') THEN 'weekly-close:' || substring(m.k FROM ':([a-z_]+)$') END) END AS ids
      FROM member m
  )
  SELECT COALESCE(bool_and(COALESCE((SELECT bool_and(r.verdict IS NOT DISTINCT FROM 'agents')
                                       FROM smarter_private.ca_money_second_readings r WHERE r.incident_id = ANY (f.ids)), false)), false)
    FROM finding f;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_money_finding_is_held(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_hears(p_incident_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT coalesce((
    SELECT i.incident_class = 'money_integrity'
       AND i.severity = 'critical'
       AND i.source IS DISTINCT FROM 'reliability-drill'
       AND concat_ws(' ', i.source, i.alertname, i.group_key, i.title, i.latest_evidence::text) !~* 'drill'
       AND NOT smarter_private.ca_money_finding_is_held(i.id)
      FROM smarter_private.reliability_incidents i
     WHERE i.id = p_incident_id), false)
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_hears(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_daily_attestation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_open integer; v_critical integer; v_resolved integer; v_suspense numeric;
  v_failures integer; v_chain record; v_rows bigint; v_wrong text;
BEGIN
  SELECT count(*) FILTER (WHERE status <> 'resolved'),
         count(*) FILTER (WHERE status <> 'resolved' AND severity = 'critical'),
         count(*) FILTER (WHERE status = 'resolved' AND resolved_at > now() - interval '24 hours')
    INTO v_open, v_critical, v_resolved
    FROM public.ca_drift_incidents;
  SELECT COALESCE(sum(amount), 0) INTO v_suspense FROM public.chip_ledger
   WHERE (from_type='settlement_suspense' OR to_type='settlement_suspense')
     AND created_at > now() - interval '24 hours';
  SELECT count(*) INTO v_failures FROM public.ca_ledger_write_failures
   WHERE occurred_at > now() - interval '24 hours';
  SELECT * INTO v_chain FROM public.fn_ca_verify_ledger_chain(20000);
  SELECT count(*) INTO v_rows FROM public.chip_ledger WHERE created_at > now() - interval '24 hours';

  -- THE ONE DOOR (2027-01-01). This told him every night, green or not. It files what
  -- only it reads; an open incident has been through the door already.
  v_wrong := concat_ws('; ',
    CASE WHEN v_failures > 0 THEN v_failures || ' ledger write(s) failed' END,
    CASE WHEN COALESCE(v_chain.breaks, 0) > 0 THEN v_chain.breaks || ' break(s) in the last ' || COALESCE(v_chain.checked, 0) || ' ledger rows' END,
    CASE WHEN v_suspense >= 50 THEN round(v_suspense, 2) || ' chips moved without a classification' END);
  IF v_wrong <> '' THEN
    PERFORM public.fn_ca_raise_drift_incident(
      p_source => 'ca_daily_attestation', p_classification => 'ledger_imbalance', p_severity => 'critical',
      p_dedupe_key => 'ca-daily-attestation:active', p_layer => 'ledger', p_entity_type => 'chip_ledger',
      p_discrepancy => CASE WHEN v_suspense >= 50 THEN round(v_suspense, 2) END,
      p_suspected_cause => 'The chip ledger, last 24 hours: ' || v_wrong || '.',
      p_metadata => jsonb_build_object('write_failures', v_failures, 'chain_breaks', COALESCE(v_chain.breaks, 0), 'suspense', round(v_suspense, 2),
        'row_count', v_failures + COALESCE(v_chain.breaks, 0) + (v_suspense >= 50)::integer));
  END IF;

  RETURN jsonb_build_object('green', v_open = 0 AND v_wrong = '', 'recipients', 0, 'open', v_open,
    'critical', v_critical, 'resolved_24h', v_resolved, 'suspense_24h', round(v_suspense,2),
    'write_failures_24h', v_failures, 'chain_checked', COALESCE(v_chain.checked,0),
    'chain_breaks', COALESCE(v_chain.breaks,0), 'ledger_rows_24h', v_rows);
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_daily_attestation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_daily_attestation() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_owner_summary_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_period_end timestamptz := public.fn_union_week_start(now());
  v_read jsonb;
BEGIN
  -- He is not messaged (2027-01-01). At 4:30 AM the close has never been complete yet,
  -- and a week with nothing wrong is not a message. The Monday close check says what
  -- does not add up, and that the close has not finished, through the one door.
  SELECT COALESCE(jsonb_agg(public.fn_weekly_accounting_owner_summary(u.id, v_period_end) - 'active_invoices' ORDER BY u.id), '[]'::jsonb)
    INTO v_read
    FROM public.unions u
   WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = u.id);
  RETURN jsonb_build_object('ok', true, 'period_end', v_period_end, 'sent', 0, 'unions', v_read);
END $function$;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() TO service_role;

-- @probe-for: smarter_private.ca_money_finding_is_held
-- @probe-for: smarter_private.reliability_owner_hears
-- @probe-for: public.fn_weekly_accounting_owner_summary_tick
-- @probe-exempt: public.fn_ca_daily_attestation reads 20,000 ledger rows; run on PostgreSQL in tests/unit/aReportNeverRepeatsWhatTheDoorHeld.pg.test.ts
DO $probe$
BEGIN
  IF smarter_private.ca_money_finding_is_held(gen_random_uuid()) OR smarter_private.reliability_owner_hears(gen_random_uuid()) THEN
    RAISE EXCEPTION 'an alert that does not exist was held or heard';
  END IF;
  IF (public.fn_weekly_accounting_owner_summary_tick() ->> 'sent')::integer <> 0 THEN
    RAISE EXCEPTION 'the Monday summary still sends';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.reliability_owner_hears(uuid)', '474233e0537d8d8b65685e51b5563ca4'),
    ('public.fn_ca_daily_attestation()', '4846e888393192e70ee63cb0025cebd7'),
    ('public.fn_weekly_accounting_owner_summary_tick()', '39213efcf0ebb0e83bfb4e1ed142730d')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_REPORT_NEVER_REPEATS_WHAT_THE_DOOR_HELD_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
