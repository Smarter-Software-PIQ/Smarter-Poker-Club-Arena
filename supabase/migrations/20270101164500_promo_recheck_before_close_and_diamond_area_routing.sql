-- Promo leak re-check before auto-resolve, per-area Diamond incident routing,
-- and Daily Money Summary PR/area visibility.
--
-- WHY.
-- 1. fn_ca_promo_run_scheduled_leak_audit() scanned a sliding 2-hour window and
--    auto-resolved PromoUntrackedLeakDetected as soon as the last leak aged past
--    2 hours - even if the underlying leak was never fixed. Re-checking the most
--    recent alert run's exact ledger_ids ensures a leak cannot silently close by
--    aging out of the window.
-- 2. fn_ca_diamond_incident_pages() keyed all DR0:health_critical incidents under
--    one rule-only dedupe key ('diamond-rule:DR0:health_critical:<ep>'), collapsing
--    unrelated areas (e.g. horse_claims at 03:35Z and trial_balance at 12:35Z on
--    2027-01-01) into one generic ca_diamond_incidents bucket.
-- 3. smarter_private.ca_owner_money_incident_line() rendered ca_diamond_incidents
--    without naming the failing area or cause, and did not surface the PR number
--    from active reliability_incident_claims.
--
-- Proof on PostgreSQL: tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
-- Law: tests/money-integrity-custody-and-promo-manifest.law.test.ts
-- @replaces-md5: public.fn_ca_promo_run_scheduled_leak_audit(integer)=572586ac38a60e9dfdd9bccf14cc6013
-- @replaces-md5: public.fn_ca_diamond_incident_pages()=b56a5a9ddeced4145b788efc49b9a540
-- @replaces-md5: smarter_private.ca_owner_money_incident_line(uuid)=9094a64848064cee7bab21b4bcb2a1d7
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure)) = '8198e5c81218974fdf32bfae7cb084f1'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_incident_pages()'::regprocedure)) = 'a8038acc3be38727a94397c43e7223d3'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure)) = '00474d0dbfad6768060e795659a3af76'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_promo_run_scheduled_leak_audit(integer)','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_incident_pages()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_incident_pages()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_incident_pages()','EXECUTE')
-- @live-proof: NOT has_function_privilege('anon','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.ca_owner_money_incident_line(uuid)','EXECUTE')
-- @probe-exempt: public.fn_ca_promo_run_scheduled_leak_audit writes scheduled audit runs and alerts; verified on PostgreSQL in tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_incident_pages is a trigger function executed on critical ca_diamond_incidents inserts; verified on PostgreSQL in tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
-- @probe-exempt: smarter_private.ca_owner_money_incident_line reads reliability_incidents and drift mirrors; verified on PostgreSQL in tests/unit/promoLeakRecheckAndDiamondAreaRouting.pg.test.ts
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit_promo_audit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure);
  c_old1 constant text := $t$  v_recount     jsonb;
BEGIN$t$;
  c_new1 constant text := $t$  v_recount     jsonb;
  v_prev_since  timestamptz;
  v_prev_ids    uuid[];
  v_recheck_cnt integer := 0;
BEGIN$t$;
  c_old2 constant text := $t$  ELSE
    IF to_regclass('public.operational_alert_events') IS NOT NULL THEN$t$;
  c_new2 constant text := $t$  ELSE
    -- RE-CHECK BEFORE AUTO-RESOLVE (2027-01-01): a leak that merely aged out of the 2-hour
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
  c_old3 constant text := $t$    'window_since', v_since,
    'unlock_recount', v_recount
  );$t$;
  c_new3 constant text := $t$    'window_since', v_since,
    'recheck_still_untracked', v_recheck_cnt,
    'unlock_recount', v_recount
  );$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '572586ac38a60e9dfdd9bccf14cc6013' THEN
    RAISE EXCEPTION 'PROMO_LEAK_AUDIT_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(replace(replace(v_def, c_old1, c_new1), c_old2, c_new2), c_old3, c_new3);
  IF md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure))
       IS DISTINCT FROM '8198e5c81218974fdf32bfae7cb084f1' THEN
    RAISE EXCEPTION 'PROMO_LEAK_AUDIT_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure));
  END IF;
END
$edit_promo_audit$;

DO $edit_diamond_pages$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_incident_pages()'::regprocedure);
  c_old1 constant text := $t$  v_found   text;$t$;
  c_new1 constant text := $t$  v_found   text;
  v_areas   text := '';$t$;
  c_old2 constant text := $t$  SELECT count(*) + 1 INTO v_episode
    FROM public.ca_drift_incidents d
   WHERE d.source = 'ca_diamond_incidents'
     AND d.status = 'resolved'
     AND d.metadata->>'rule' = NEW.rule;$t$;
  c_new2 constant text := $t$  SELECT COALESCE(
           string_agg(DISTINCT regexp_replace(lower(COALESCE(a->>'area', '')), '[^a-z0-9]+', '_', 'g'), ',' ORDER BY regexp_replace(lower(COALESCE(a->>'area', '')), '[^a-z0-9]+', '_', 'g')),
           ''
         )
    INTO v_areas
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.detail->'detail') = 'array'
                                   THEN NEW.detail->'detail' ELSE '[]'::jsonb END) a
   WHERE NULLIF(btrim(COALESCE(a->>'area', '')), '') IS NOT NULL;

  SELECT count(*) + 1 INTO v_episode
    FROM public.ca_drift_incidents d
   WHERE d.source = 'ca_diamond_incidents'
     AND d.status = 'resolved'
     AND d.metadata->>'rule' = NEW.rule
     AND COALESCE(d.metadata->>'areas', '') = v_areas;$t$;
  c_old3 constant text := $t$    p_dedupe_key      => 'diamond-rule:' || NEW.rule || ':' || v_episode::text,$t$;
  c_new3 constant text := $t$    p_dedupe_key      => 'diamond-rule:' || NEW.rule || CASE WHEN v_areas <> '' THEN ':' || v_areas ELSE '' END || ':' || v_episode::text,$t$;
  c_old4 constant text := $t$                           'rule', NEW.rule,$t$;
  c_new4 constant text := $t$                           'rule', NEW.rule,
                           'areas', NULLIF(v_areas, ''),$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'b56a5a9ddeced4145b788efc49b9a540' THEN
    RAISE EXCEPTION 'DIAMOND_INCIDENT_PAGES_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(replace(replace(replace(v_def, c_old1, c_new1), c_old2, c_new2), c_old3, c_new3), c_old4, c_new4);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_incident_pages()'::regprocedure))
       IS DISTINCT FROM 'a8038acc3be38727a94397c43e7223d3' THEN
    RAISE EXCEPTION 'DIAMOND_INCIDENT_PAGES_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_incident_pages()'::regprocedure));
  END IF;
END
$edit_diamond_pages$;

DO $edit_money_line$
DECLARE
  v_def text := pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure);
  c_old1 constant text := $t$      WHEN EXISTS (SELECT 1 FROM smarter_private.reliability_incident_claims c
                    WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()) THEN 'An agent is working on it.'$t$;
  c_new1 constant text := $t$      WHEN EXISTS (SELECT 1 FROM smarter_private.reliability_incident_claims c
                    WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()) THEN
        COALESCE(
          (SELECT 'An agent is working on it (PR #' || regexp_replace(btrim(c.pull_request), '^#', '') || ').'
             FROM smarter_private.reliability_incident_claims c
            WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()
              AND NULLIF(btrim(c.pull_request), '') IS NOT NULL
            ORDER BY c.claimed_at DESC LIMIT 1),
          'An agent is working on it.'
        )$t$;
  c_old2 constant text := $t$        WHEN 'ledger_invariant.refused' THEN
          'The chip ledger guard refused an unbalanced '
          || replace(coalesce(nullif(v_facts->>'store', ''), nullif(v_facts->>'account_key', ''), 'balance'), '_', ' ')
          || ' write (no chips persisted)'
        ELSE NULL END;$t$;
  c_new2 constant text := $t$        WHEN 'ledger_invariant.refused' THEN
          'The chip ledger guard refused an unbalanced '
          || replace(coalesce(nullif(v_facts->>'store', ''), nullif(v_facts->>'account_key', ''), 'balance'), '_', ' ')
          || ' write (no chips persisted)'
        WHEN 'ca_diamond_incidents' THEN
          'Diamond accounting watch flagged '
          || coalesce(
               nullif(replace(v_drift_meta->>'areas', ',', ', '), ''),
               nullif(v_drift_meta->>'rule', ''),
               'a critical check'
             )
          || coalesce(
               CASE WHEN nullif(v_drift_cause, '') IS NOT NULL
                    THEN ' (' || left(v_drift_cause, 140) || ')' END,
               ''
             )
        ELSE NULL END;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '9094a64848064cee7bab21b4bcb2a1d7' THEN
    RAISE EXCEPTION 'OWNER_MONEY_LINE_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(replace(v_def, c_old1, c_new1), c_old2, c_new2);
  IF md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure))
       IS DISTINCT FROM '00474d0dbfad6768060e795659a3af76' THEN
    RAISE EXCEPTION 'OWNER_MONEY_LINE_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure));
  END IF;
END
$edit_money_line$;

COMMIT;
