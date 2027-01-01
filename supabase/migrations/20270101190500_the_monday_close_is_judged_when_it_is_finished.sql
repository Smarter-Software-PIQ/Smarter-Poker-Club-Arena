-- 20270101190500_the_monday_close_is_judged_when_it_is_finished.sql
--
-- THE MONDAY CLOSE IS JUDGED WHEN IT IS FINISHED (2027-01-01). Installs after
-- 20270101185500_a_promo_leak_takes_the_one_door_to_the_owner, and refuses without it.
--
-- WHAT WAS TRUE. On Monday December 28 at 4:37 AM Central the close check told him
-- "Club rakeback documents total 0.00 but the union-to-clubs round paid 262,248.51",
-- and at 5:07 AM that it matched. Nothing was ever wrong. The players were paid at
-- 4:26, the four documents were delivered at 4:38:00 (accounting_invoice_deliveries),
-- one minute after the check, and the close itself finished at 8:17 AM
-- (union_accounting_runs). The three Mondays before, the documents went out at 4:12.
-- 20261229141500 added a wait for a run of each member club. A club in a union has no
-- run of its own, so that wait always lasted two hours and then judged an unfinished
-- close: a close like December 28's with late documents would have said it again at 6:07.
--
-- WHAT THIS CHANGES (no chips, payouts, invoices or statements):
--   Nothing is judged until the union's own run for the week is complete.
--   A close that is not complete at 10 AM is a finding of its own, and the only one.
--   What does not add up is filed as a money finding. The gate reads the same check
--     again 30 seconds later, and only what still stands reaches him.
--   The message that it matches now is gone. The finding closes on that reading.
--   fn_weekly_close_check_ran, which says the check itself is not running, does the same.
--
-- Messenger: this file sends nothing. It removes the all-clear.
--
-- @replaces-md5: smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)=0ea14ac2db380eb8948be98c4325fc5a
-- @replaces-md5: smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)=466ba6958205b75bc6f489e4cef1b741
-- @replaces-md5: smarter_private.weekly_close_check_payouts(uuid,timestamptz)=3a22a8d34a5b28fa8c2f87f91b0cf934
-- @replaces-md5: public.fn_weekly_close_check_ran(timestamptz)=f675b8c40af2f45f30938fa290d565ed
-- @replaces-md5: public.fn_ca_incident_notify(uuid,text,text,boolean)=8b236477e18c7d206a87ba12693a47de
-- @replaces-md5: smarter_private.ca_money_second_look_after(text,jsonb)=bac6b9f26d77b3afda17edb3620993a1
-- @replaces-md5: smarter_private.ca_money_finding_read(public.ca_drift_incidents)=ec25ac358538018f1544974bd0fa9049
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)'::regprocedure)) = '0c799630543049b4dfbc7b91d1381ce0'
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure)) = '89181b47a7f543fca7e17bd67462e7b5'
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_close_check_payouts(uuid,timestamptz)'::regprocedure)) = '887d46437214c2d8937369409f1ed8f8'
-- @live-proof: md5(pg_get_functiondef('public.fn_weekly_close_check_ran(timestamptz)'::regprocedure)) = '1b68a0efef5b23fce79183dda0970027'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure)) = '0af49d61d587e524b5d8494f4acd4b32'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure)) = '3f08ee56afbb8aeccc55319022d144ec'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure)) = 'c217817ef4c5bb4e164de02df01678fc'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  IF to_regprocedure('smarter_private.ca_money_page_gate(public.ca_drift_incidents,text,text,boolean)') IS NULL
     OR strpos(pg_get_functiondef('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure), 'promo_job:untracked_leak') = 0 THEN
    RAISE EXCEPTION 'THE_MONDAY_CLOSE_IS_JUDGED_WHEN_FINISHED_20270101: install 20270101185500_a_promo_leak_takes_the_one_door_to_the_owner first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)', '0ea14ac2db380eb8948be98c4325fc5a'),
    ('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)', '466ba6958205b75bc6f489e4cef1b741'),
    ('smarter_private.weekly_close_check_payouts(uuid,timestamptz)', '3a22a8d34a5b28fa8c2f87f91b0cf934'),
    ('public.fn_weekly_close_check_ran(timestamptz)', 'f675b8c40af2f45f30938fa290d565ed'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '8b236477e18c7d206a87ba12693a47de'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', 'bac6b9f26d77b3afda17edb3620993a1'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'ec25ac358538018f1544974bd0fa9049')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'THE_MONDAY_CLOSE_IS_JUDGED_WHEN_FINISHED_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

CREATE FUNCTION pg_temp.ca_weekly_close_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'THE_MONDAY_CLOSE_IS_JUDGED_WHEN_FINISHED_20270101: anchor % of % is not there once', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

ALTER TABLE smarter_private.weekly_close_checks DROP CONSTRAINT weekly_close_checks_part_check;
ALTER TABLE smarter_private.weekly_close_checks ADD CONSTRAINT weekly_close_checks_part_check
  CHECK (part = ANY (ARRAY['payouts'::text, 'square_ups'::text, 'square_up_delivery'::text, 'agent_statements'::text, 'close'::text])) NOT VALID;
ALTER TABLE smarter_private.weekly_close_checks VALIDATE CONSTRAINT weekly_close_checks_part_check;
COMMENT ON COLUMN smarter_private.weekly_close_checks.messaged_at IS
  'Written until 2027-01-01, when this check posted to the owner itself. Since then smarter_private.ca_money_second_readings says who was told.';

-- The week is closed when the union's own run says so. The documents, the square-ups
-- and the statements are all sent before it does.
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_finished(p_union uuid, p_period_end timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.union_accounting_runs r
                  WHERE r.scope_kind = 'union' AND r.scope_id = p_union AND r.period_end = p_period_end AND r.status = 'complete');
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_finished(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- A close that never finishes is itself a finding. It says how far the close came.
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_check_finished(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH run AS (
    SELECT (SELECT r.status FROM public.union_accounting_runs r
             WHERE r.scope_kind = 'union' AND r.scope_id = p_union AND r.period_end = p_period_end ORDER BY r.started_at DESC LIMIT 1) AS status,
           (SELECT sum(r.attempts) FROM public.union_accounting_runs r
             WHERE r.scope_kind = 'union' AND r.scope_id = p_union AND r.period_end = p_period_end) AS attempts,
           smarter_private.weekly_close_finished(p_union, p_period_end) AS finished,
           ARRAY(SELECT DISTINCT s.round_no FROM public.union_settlement_rounds s
                  WHERE s.union_id = p_union AND s.period_end = p_period_end ORDER BY 1) AS rounds
  )
  SELECT jsonb_build_object('ready', true, 'all_match', finished,
    'counts', jsonb_build_object('run', COALESCE(status, 'not started'), 'attempts', COALESCE(attempts, 0), 'rounds', to_jsonb(rounds)),
    'findings', CASE WHEN finished THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('check', 'close_not_finished', 'scope', 'union', 'count', 1,
      'summary', format('The close was due at 4:00 AM Central and has not finished. Club rakeback %s, agent rakeback %s, player rakeback %s, square-ups %s. Its figures are not compared until it has.',
        CASE WHEN 1 = ANY (rounds) THEN 'is paid' ELSE 'is not paid' END, CASE WHEN 2 = ANY (rounds) THEN 'is paid' ELSE 'is not paid' END,
        CASE WHEN 3 = ANY (rounds) THEN 'is paid' ELSE 'is not paid' END, CASE WHEN 4 = ANY (rounds) THEN 'are issued' ELSE 'are not issued' END))) END)
    FROM run;
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_check_finished(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- One part of one week, read now: what the gate asks before he is told.
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_part_now(p_union uuid, p_period_end timestamptz, p_part text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_part = 'close' THEN RETURN smarter_private.weekly_close_check_finished(p_union, p_period_end); END IF;
  IF p_part = 'not_running' THEN
    RETURN jsonb_build_object('ready', true, 'all_match', EXISTS (SELECT 1 FROM smarter_private.weekly_close_checks w
      WHERE w.union_id = p_union AND w.period_end = p_period_end AND w.checked_at > clock_timestamp() - interval '2 hours'));
  END IF;
  IF NOT smarter_private.weekly_close_finished(p_union, p_period_end) THEN
    RETURN jsonb_build_object('ready', false, 'reason', 'the close is no longer finished');
  END IF;
  RETURN CASE p_part
    WHEN 'payouts' THEN smarter_private.weekly_close_check_payouts(p_union, p_period_end)
    WHEN 'square_ups' THEN smarter_private.weekly_close_check_square_ups(p_union, p_period_end)
    WHEN 'agent_statements' THEN smarter_private.weekly_close_check_agent_statements(p_union, p_period_end)
    WHEN 'square_up_delivery' THEN jsonb_build_object('ready', true,
      'all_match', smarter_private.weekly_square_up_delivery_check(p_union, p_period_end) -> 'all_delivered')
    ELSE jsonb_build_object('ready', false, 'reason', 'no such part of the close') END;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_part_now(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;

-- Closes the findings of one part, all of them or all but p_keep. Nobody is messaged.
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_findings_close(p_union uuid, p_period_end timestamptz, p_part text, p_keep text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id uuid;
  v_n integer := 0;
BEGIN
  FOR v_id IN SELECT i.id FROM public.ca_drift_incidents i
               WHERE i.source = 'weekly-close:' || p_part AND i.status <> 'resolved' AND i.union_id = p_union
                 AND (i.metadata ->> 'period_end')::timestamptz = p_period_end AND i.dedupe_key IS DISTINCT FROM p_keep
  LOOP
    PERFORM public.fn_ca_incident_action(v_id, 'resolve',
      CASE WHEN p_keep IS NULL THEN 'The Monday close check read this part again and it matches.' ELSE 'The Monday close check now finds a different set of differences.' END, NULL,
      CASE WHEN p_keep IS NULL THEN 'The Monday close check read the same part of the same week again and every figure agrees.'
           ELSE 'The same part of the same week now fails other checks, which are filed as a finding of their own.' END,
      CASE WHEN p_keep IS NULL THEN 'verified: weekly_close_checks ' || p_part || ' of ' || p_period_end::text || ' matches'
           ELSE 'no-change-needed: replaced by ' || p_keep END);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
EXCEPTION WHEN OTHERS THEN
  -- The reading is kept whatever happens to its finding; the next run closes it.
  RAISE WARNING 'a finding of the Monday close was not closed: %', SQLERRM;
  RETURN 0;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_findings_close(uuid, timestamptz, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_record(p_union uuid, p_period_end timestamp with time zone, p_part text, p_result jsonb, p_send boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  prev smarter_private.weekly_close_checks%ROWTYPE; v_match boolean := COALESCE((p_result->>'all_match')::boolean,false);
  v_sig text; v_key text; v_finding text; v_union_name text; v_label text; v_says text;
BEGIN
  SELECT u.name INTO v_union_name FROM public.unions u WHERE u.id=p_union;
  v_label := CASE p_part WHEN 'payouts' THEN 'Rakeback Payouts' WHEN 'square_ups' THEN 'Union Square-Ups' WHEN 'agent_statements' THEN 'Agent Statements' WHEN 'close' THEN 'The Close' ELSE 'Square-Up Delivery' END;
  SELECT string_agg((x->>'check')||':'||(x->>'scope'),',' ORDER BY (x->>'check')||':'||(x->>'scope')) INTO v_sig
    FROM jsonb_array_elements(COALESCE(p_result->'findings','[]'::jsonb)) x;
  v_key := 'close-check:'||to_char(p_period_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI"Z"')||':'||p_union::text||':'||p_part;
  SELECT * INTO prev FROM smarter_private.weekly_close_checks w WHERE w.period_end=p_period_end AND w.union_id=p_union AND w.part=p_part;
  IF NOT p_send THEN
    RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,'findings',p_result->'findings','counts',p_result->'counts');
  END IF;

  INSERT INTO smarter_private.weekly_close_checks AS w(period_end,union_id,part,all_match,counts,findings,findings_signature)
  VALUES(p_period_end,p_union,p_part,v_match,COALESCE(p_result->'counts','{}'::jsonb),COALESCE(p_result->'findings','[]'::jsonb),v_sig)
  ON CONFLICT (period_end,union_id,part) DO UPDATE
    SET checked_at=clock_timestamp(), all_match=EXCLUDED.all_match, counts=EXCLUDED.counts, findings=EXCLUDED.findings,
        findings_signature=EXCLUDED.findings_signature;

  IF NOT v_match THEN
    BEGIN
      PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckMismatch', 'firing', 'critical',
        jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id',p_union,'period_end',p_period_end,'part',p_part,'findings',p_result->'findings','counts',p_result->'counts',
          'summary',format('Monday close check: %s for %s, week of %s, do not add up (%s finding(s)).',v_label,v_union_name,
            smarter_private.weekly_close_week_label(p_period_end),jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)))));
      UPDATE public.operational_alert_events ev SET status='firing', severity='critical'
       WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND (ev.status<>'firing' OR ev.severity IS DISTINCT FROM 'critical');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    -- THE ONE DOOR (2027-01-01). This posted to the owner on one reading. It files one
    -- finding for what was found, by its checks, and sends nothing: the gate reads the
    -- same check again first. A different set of checks is another finding.
    v_finding := 'weekly-close:'||p_union::text||':'||to_char(p_period_end AT TIME ZONE 'UTC','YYYY-MM-DD')||':'||p_part||':'||left(md5(COALESCE(v_sig,'')),8);
    PERFORM smarter_private.weekly_close_findings_close(p_union, p_period_end, p_part, v_finding);
    SELECT string_agg(x->>'summary', ' ' ORDER BY ord) INTO v_says
      FROM jsonb_array_elements(p_result->'findings') WITH ORDINALITY AS t(x,ord) WHERE ord<=3;
    PERFORM public.fn_ca_raise_drift_incident(
      p_source => 'weekly-close:'||p_part, p_classification => 'settlement_error', p_severity => 'critical',
      p_dedupe_key => v_finding, p_layer => 'settlement', p_entity_type => 'weekly_close', p_entity_id => p_union, p_union_id => p_union,
      p_discrepancy => (SELECT NULLIF(max(abs((x->>'amount')::numeric)),0) FROM jsonb_array_elements(p_result->'findings') x WHERE jsonb_typeof(x->'amount')='number'),
      p_suspected_cause => format('Monday close, %s, week of %s: %s%s', v_label, smarter_private.weekly_close_week_label(p_period_end), v_says,
        CASE WHEN jsonb_array_length(p_result->'findings')>3 THEN ' And '||(jsonb_array_length(p_result->'findings')-3)||' more.' ELSE '' END),
      p_metadata => jsonb_build_object('union_id',p_union,'period_end',p_period_end,'part',p_part,'rows',p_result->'findings',
        'row_count',(SELECT sum(COALESCE((x->>'count')::numeric,1)) FROM jsonb_array_elements(p_result->'findings') x)));
    UPDATE smarter_private.weekly_close_checks SET flagged_at=COALESCE(flagged_at,now()), resolved_at=NULL
     WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
  ELSIF prev.period_end IS NOT NULL AND prev.all_match IS FALSE THEN
    UPDATE public.operational_alert_events ev
       SET status='resolved', payload=ev.payload||jsonb_build_object('resolved_at',now(),'resolution','the next Monday close check matched the books')
     WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND ev.status='firing';
    UPDATE smarter_private.weekly_close_checks SET resolved_at=now() WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
  END IF;
  -- It matches: the finding closes on this reading, and nobody is messaged.
  IF v_match THEN PERFORM smarter_private.weekly_close_findings_close(p_union, p_period_end, p_part, NULL); END IF;
  RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,
    'findings',jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)));
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_record(uuid, timestamptz, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_weekly_close_check_ran(p_now timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  e timestamptz := public.fn_union_week_start(p_now);
  v_due timestamptz := public.fn_union_accounting_run_at(e);
  u record;
  v_last timestamptz;
  v_key text;
  v_open boolean;
  v_silent integer := 0;
  v_says text;
BEGIN
  IF p_now < v_due + interval '7 hours' OR p_now >= v_due + interval '6 days' THEN
    RETURN jsonb_build_object('ok', true, 'due', false);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('weekly-close-check-ran', 0)) THEN
    RETURN jsonb_build_object('ok', true, 'due', true, 'skipped', 'already_running');
  END IF;
  FOR u IN SELECT un.id, un.name FROM public.unions un
            WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = un.id) ORDER BY un.id
  LOOP
    SELECT max(w.checked_at) INTO v_last FROM smarter_private.weekly_close_checks w WHERE w.union_id = u.id AND w.period_end = e;
    v_key := 'close-check-ran:' || to_char(e AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || u.id::text;
    v_open := EXISTS (SELECT 1 FROM public.operational_alert_events ev
                       WHERE ev.source = 'weekly-payout' AND ev.event_key = v_key AND ev.status = 'firing');
    IF v_last IS NOT NULL AND v_last > p_now - interval '2 hours' THEN
      IF v_open THEN
        PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckNotRunning', 'resolved', 'critical',
          jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id', u.id, 'period_end', e, 'last_checked_at', v_last, 'resolved_at', p_now, 'summary', 'The Monday close check is running again.'));
      END IF;
      PERFORM smarter_private.weekly_close_findings_close(u.id, e, 'not_running', NULL);
      CONTINUE;
    END IF;
    v_silent := v_silent + 1;
    v_says := format('The Monday close check for %s has not run%s, so nobody has compared this week''s payouts and invoices with the books. It does not mean a number is wrong.', u.name,
      CASE WHEN v_last IS NULL THEN ' this week' ELSE ' since ' || to_char(v_last AT TIME ZONE 'America/Chicago', 'Dy Mon FMDD FMHH12:MI AM') || ' Chicago time' END);
    -- The one door (2027-01-01): filed as a finding, and read again before he hears of it.
    PERFORM public.fn_ca_raise_drift_incident(
      p_source => 'weekly-close:not_running', p_classification => 'settlement_error', p_severity => 'critical',
      p_dedupe_key => 'weekly-close:' || u.id::text || ':' || to_char(e AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':not_running',
      p_layer => 'settlement', p_entity_type => 'weekly_close', p_entity_id => u.id, p_union_id => u.id, p_suspected_cause => v_says,
      p_metadata => jsonb_build_object('union_id', u.id, 'period_end', e, 'part', 'not_running', 'last_checked_at', v_last, 'row_count', 1,
        'rows', jsonb_build_array(jsonb_build_object('check', 'check_not_running', 'scope', 'union', 'count', 1, 'summary', v_says))));
    CONTINUE WHEN v_open;
    PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckNotRunning', 'firing', 'critical',
      jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id', u.id, 'period_end', e, 'last_checked_at', v_last,
        'summary', format('The Monday close check for %s has not run%s. Job: weekly-close-check (pg_cron, :07 and :37).', u.name,
          CASE WHEN v_last IS NULL THEN ' this week' ELSE ' since ' || to_char(v_last AT TIME ZONE 'America/Chicago', 'Dy Mon FMDD FMHH12:MI AM') || ' Chicago Time' END)));
  END LOOP;
  RETURN jsonb_build_object('ok', v_silent = 0, 'due', true, 'period_end', e, 'silent', v_silent);
END $function$;
REVOKE ALL ON FUNCTION public.fn_weekly_close_check_ran(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_weekly_close_check_ran(timestamptz) TO service_role;

SELECT pg_temp.ca_weekly_close_subst('smarter_private.weekly_close_check_payouts(uuid,timestamptz)'::regprocedure,
  ARRAY[$o0$  -- Union settlement rounds 1..3 finish before every member club's standalone
  -- weekly_club_accounting run has written its weekly_club_rakeback_documents row
  -- (Monday 2026-12-28 #465029: union rounds finished by 10:36Z while clubs were
  -- still closing through 11:16Z). Wait up to 2 hours past the week's due time
  -- for all non-certification member clubs to complete their club accounting run;
  -- past 2 hours, evaluate and report any missing club document as a critical mismatch.
  IF r1.id IS NOT NULL
     AND now() < public.fn_union_accounting_run_at(p_period_end) + interval '2 hours'
     AND EXISTS (
       SELECT 1
         FROM public.union_clubs uc
        WHERE uc.union_id = p_union
          AND NOT COALESCE(smarter_private.fn_accounting_party_is_certification_only('club', uc.club_id), false)
          AND NOT EXISTS (
            SELECT 1
              FROM public.union_accounting_runs uar
             WHERE uar.scope_kind = 'club'
               AND uar.scope_id = uc.club_id
               AND uar.period_end = p_period_end
               AND uar.status = 'complete'
          )
     ) THEN
    RETURN jsonb_build_object('ready',false,'reason','club_documents_pending');
  END IF;

$o0$],
  ARRAY[$n0$  -- ONLY A FINISHED CLOSE IS JUDGED (2027-01-01). The players are paid before the
  -- clubs' rakeback documents are sent: on December 28 this read 0.00 at 4:37 AM and
  -- the four documents went out at 4:38. The wait asked each member club for a run of
  -- its own, which a club in a union never has, and after two hours judged anyway.
  IF NOT smarter_private.weekly_close_finished(p_union, p_period_end) THEN
    RETURN jsonb_build_object('ready',false,'reason','close_not_finished');
  END IF;

$n0$]);

SELECT pg_temp.ca_weekly_close_subst('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure,
  ARRAY[$o0$  e timestamptz := public.fn_union_week_start(p_now); v_due timestamptz; v_ready3 boolean; v_ready4 boolean;$o0$, $o1$-- square-up in Messenger. Anything that does not add up is posted to the union
-- owner in Messenger and raised as a critical Production Alert (the next daily
-- digest picks up a new critical alert type); a failing part is re-checked
-- every run and the owner is told when it matches. On Monday, once rakeback is$o1$, $o2$    IF v_ready3 THEN
      r := smarter_private.weekly_close_check_payouts(u.id, e);$o2$, $o3$    IF v_ready4 THEN
      r := smarter_private.weekly_close_check_square_ups(u.id, e);$o3$, $o4$    IF p_now >= v_due + interval '6 hours' THEN
      v_del :=$o4$, $o5$    IF p_now >= v_due + interval '6 hours' AND e >=$o5$],
  ARRAY[$n0$  e timestamptz := public.fn_union_week_start(p_now); v_due timestamptz; v_ready3 boolean; v_ready4 boolean; v_finished boolean;$n0$, $n1$-- square-up in Messenger. Nothing is judged until the week's union run is complete,
-- and a close that is not complete by 10 AM is itself a finding (2027-01-01). What
-- does not add up is filed as a money finding, read again before the owner hears of
-- it, and closed without a message when it matches. On Monday, once rakeback is$n1$, $n2$    v_finished := smarter_private.weekly_close_finished(u.id, e);
    IF p_now >= v_due + interval '6 hours' THEN
      v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'close', smarter_private.weekly_close_check_finished(u.id, e), p_send);
    END IF;

    IF v_finished AND v_ready3 THEN
      r := smarter_private.weekly_close_check_payouts(u.id, e);$n2$, $n3$    IF v_finished AND v_ready4 THEN
      r := smarter_private.weekly_close_check_square_ups(u.id, e);$n3$, $n4$    IF v_finished AND p_now >= v_due + interval '6 hours' THEN
      v_del :=$n4$, $n5$    IF v_finished AND p_now >= v_due + interval '6 hours' AND e >=$n5$]);

SELECT pg_temp.ca_weekly_close_subst('public.fn_ca_incident_notify(uuid,text,text,boolean)'::regprocedure,
  ARRAY[$o0$starts_with(COALESCE(inc.source, ''), 'fn_ca_conservation_sweep:');$o0$, $o1$  ELSIF v_is_liveness AND COALESCE(inc.discrepancy_amount, 0) = 0 THEN
    /* Say what was actually found.$o1$],
  ARRAY[$n0$starts_with(COALESCE(inc.source, ''), 'fn_ca_conservation_sweep:')
    OR starts_with(COALESCE(inc.source, ''), 'weekly-close:') OR COALESCE(inc.source, '') = 'ca_daily_attestation';$n0$, $n1$  ELSIF starts_with(COALESCE(inc.source, ''), 'weekly-close:') OR COALESCE(inc.source, '') = 'ca_daily_attestation' THEN
    /* These say what they found, which figures and when, in their own words. */
    body := format('%s | %s', upper(inc.severity), inc.suspected_cause);
  ELSIF v_is_liveness AND COALESCE(inc.discrepancy_amount, 0) = 0 THEN
    /* Say what was actually found.$n1$]);

SELECT pg_temp.ca_weekly_close_subst('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure,
  ARRAY[$o0$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
$o0$],
  ARRAY[$n0$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
    WHEN starts_with(p_source, 'weekly-close:') AND p_metadata ?& ARRAY['union_id', 'period_end', 'part'] THEN interval '30 seconds'
$n0$]);

SELECT pg_temp.ca_weekly_close_subst('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure,
  ARRAY[$o0$  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$o0$],
  ARRAY[$n0$  IF starts_with(p_inc.source, 'weekly-close:') AND p_inc.metadata ?& ARRAY['union_id', 'period_end', 'part'] THEN
    -- The same part of the same week. Any mismatch stands: another check of the part
    -- that fails now is not good news about the first.
    v_rows := smarter_private.weekly_close_part_now((p_inc.metadata ->> 'union_id')::uuid, (p_inc.metadata ->> 'period_end')::timestamptz, p_inc.metadata ->> 'part');
    IF (v_rows ->> 'ready')::boolean IS NOT TRUE THEN
      RETURN jsonb_build_object('state', 'unreadable', 'why', COALESCE(v_rows ->> 'reason', 'this part of the close cannot be read'));
    END IF;
    RETURN CASE WHEN (v_rows ->> 'all_match')::boolean THEN jsonb_build_object('state', 'gone') ELSE jsonb_build_object('state', 'stands') END;
  END IF;

  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$n0$]);

DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_incident_notify', 'migration 20270101190500_the_monday_close_is_judged_when_it_is_finished');
END $declare$;

-- @probe-for: smarter_private.weekly_close_finished
-- @probe-for: smarter_private.weekly_close_check_finished
-- @probe-for: smarter_private.weekly_close_part_now
-- @probe-for: smarter_private.weekly_close_findings_close
-- @probe-for: smarter_private.weekly_close_check_payouts
-- @probe-for: smarter_private.weekly_close_tick
-- @probe-for: smarter_private.ca_money_second_look_after
-- @probe-for: smarter_private.ca_money_finding_read
-- @probe-for: public.fn_ca_incident_notify
-- @probe-exempt: smarter_private.weekly_close_record files findings about a real week; run on PostgreSQL in tests/unit/theMondayCloseIsJudgedWhenFinished.pg.test.ts
-- @probe-exempt: public.fn_weekly_close_check_ran files findings about a real week; run on PostgreSQL in tests/unit/theMondayCloseIsJudgedWhenFinished.pg.test.ts
DO $probe$
DECLARE
  -- A week of 1970: nothing of it exists, so nothing live is read or judged.
  c_week CONSTANT timestamptz := '1970-01-05 08:00:00+00';
  v_union uuid := gen_random_uuid();
  v_inc public.ca_drift_incidents;
  v_read jsonb;
BEGIN
  IF smarter_private.weekly_close_finished(v_union, c_week)
     OR smarter_private.weekly_close_check_finished(v_union, c_week) #>> '{findings,0,check}' IS DISTINCT FROM 'close_not_finished'
     OR (smarter_private.weekly_close_check_payouts(v_union, c_week) ->> 'ready')::boolean
     OR (smarter_private.weekly_close_part_now(v_union, c_week, 'payouts') ->> 'ready')::boolean
     OR smarter_private.weekly_close_findings_close(v_union, c_week, 'payouts', NULL) <> 0 THEN
    RAISE EXCEPTION 'a close that is not finished was judged';
  END IF;
  v_inc.source := 'weekly-close:close';
  v_inc.metadata := jsonb_build_object('union_id', v_union, 'period_end', c_week, 'part', 'close');
  v_read := smarter_private.ca_money_finding_read(v_inc);
  IF v_read ->> 'state' IS DISTINCT FROM 'stands'
     OR smarter_private.ca_money_second_look_after(v_inc.source, v_inc.metadata) IS DISTINCT FROM interval '30 seconds' THEN
    RAISE EXCEPTION 'the Monday close cannot be read a second time: %', v_read;
  END IF;
  -- Before the week is due it does nothing at all.
  IF smarter_private.weekly_close_tick(c_week + interval '1 hour', false, false, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'the Monday close check ran before its time';
  END IF;
  PERFORM public.fn_ca_incident_notify(gen_random_uuid(), 'notified', 'probe', false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.weekly_close_record(uuid,timestamptz,text,jsonb,boolean)', '0c799630543049b4dfbc7b91d1381ce0'),
    ('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)', '89181b47a7f543fca7e17bd67462e7b5'),
    ('smarter_private.weekly_close_check_payouts(uuid,timestamptz)', '887d46437214c2d8937369409f1ed8f8'),
    ('public.fn_weekly_close_check_ran(timestamptz)', '1b68a0efef5b23fce79183dda0970027'),
    ('public.fn_ca_incident_notify(uuid,text,text,boolean)', '0af49d61d587e524b5d8494f4acd4b32'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', '3f08ee56afbb8aeccc55319022d144ec'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'c217817ef4c5bb4e164de02df01678fc')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'THE_MONDAY_CLOSE_IS_JUDGED_WHEN_FINISHED_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
