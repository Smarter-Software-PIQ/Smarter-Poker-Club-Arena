-- Gate promo leak re-check on active firing alerts and format PromoUntrackedLeakDetected
-- in the Daily Money Summary.
--
-- WHY.
-- 1. Live audit after 20270101164500 showed fn_ca_promo_run_scheduled_leak_audit() ran the
--    72-hour re-check on every clean hour for 3 days after a resolved alert, even when no
--    promo-leak-watch alert was firing. Gating the re-check on an active firing alert avoids
--    unnecessary chip_ledger scans on clean hours while preserving the guard whenever an
--    alert is actually firing.
-- 2. smarter_private.ca_owner_money_incident_line() still rendered PromoUntrackedLeakDetected
--    as a raw camelCase identifier instead of a human-readable summary with count and chips.
--
-- Proof on PostgreSQL: tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
-- Law: tests/money-integrity-custody-and-promo-manifest.law.test.ts
-- @replaces-md5: public.fn_ca_promo_run_scheduled_leak_audit(integer)=8198e5c81218974fdf32bfae7cb084f1
-- @replaces-md5: smarter_private.ca_owner_money_incident_line(uuid)=00474d0dbfad6768060e795659a3af76
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure)) = 'e1489177ada7b57ee793e9dee0073686'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure)) = 'fa399dfd0d0c6b851e8e809530e8a5d3'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE')
-- @probe-exempt: public.fn_ca_promo_run_scheduled_leak_audit writes scheduled audit runs; verified on PostgreSQL in tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
-- @probe-exempt: smarter_private.ca_owner_money_incident_line reads reliability_incidents; verified on PostgreSQL in tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit_promo_audit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure);
  c_old constant text := $t$    -- RE-CHECK BEFORE AUTO-RESOLVE (2027-01-01): a leak that merely aged out of the 2-hour
    -- lookback window without being fixed must NOT silently auto-resolve. Re-evaluate the
    -- most recent alert run's exact ledger_ids; only resolve when 0 of them remain untracked.
    SELECT r.window_since,
           ARRAY(
             SELECT DISTINCT (e ->> 'ledger_id')::uuid
               FROM jsonb_array_elements(COALESCE(r.sample, '[]'::jsonb)) e
              WHERE e ->> 'ledger_id' IS NOT NULL
           )
      INTO v_prev_since, v_prev_ids
      FROM public.ca_promo_leak_audit_runs r
     WHERE r.status = 'alert'
       AND r.checked_at >= clock_timestamp() - interval '72 hours'
     ORDER BY r.checked_at DESC
     LIMIT 1;

    IF COALESCE(array_length(v_prev_ids, 1), 0) > 0 AND v_prev_since IS NOT NULL THEN
      SELECT count(*)::integer
        INTO v_recheck_cnt
        FROM jsonb_array_elements(
          COALESCE(public.fn_ca_promo_untracked_leak_check(v_prev_since) -> 'leaks', '[]'::jsonb)
        ) e
       WHERE (e ->> 'ledger_id')::uuid = ANY (v_prev_ids);
    END IF;

    IF v_recheck_cnt = 0 AND to_regclass('public.operational_alert_events') IS NOT NULL THEN$t$;
  c_new constant text := $t$    -- RE-CHECK BEFORE AUTO-RESOLVE (2027-01-01): only re-evaluate when an active
    -- promo-leak-watch alert is actually firing (avoiding unnecessary 72h chip_ledger scans
    -- on normal clean hours). When firing, re-evaluate the most recent alert run's exact
    -- ledger_ids and refuse to auto-resolve until 0 of them remain untracked.
    IF to_regclass('public.operational_alert_events') IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM public.operational_alert_events e
          WHERE e.source = 'promo-leak-watch'
            AND e.status = 'firing'
       ) THEN
      SELECT r.window_since,
             ARRAY(
               SELECT DISTINCT (e ->> 'ledger_id')::uuid
                 FROM jsonb_array_elements(COALESCE(r.sample, '[]'::jsonb)) e
                WHERE e ->> 'ledger_id' IS NOT NULL
             )
        INTO v_prev_since, v_prev_ids
        FROM public.ca_promo_leak_audit_runs r
       WHERE r.status = 'alert'
         AND r.checked_at >= clock_timestamp() - interval '72 hours'
       ORDER BY r.checked_at DESC
       LIMIT 1;

      IF COALESCE(array_length(v_prev_ids, 1), 0) > 0 AND v_prev_since IS NOT NULL THEN
        SELECT count(*)::integer
          INTO v_recheck_cnt
          FROM jsonb_array_elements(
            COALESCE(public.fn_ca_promo_untracked_leak_check(v_prev_since) -> 'leaks', '[]'::jsonb)
          ) e
         WHERE (e ->> 'ledger_id')::uuid = ANY (v_prev_ids);
      END IF;
    END IF;

    IF v_recheck_cnt = 0 AND to_regclass('public.operational_alert_events') IS NOT NULL THEN$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '8198e5c81218974fdf32bfae7cb084f1' THEN
    RAISE EXCEPTION 'PROMO_LEAK_AUDIT_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure))
       IS DISTINCT FROM 'e1489177ada7b57ee793e9dee0073686' THEN
    RAISE EXCEPTION 'PROMO_LEAK_AUDIT_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure));
  END IF;
END
$edit_promo_audit$;

DO $edit_money_line$
DECLARE
  v_def text := pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure);
  c_old constant text := $t$        WHEN 'ca_diamond_incidents' THEN$t$;
  c_new constant text := $t$        WHEN 'PromoUntrackedLeakDetected' THEN
          'Promo leak watch flagged '
          || coalesce(
               CASE WHEN coalesce(v_facts->>'leak_count', '') ~ '^[0-9]+$'
                    THEN (v_facts->>'leak_count') || ' untracked promo credit(s)' END,
               'untracked promo credit(s)'
             )
          || coalesce(
               CASE WHEN coalesce(v_facts->>'total_leak_amount', '') ~ '^[0-9]+(\.[0-9]+)?$'
                    THEN ' totaling ' || (v_facts->>'total_leak_amount') || ' chips' END,
               ''
             )
        WHEN 'ca_diamond_incidents' THEN$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '00474d0dbfad6768060e795659a3af76' THEN
    RAISE EXCEPTION 'OWNER_MONEY_LINE_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure))
       IS DISTINCT FROM 'fa399dfd0d0c6b851e8e809530e8a5d3' THEN
    RAISE EXCEPTION 'OWNER_MONEY_LINE_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure));
  END IF;
END
$edit_money_line$;

COMMIT;
