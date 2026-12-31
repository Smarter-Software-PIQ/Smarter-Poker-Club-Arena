CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  a jsonb := '[]'::jsonb;
  v numeric; v2 numeric; avg7 numeric; t text; r record; v_elig numeric;
  v_source_events jsonb;
  v_credit_count numeric; v_credit_unbacked numeric;
  v_drift_ids jsonb;
  prev jsonb;
  s timestamptz := (p_day::timestamp AT TIME ZONE 'America/Chicago');
  e timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
BEGIN
  SELECT metrics INTO prev FROM public.sp_daily_metrics WHERE day = p_day - 1;

  -- Money not reconciling
  v := (p_metrics#>>'{money,supply_unexplained}')::numeric;
  IF COALESCE(v,0) <> 0 THEN
    a := a || jsonb_build_object('rule','money_not_reconciling','severity','critical',
      'title', format('Chip supply has %s unexplained chips', to_char(v,'FM999,999,999,990.00')), 'detail', jsonb_build_object('unexplained', v));
  END IF;
  v := (p_metrics#>>'{health,ledger_findings}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    a := a || jsonb_build_object('rule','ledger_findings','severity','critical',
      'title', format('%s new ledger invariant findings', v), 'detail', jsonb_build_object('count', v));
  END IF;
  v := (p_metrics#>>'{money,ledger_rake_utc_day}')::numeric; v2 := (p_metrics#>>'{money,rollup_rake_utc_day}')::numeric;
  IF v IS NOT NULL AND v2 IS NOT NULL AND abs(v - v2) > 1 THEN
    a := a || jsonb_build_object('rule','rake_rollup_mismatch','severity','warning',
      'title', format('Rake rollup (%s) does not match the ledger (%s)', v2, v), 'detail', jsonb_build_object('ledger', v, 'rollup', v2));
  END IF;

  -- Critical alert types that are brand new this week, or at least doubled and
  -- firing 10+ times. One grouped item; every one of these alerts is already
  -- in the fleet's inbox, so this item is not dispatched again.
  -- One bounded history pass. A correlated NOT EXISTS below an OR can
  -- rescan the large inbox once per current alert inside this PL/pgSQL call.
  WITH original_inbox AS MATERIALIZED (
    SELECT id,alertname,received_at,investigation_status,
           NOT (COALESCE(investigation_status='test',false) OR COALESCE(payload->'drill'='true'::jsonb,false)) AS production_observation,
           NOT COALESCE(((source LIKE 'local.%-runtime' OR source = 'engine-crash-alarm') AND status='resolved' AND jsonb_typeof(payload->'resolves')='string') OR (source='openclaw' AND status='resolved' AND NOT (payload ? 'resolved_at') AND (jsonb_typeof(payload->'resolves')='string' OR COALESCE(payload->>'message','') ~* ('(^' || chr(9989) || '|\yRECOVERED\y)'))),false) AS failure_observation
      FROM public.operational_alert_events
     WHERE received_at >= s - interval '7 days' AND received_at < e
       AND severity='critical'
       AND payload->>'snapshot_kind' IS DISTINCT FROM 'update_new'
  ), history AS MATERIALIZED (
    SELECT alertname,
           count(*) FILTER (WHERE received_at >= s - interval '1 day'
                            AND investigation_status IS DISTINCT FROM 'informational') AS prior
      FROM original_inbox
     WHERE received_at < s AND failure_observation AND production_observation
     GROUP BY alertname
  ), prior_day AS (
    -- Keep the prior query's NULL-name-to-unknown counting semantics.
    SELECT COALESCE(alertname,'unknown') alertname, sum(prior) prior
      FROM history GROUP BY COALESCE(alertname,'unknown')
  ), source_day AS MATERIALIZED (
    SELECT COALESCE(alertname,'unknown') alertname,
      -- Prefer the exact production-failure cohort for new metrics. Older
      -- immutable metrics may include drills or resolution deliveries: keep
      -- their original IDs so a reviewed drill remains review, never a fix.
      CASE WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation AND production_observation)
           THEN COALESCE(jsonb_agg(id ORDER BY id) FILTER(WHERE failure_observation AND production_observation),'[]'::jsonb)
           WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation)
           THEN COALESCE(jsonb_agg(id ORDER BY id) FILTER(WHERE failure_observation),'[]'::jsonb)
           WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric=count(*)
           THEN jsonb_agg(id ORDER BY id)
           ELSE '[]'::jsonb END event_ids
      FROM original_inbox
     WHERE received_at >= s
       AND investigation_status IS DISTINCT FROM 'informational'
     GROUP BY COALESCE(alertname,'unknown')
  )
  SELECT count(*), string_agg(format('%s (%s, %s the day before)', z.alertname, z.n, z.prior), '; ' ORDER BY z.n DESC),
         jsonb_agg(jsonb_build_object('alertname',z.alertname,'expected_count',z.n,
           'event_ids',COALESCE(original.event_ids,'[]'::jsonb)) ORDER BY z.alertname)
    INTO v, t, v_source_events
    FROM (
      SELECT cur.key AS alertname, cur.value::numeric AS n, COALESCE(pd.prior,0) AS prior
        FROM jsonb_each_text(COALESCE(p_metrics#>'{health,alert_names}','{}'::jsonb)) cur
        LEFT JOIN history seen ON seen.alertname = cur.key
        LEFT JOIN prior_day pd ON pd.alertname = cur.key
       WHERE (seen.alertname IS NULL
          OR (cur.value::numeric >= 10 AND cur.value::numeric >= 2 * COALESCE(pd.prior,0)))
         -- A financial_alerts: or drift_incident: row is a mirror of an alert
         -- already counted under its own name that day (2026-11-06: 10 types
         -- were really 6). The base keeps its exact count and event ids.
         AND NOT (cur.key ~ '^(drift_incident:|financial_alerts:)'
                  AND COALESCE(p_metrics#>'{health,alert_names}','{}'::jsonb)
                      ? regexp_replace(cur.key, '^(drift_incident:)?(financial_alerts:)?', ''))
    ) z LEFT JOIN source_day original ON original.alertname = z.alertname;
  IF v > 0 THEN
    a := a || jsonb_build_object('rule','critical_alert_rising','severity','critical','dispatch',false,
      'title', format('%s critical alert type%s new this week or doubled: %s', v, CASE WHEN v = 1 THEN ' is' ELSE 's are' END, left(t, 400)),
      'detail', jsonb_build_object('count', v, 'alerts', t, 'source_events',v_source_events));
  END IF;

  SELECT count(*),jsonb_agg(id ORDER BY id) INTO v,v_drift_ids
    FROM public.ca_drift_incidents WHERE resolved_at IS NULL AND deadline_at < now();
  IF v > 0 THEN
    a := a || jsonb_build_object('rule','drift_past_deadline','severity','warning','dispatch',false,
      'title', format('%s drift incidents are open past their deadline', v),
      'detail', jsonb_build_object('count',v,'incident_ids',v_drift_ids,'as_of',now()));
  END IF;

  -- Stuck tournaments (live)
  FOR r IN SELECT id, name, tournament_type, started_at FROM public.tournaments
            WHERE status = 'RUNNING' AND started_at < now() - make_interval(hours => public.fn_sp_setting('stuck_tournament_hours',12)::int)
            ORDER BY started_at LIMIT 10 LOOP
    a := a || jsonb_build_object('rule','stuck_tournament','severity','critical',
      'title', format('%s "%s" has been running since %s', r.tournament_type, r.name, to_char(r.started_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')),
      'detail', jsonb_build_object('tournament_id', r.id), 'key', r.id::text);
  END LOOP;

  -- Engine breaks and deploys
  v := (p_metrics#>>'{health,breaks,total}')::numeric - (p_metrics#>>'{health,breaks,passed}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    a := a || jsonb_build_object('rule','break_failed','severity','warning','title', format('%s engine maintenance break%s did not pass', v, CASE WHEN v = 1 THEN '' ELSE 's' END), 'detail', p_metrics#>'{health,breaks}');
  END IF;
  v := (p_metrics#>>'{health,deploys,attempted}')::numeric - (p_metrics#>>'{health,deploys,shipped}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    a := a || jsonb_build_object('rule','deploy_failed','severity','warning','title', format('%s engine deploy attempt%s did not ship', v, CASE WHEN v = 1 THEN '' ELSE 's' END), 'detail', p_metrics#>'{health,deploys}');
  END IF;

  -- Cashouts waiting (live)
  v := (SELECT count(*) FROM public.cashout_requests WHERE completed_at IS NULL AND cancelled_at IS NULL
          AND status NOT IN ('completed','cancelled','canceled','rejected','denied')
          AND created_at < now() - make_interval(hours => public.fn_sp_setting('cashout_wait_hours',24)::int));
  IF v > 0 THEN
    a := a || jsonb_build_object('rule','cashout_waiting','severity','warning','title', format('%s cashout requests waiting over 24 hours', v), 'detail', jsonb_build_object('count', v));
  END IF;

  -- Weekly invoices late (Mondays, after 9 AM Central)
  IF extract(isodow FROM (now() AT TIME ZONE 'America/Chicago')) = 1 AND (now() AT TIME ZONE 'America/Chicago')::time >= time '09:00' THEN
    v := (SELECT count(*) FROM public.settlement_invoices
           WHERE invoice_type IN ('agent_to_player','agent_to_subagent','club_to_agent','union_to_club','club_weekly_accounting')
             AND created_at > now() - interval '3 days' AND NOT COALESCE(message_sent,false));
    IF v > 0 THEN
      a := a || jsonb_build_object('rule','invoices_late','severity','warning','title', format('%s weekly invoices have not been delivered', v), 'detail', jsonb_build_object('count', v));
    END IF;
  END IF;

  v := (p_metrics#>>'{agents,agent_credit_invoices}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    -- funded_credit_tracking_basis: a statement documents an actual funded
    -- wallet top-up requirement; it never grants borrowed spendable chips.
    SELECT count(*),count(*) FILTER(WHERE NOT EXISTS(
      SELECT 1 FROM public.agent_credit_weekly_basis b
      JOIN public.agent_credit_tracking_policy policy ON policy.singleton
       AND b.period_end>=policy.activated_at
      WHERE b.agent_id=i.agent_id AND b.period_start=i.period_start AND b.period_end=i.period_end
       AND b.amount_owed=GREATEST(0,b.credit_line-b.agent_wallet_before_rakeback)
       AND i.debt_owed>0 AND i.debt_owed<=b.amount_owed))
      INTO v_credit_count,v_credit_unbacked
      FROM public.credit_invoices i WHERE i.created_at>=s AND i.created_at<e;
    IF v_credit_count IS DISTINCT FROM v THEN
      a:=a||jsonb_build_object('rule','agent_on_credit','severity','warning',
        'title','Agent Invoice Tracking Evidence Is Incomplete',
        'detail',jsonb_build_object('count',v,'source_count',v_credit_count,'unbacked',v_credit_unbacked));
    ELSIF v_credit_unbacked>0 THEN
      a:=a||jsonb_build_object('rule','agent_on_credit','severity','warning',
        'title',format('%s agent invoices lack an original funded tracking basis',v_credit_unbacked),
        'detail',jsonb_build_object('count',v_credit_unbacked,'invoices_created',v));
    END IF;
  END IF;

  -- Diamond Spins and Diamond games underfunded (live)
  v := (SELECT count(*) FROM public.wheel_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor())
     + (SELECT count(*) FROM public.diamond_game_configs WHERE enabled AND exposure_allowance_chips < public.fn_diamond_spins_allowance_floor());
  IF v > 0 THEN
    a := a || jsonb_build_object('rule','spins_underfunded','severity','critical','title', format('%s Diamond Spins or Diamond game hosts are funded below 2,500 diamonds', v), 'detail', jsonb_build_object('count', v));
  END IF;

  -- Big diamond movements
  IF jsonb_array_length(COALESCE(p_metrics#>'{diamonds,big_movements}','[]'::jsonb)) > 0 THEN
    a := a || jsonb_build_object('rule','big_diamond_move','severity','warning',
      'title', format('%s diamond movements over %s', jsonb_array_length(p_metrics#>'{diamonds,big_movements}'), to_char(public.fn_sp_setting('big_diamond_move',10000),'FM999,999,999')),
      'detail', p_metrics#>'{diamonds,big_movements}');
  END IF;

  -- Payments
  v := COALESCE((p_metrics#>>'{sales,refunds_usd}')::numeric,0);
  v2 := COALESCE((p_metrics#>>'{sales,disputes}')::numeric,0) + COALESCE((p_metrics#>>'{sales,stripe_events,not_completed}')::numeric,0);
  IF v > 0 OR v2 > 0 THEN
    a := a || jsonb_build_object('rule','payment_problem','severity','critical',
      'title', format('Payments: %s USD refunded, %s disputes or failed Stripe events', to_char(v,'FM999,990.00'), v2), 'detail', jsonb_build_object('refunds_usd', v, 'issues', v2));
  END IF;

  -- Signups vs 7 day average (only once there is history)
  SELECT avg((metrics#>>'{growth,signups}')::numeric), count(*) INTO avg7, v2 FROM public.sp_daily_metrics WHERE day BETWEEN p_day - 7 AND p_day - 1;
  v := (p_metrics#>>'{growth,signups}')::numeric;
  IF v2 >= 3 AND avg7 >= 1 AND v < avg7 * public.fn_sp_setting('signup_drop_ratio',0.5) THEN
    a := a || jsonb_build_object('rule','signups_dropped','severity','warning',
      'title', format('%s real signups vs a 7 day average of %s', v, round(avg7,1)), 'detail', jsonb_build_object('signups', v, 'avg7', round(avg7,1)));
  END IF;
  v2 := (p_metrics#>>'{growth,signups_phone_verified}')::numeric;
  -- Measured against players who can still earn the package by phone
  -- (US, not already paid by hand); older metrics without the figure fall
  -- back to every signup.
  v_elig := COALESCE((p_metrics#>>'{growth,signups_phone_eligible}')::numeric, v);
  -- Phone verification is optional (2026-10-07, Dan): a tiny 2-4 signup day
  -- where players explicitly click Skip with zero OTP send failures is normal
  -- opt-out, not a broken funnel (2026-12-02, alert 451856). Raise when either
  -- players requested 3+ OTP codes and none verified (broken verify/delivery),
  -- or a meaningful cohort (default 5+) with non-skipped attempts falls below
  -- phone_verify_min_rate. Any OTP send failure still pages phone_otp_send_failed.
  IF (COALESCE((p_metrics#>>'{growth,otp_codes_sent}')::numeric, 0) >= 3 AND COALESCE(v2, 0) = 0)
     OR (v_elig >= public.fn_sp_setting('phone_verify_min_eligible', 5)
         AND (v_elig - COALESCE((p_metrics#>>'{growth,signups_phone_skipped}')::numeric, 0)) > 0
         AND v2 < v_elig * public.fn_sp_setting('phone_verify_min_rate',0.5)) THEN
    a := a || jsonb_build_object('rule','phone_verification_low','severity','warning',
      'title', format('Only %s of %s eligible new players verified their phone (%s skipped the offer)', v2, v_elig,
                      COALESCE((p_metrics#>>'{growth,signups_phone_skipped}')::numeric, 0)),
      'detail', jsonb_build_object('signups', v, 'eligible', v_elig, 'verified', v2,
                                   'skipped', (p_metrics#>>'{growth,signups_phone_skipped}')::numeric,
                                   'otp_codes_sent', (p_metrics#>>'{growth,otp_codes_sent}')::numeric));
  END IF;
  IF COALESCE((p_metrics#>>'{growth,otp_send_failures}')::numeric, 0) > 0 THEN
    a := a || jsonb_build_object('rule','phone_otp_send_failed','severity','warning',
      'title', format('%s phone verification codes failed to send', (p_metrics#>>'{growth,otp_send_failures}')::numeric),
      'detail', jsonb_build_object('failed', (p_metrics#>>'{growth,otp_send_failures}')::numeric,
                                   'sent', (p_metrics#>>'{growth,otp_codes_sent}')::numeric));
  END IF;
  v := (p_metrics#>>'{health,signup_errors}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    a := a || jsonb_build_object('rule','signup_errors','severity','warning','title', format('%s signup errors', v), 'detail', jsonb_build_object('count', v));
  END IF;

  -- Error spike (THE_ERROR_RULE_ASKS_PER_PERSON_20261224): what each person met,
  -- never how many people came. 2026-12-23 was reported as 2,886 errors against
  -- 1,377 a day: 86 people instead of 38, each meeting fewer errors than usual.
  -- Two questions, over 7 days of reports from people and unclassified sources
  -- (automated test browsers are never compared): did each person meet many more
  -- errors, and did one named fault newly reach many of them.
  SELECT count(*) INTO v2 FROM public.sp_daily_metrics WHERE day BETWEEN p_day - 7 AND p_day - 1;
  WITH ev AS MATERIALIZED (
    SELECT received_at >= s AS today, (received_at AT TIME ZONE 'America/Chicago')::date AS d,
           COALESCE(user_id::text, 'signed out') AS who,
           COALESCE(NULLIF(source, ''), NULLIF(code, ''), error_name, 'unknown') AS fault, occurrences AS n
      FROM public.client_error_events
     WHERE received_at >= ((p_day - 7)::timestamp AT TIME ZONE 'America/Chicago') AND received_at < e
       AND automated IS NOT TRUE
  ), totals AS (
    SELECT COALESCE(sum(n) FILTER (WHERE today), 0) AS errors,
           count(DISTINCT who) FILTER (WHERE today) AS people,
           sum(n) FILTER (WHERE NOT today) AS week_errors,
           count(DISTINCT (d, who)) FILTER (WHERE NOT today) AS week_people
      FROM ev
  ), faults AS (
    SELECT f.fault, f.errors, f.people
      FROM (SELECT fault, sum(n) FILTER (WHERE today) AS errors, count(DISTINCT who) FILTER (WHERE today) AS people,
                   COALESCE(sum(n) FILTER (WHERE NOT today), 0) AS week_errors
              FROM ev GROUP BY fault) f CROSS JOIN totals t
     WHERE t.week_people > 0 AND f.errors >= 50
       AND f.people >= public.fn_sp_setting('client_error_fault_people', 10) AND f.people >= t.people * 0.15
       AND f.errors::numeric / t.people >= public.fn_sp_setting('client_error_fault_ratio', 3) * f.week_errors / t.week_people
     ORDER BY f.people DESC, f.errors DESC, f.fault LIMIT 5
  )
  SELECT t.*, (SELECT jsonb_agg(jsonb_build_object('fault', f.fault, 'errors', f.errors, 'people', f.people)
                                ORDER BY f.people DESC, f.errors DESC, f.fault) FROM faults f) AS faults
    INTO r FROM totals t;
  IF v2 >= 3 AND r.people >= 10 AND r.week_people > 0
     AND r.errors::numeric / r.people > public.fn_sp_setting('client_error_person_ratio', 1.5) * r.week_errors / r.week_people THEN
    a := a || jsonb_build_object('rule','error_spike','severity','warning',
      'title', format('Each person met %s errors on average, against %s a day over the 7 days before (%s errors, %s people)',
                      round(r.errors::numeric / r.people), round(r.week_errors::numeric / r.week_people), r.errors, r.people),
      'detail', jsonb_build_object('errors', r.errors, 'people', r.people,
                                   'per_person', round(r.errors::numeric / r.people, 1),
                                   'per_person_avg7', round(r.week_errors::numeric / r.week_people, 1), 'faults', r.faults));
  END IF;
  IF v2 >= 3 AND r.faults IS NOT NULL THEN
    a := a || jsonb_build_object('rule','error_new_fault','severity','warning',
      'title', format('%s newly reached many people: %s',
                      CASE WHEN jsonb_array_length(r.faults) = 1 THEN '1 error' ELSE jsonb_array_length(r.faults) || ' errors' END,
                      (SELECT string_agg(format('%s (%s people, %s times)', x ->> 'fault', x ->> 'people', x ->> 'errors'), '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.faults) WITH ORDINALITY AS f(x, o))),
      'detail', jsonb_build_object('faults', r.faults, 'people', r.people));
  END IF;
  -- One person, one fault, day after day (ONE_PERSON_ONE_FAULT_20261225). On 2026-12-21
  -- one player was shut out of the wheel by one refused receipt; the rules above count
  -- people, so nobody heard for four days. A fault that many people meet is theirs.
  WITH met AS (
    SELECT user_id, COALESCE(NULLIF(source, ''), NULLIF(code, ''), error_name, 'unknown') AS fault,
           sum(occurrences) AS times, max(received_at) >= s AS today,
           count(DISTINCT (received_at AT TIME ZONE 'America/Chicago')::date) AS days
      FROM public.client_error_events
     WHERE received_at >= ((p_day - 6)::timestamp AT TIME ZONE 'America/Chicago') AND received_at < e
       AND automated IS NOT TRUE
     GROUP BY 1, 2
  ), alone AS (
    SELECT m.*, count(*) OVER (PARTITION BY m.fault) AS people FROM met m
  )
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.times DESC, x.fault) AS stuck INTO r
    FROM (SELECT user_id AS person, fault, times, days FROM alone
           WHERE today AND days >= 2 AND times >= public.fn_sp_setting('client_error_one_person_times', 20)
             AND people <= public.fn_sp_setting('client_error_one_person_people', 3)
           ORDER BY times DESC, fault LIMIT 5) x;
  IF r.stuck IS NOT NULL THEN
    a := a || jsonb_build_object('rule','error_one_person','severity','warning',
      'title', format('%s kept failing for one person and almost nobody else: %s',
                      CASE WHEN jsonb_array_length(r.stuck) = 1 THEN '1 fault' ELSE jsonb_array_length(r.stuck) || ' faults' END,
                      (SELECT string_agg(format('%s (%s times over %s days)', x ->> 'fault', x ->> 'times', x ->> 'days'), '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.stuck) WITH ORDINALITY AS f(x, o))),
      'detail', jsonb_build_object('stuck', r.stuck));
  END IF;
  v := (p_metrics#>>'{health,crashes}')::numeric;
  IF COALESCE(v,0) > 0 THEN
    a := a || jsonb_build_object('rule','client_crash','severity','warning','title', format('%s app crashes', v), 'detail', jsonb_build_object('count', v));
  END IF;

  -- Beta accounts flagged
  IF jsonb_array_length(COALESCE(p_metrics#>'{health,beta_accounts_flagged}','[]'::jsonb)) > 0 THEN
    a := a || jsonb_build_object('rule','beta_accounts_flagged','severity','warning','title','KingFish or Danimal appeared in an anti-cheat signal', 'detail', p_metrics#>'{health,beta_accounts_flagged}');
  END IF;

  -- Horse fleet
  v := (p_metrics#>>'{play,horse_fleet,degraded_beats}')::numeric;
  v2 := (p_metrics#>>'{play,horse_fleet,max_stuck}')::numeric;
  -- ONE FALLBACK CYCLE IS NOT A DEGRADED FLEET (20261118165140): a degraded
  -- beat means the fleet policy read failed and that one cycle ran on the
  -- built-in defaults (today's behaviour, unchanged). One such cycle in a day
  -- (2026-11-17: 1 of 2,635 beats) paged the fleet as degraded; a run of
  -- horse_degraded_run consecutive fallback cycles is what is degraded. A
  -- metrics row from before max_degraded_run existed is read by its count.
  IF COALESCE((p_metrics#>>'{play,horse_fleet,max_degraded_run}')::numeric, v, 0) >= public.fn_sp_setting('horse_degraded_run',3) OR COALESCE(v2,0) > COALESCE((p_metrics#>>'{play,horse_fleet,max_seated}')::numeric,0) * public.fn_sp_setting('horse_stuck_ratio',0.05) THEN
    a := a || jsonb_build_object('rule','horse_fleet_degraded','severity','warning',
      'title', CASE WHEN COALESCE((p_metrics#>>'{play,horse_fleet,unknown_stuck_beats}')::numeric,-1)<>0 OR v2 IS NULL THEN format('Horse fleet degraded on %s heartbeats; stuck-horse count unavailable', COALESCE(v,0)) ELSE format('Horse fleet degraded on %s heartbeats, up to %s horses stuck', COALESCE(v,0), v2) END, 'detail', p_metrics#>'{play,horse_fleet}');
  END IF;

  -- New admins vs the prior day
  IF prev IS NOT NULL THEN
    FOR t IN SELECT j.x FROM jsonb_array_elements_text(COALESCE(p_metrics#>'{security,admin_ids}','[]'::jsonb)) AS j(x)
              WHERE NOT (COALESCE(prev#>'{security,admin_ids}','[]'::jsonb) ? x) LOOP
      a := a || jsonb_build_object('rule','new_admin','severity','critical',
        'title', format('New admin account: %s', COALESCE(p_metrics#>>ARRAY['security','admins',t], t)), 'detail', jsonb_build_object('user_id', t), 'key', t);
    END LOOP;
  END IF;

  -- Stale sources (only meaningful near the end of the day)
  FOR r IN SELECT key, value::timestamptz ts FROM jsonb_each_text(COALESCE(p_metrics->'freshness','{}'::jsonb))
            WHERE key IN ('chip_ledger','hand_history','horse_heartbeat','alert_inbox') LOOP
    IF r.ts IS NULL OR r.ts < LEAST(e, now()) - interval '2 hours' THEN
      a := a || jsonb_build_object('rule','stale_source','severity','warning',
        'title', format('%s has had no new rows since %s', replace(r.key,'_',' '), COALESCE(to_char(r.ts AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM'),'never')),
        'detail', jsonb_build_object('source', r.key, 'newest', r.ts), 'key', r.key);
    END IF;
  END LOOP;

  -- Previous morning's email
  -- Only once the digest was already running the day before; the first digest
  -- after launch has no previous morning to miss.
  IF NOT EXISTS (SELECT 1 FROM public.sp_daily_digest_runs WHERE day = p_day - 1 AND status = 'sent')
     AND EXISTS (SELECT 1 FROM public.sp_daily_digest_runs WHERE day <= p_day - 1) THEN
    a := a || jsonb_build_object('rule','digest_failed','severity','warning','title', format('The digest for %s was not delivered', to_char(p_day - 1,'Mon DD')), 'detail', '{}'::jsonb);
  END IF;

  -- Midway Free Buy rotation and promo runway (2026-11-05).
  a := a || public.fn_sp_midway_free_buy_watch();

  -- False-positive digest rule detector (2026-12-02): surface any DailyDigest.*
  -- rule that fired 5+ times in the trailing 14 days with 100% informational
  -- reviews and 0 verified real fixes, preventing chronic alert fatigue.
  FOR r IN
    SELECT ev.alertname,
           count(*) AS firings_14d,
           count(*) FILTER (WHERE ev.investigation_status = 'informational') AS info_reviews
      FROM public.operational_alert_events ev
     WHERE ev.source = 'sp-daily-digest'
       AND ev.status = 'firing'
       AND ev.alertname LIKE 'DailyDigest.%'
       AND ev.alertname <> 'DailyDigest.noisy_digest_rule'
       AND ev.received_at >= e - interval '14 days'
       AND ev.received_at < e
     GROUP BY ev.alertname
    HAVING count(*) >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'informational') = count(*)
       AND count(*) FILTER (WHERE ev.investigation_status = 'verified_fixed') = 0
  LOOP
    a := a || jsonb_build_object(
      'rule', 'noisy_digest_rule',
      'severity', 'warning',
      'title', format('Digest rule %s fired %s times in 14 days with 100%% false-positive reviews', r.alertname, r.firings_14d),
      'detail', jsonb_build_object('alertname', r.alertname, 'firings_14d', r.firings_14d, 'informational_reviews', r.info_reviews),
      'key', r.alertname
    );
  END LOOP;

  -- Held tournament days (TOURNAMENT_DAY_HELD_20261225, owner order 2026-12-25). A
  -- multi-day day whose bag was refused holds every table; the owner reads it here
  -- while it is still held, or once if it was held during the day and reopened.
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.still_held DESC, x.held_since) AS held INTO r
    FROM (SELECT DISTINCT ON (b.tournament_id, b.stage_no)
                 b.tournament_id, coalesce(nullif(btrim(t.name), ''), 'A tournament') AS name,
                 b.stage_no, coalesce(st.day_no, b.stage_no) AS day_no,
                 initcap(replace(coalesce(b.facts ->> 'reason', 'unknown'), '_', ' ')) AS reason,
                 b.created_at AS held_since, st.state = 'blocked' AS still_held
            FROM public.tournament_stage_transitions b
            JOIN public.tournament_stages st ON st.tournament_id = b.tournament_id AND st.stage_no = b.stage_no
            LEFT JOIN public.tournaments t ON t.id = b.tournament_id
           WHERE b.kind = 'blocked' AND b.created_at < e
             AND (st.state = 'blocked' OR b.created_at >= s)
           ORDER BY b.tournament_id, b.stage_no, b.created_at DESC, b.id DESC
           LIMIT 20) x;
  IF r.held IS NOT NULL THEN
    a := jsonb_build_array(jsonb_build_object('rule', 'tournament_day_held',
      'severity', CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(r.held) h WHERE (h ->> 'still_held')::boolean) THEN 'critical' ELSE 'warning' END,
      'title', format('%s: %s',
                      CASE WHEN jsonb_array_length(r.held) = 1 THEN '1 tournament day was held' ELSE jsonb_array_length(r.held) || ' tournament days were held' END,
                      (SELECT string_agg(format('%s Day %s (%s, %s)', h ->> 'name', h ->> 'day_no', h ->> 'reason',
                                                CASE WHEN (h ->> 'still_held')::boolean THEN 'still held, nothing is dealing' ELSE 'reopened' END),
                                         '; ' ORDER BY o)
                         FROM jsonb_array_elements(r.held) WITH ORDINALITY AS f(h, o))),
      'detail', jsonb_build_object('held', r.held))) || a;
  END IF;

  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.
  a := public.fn_sp_digest_result_cards(p_day) || a;
  a := public.fn_sp_digest_failed_production_checks(p_day) || a;

  RETURN a;
END $function$

