-- A cash pot that came out one cent short, or one cent over, was read as clean:
-- the check only spoke above 0.01. Every amount it reads is in whole cents, and
-- on 2026-12-30 all 12,337 cash hands of the last 12 hours balanced exactly, so
-- the smallest difference there can be is now reported.
-- @replaces-md5: public.fn_cash_pot_conservation_check(integer)=9a28c8b89d027ab05ea9f44d9d48bc98
-- @live-proof: position('abs(v_residual) >= 0.005' in pg_get_functiondef('public.fn_cash_pot_conservation_check(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_cash_pot_conservation_check(p_since_hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  /* BOUNDED AT 48 HOURS, MEASURED (2026-09-01, and the ceiling was 720 for
     about an hour before this).

     Cash hands arrive at roughly 59,000 a day and the per-row cost is a
     jsonb_array_elements sum over `winners`. A 24-hour window reads 58,932
     rows and returns comfortably. A 168-hour window read 463,506 rows and
     returned once, then hit the statement timeout on the very next call an
     hour later when the database was busier - which is the shape of every
     check on this platform that quietly stopped working. fn_spin_unpaid_check
     learned the same lesson the same way ("it read the unbounded view three
     times and timed out every call before 2026-08-31").

     48 hours is double what the engine asks for and still half of what has
     been seen to fail. An operator who wants a week walks it two days at a
     time; a check that cannot finish tells nobody anything. */
  v_hours   integer := LEAST(GREATEST(COALESCE(p_since_hours, 24), 1), 48);
  v_since   timestamptz;
  v_hands   bigint := 0;
  v_bad     bigint := 0;
  v_chips   numeric := 0;
  v_nowin   bigint := 0;
  v_nowin_chips numeric := 0;
  v_alerts  integer := 0;

  v_check_id uuid := gen_random_uuid();
  v_scan_started timestamptz;
  v_scan_finished timestamptz;
  v_timezone text := current_setting('TimeZone');
  v_r record;
  v_s record;
  v_kind text;
  v_residual numeric;
  v_count integer := 0;
  v_row_bytes integer;
  v_detail_bytes bigint := 2;
  v_rows jsonb[] := ARRAY[]::jsonb[];
  v_anomalies jsonb;
  v_header_bytes integer;
  v_row jsonb;
  v_summary jsonb;
  v_result jsonb;
  v_bad_alert uuid;
  v_nowin_alert uuid;
  v_link uuid;
  v_condition_count bigint;
  v_condition_amount numeric;
  v_severity text;
  v_payload jsonb;
  v_trial jsonb;
  v_preview jsonb;
  v_event_id bigint;
  v_event_key text;

BEGIN
  v_since := now() - make_interval(hours => v_hours);


  v_scan_started := clock_timestamp();
  -- One cursor SQL statement owns the source snapshot. Only admitted narrow
  -- anomalies enter the bounded buffer. An overflow aborts; it is never a sample.
  FOR v_r IN
    SELECT hh.id AS hand_id, hh.table_id, hh.hand_number, hh.created_at,
           COALESCE(hh.pot_size, 0) AS pot,
           COALESCE(hh.rake_amount, 0) AS rake,
           COALESCE(hh.bbj_amount, 0) AS bbj,
           COALESCE((SELECT sum((e->>'amount')::numeric)
                       FROM jsonb_array_elements(
                         CASE WHEN jsonb_typeof(hh.winners) = 'array'
                              THEN hh.winners ELSE '[]'::jsonb END) e
                      WHERE e ? 'amount'), 0) AS awarded,
           COALESCE(jsonb_array_length(
             CASE WHEN jsonb_typeof(hh.winners) = 'array'
                  THEN hh.winners ELSE '[]'::jsonb END), 0) AS winner_count,
           CASE WHEN hh.winners IS NULL THEN 'sql_null'
                WHEN jsonb_typeof(hh.winners) = 'null' THEN 'json_null'
                ELSE jsonb_typeof(hh.winners) END AS winner_state
      FROM public.hand_history hh
     WHERE hh.tournament_id IS NULL
       AND hh.created_at >= v_since
       AND COALESCE(hh.pot_size, 0) > 0
  LOOP
    v_hands := v_hands + 1;
    v_residual := v_r.pot - v_r.rake - v_r.bbj - v_r.awarded;
    /* ONE CENT IS A DIFFERENCE (2026-12-30): half a cent, not one, is rounding. */
    IF v_r.winner_count > 0 AND abs(v_residual) >= 0.005 THEN
      v_kind := 'pot_not_distributed';
      v_bad := v_bad + 1;
      v_chips := v_chips + abs(v_residual);
    ELSIF v_r.winner_count = 0 AND v_r.pot - v_r.rake - v_r.bbj >= 0.005 THEN
      v_kind := 'no_winner_recorded';
      v_nowin := v_nowin + 1;
      v_nowin_chips := v_nowin_chips + (v_r.pot - v_r.rake - v_r.bbj);
    ELSE
      CONTINUE;
    END IF;
    v_count := v_count + 1;
    IF v_count > 10000 THEN
      RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='cash_pot_check_evidence_limit',
        DETAIL=jsonb_build_object('check_id',v_check_id,'limit_kind','anomaly_rows',
          'maximum',10000,'observed_lower_bound',v_count,'partial',true)::text;
    END IF;
    v_row := jsonb_build_object(
      'check_id',v_check_id,'ordinal',v_count,'condition_kind',v_kind,
      'hand_id',v_r.hand_id,'table_id',v_r.table_id,'hand_number',v_r.hand_number,
      'created_at',v_r.created_at,'pot',v_r.pot,'rake',v_r.rake,'bbj',v_r.bbj,
      'recorded_awarded',v_r.awarded,'winner_count',v_r.winner_count,
      'winner_state',v_r.winner_state,'signed_residual',v_residual,
      'absolute_residual',abs(v_residual));
    v_row_bytes := octet_length(convert_to(v_row::text,'UTF8'));
    -- Bound every narrow element before buffering. JSONB array text uses
    -- comma-space separators; verify the final serializer length below too.
    v_row := v_row || jsonb_build_object('evidence_bytes',v_row_bytes);
    v_detail_bytes := v_detail_bytes + octet_length(convert_to(v_row::text,'UTF8'))
      + CASE WHEN v_count>1 THEN 2 ELSE 0 END;
    IF v_detail_bytes > 8388608 THEN
      RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='cash_pot_check_evidence_limit',
        DETAIL=jsonb_build_object('check_id',v_check_id,'limit_kind','narrow_evidence_bytes',
          'maximum',8388608,'observed_lower_bound',v_detail_bytes,'partial',true)::text;
    END IF;
    v_rows := array_append(v_rows,v_row);
  END LOOP;
  v_scan_finished := clock_timestamp();
  -- Preserve the original SUM/ROUND/COALESCE values, including numeric zero.
  v_chips := CASE WHEN v_bad > 0 THEN round(v_chips,2) ELSE 0 END;
  v_nowin_chips := CASE WHEN v_nowin > 0 THEN round(v_nowin_chips,2) ELSE 0 END;

  /* One OPEN alert per condition, refreshed by resolving it. A per-hand alert
     would file thousands of rows on a bad day and bury itself, which is the
     failure 20260901170000 exists to stop. */
  IF v_bad > 0 THEN
    v_bad_alert := public.fn_raise_server_financial_alert(
      'critical', 'fn_cash_pot_conservation_check',
      format('%s cash hand(s) in the last %sh did not distribute their pot: %s chips entered pots and did not come out to a player or the rake',
             v_bad, v_hours, v_chips),
      jsonb_build_object('kind','pot_not_distributed','hands',v_bad,
        'chips',v_chips,'since_hours',v_hours,'hands_checked',v_hands,
        'detail','no money was moved by this check'),
      'pot_not_distributed');
    v_alerts := v_alerts + 1;
  END IF;

  IF v_nowin > 0 THEN
    v_nowin_alert := public.fn_raise_server_financial_alert(
      'warning', 'fn_cash_pot_conservation_check',
      format('%s cash hand(s) in the last %sh recorded no winner at all while still holding %s chips after rake and jackpot',
             v_nowin, v_hours, v_nowin_chips),
      jsonb_build_object('kind','no_winner_recorded','hands',v_nowin,
        'chips',v_nowin_chips,'since_hours',v_hours,
        'detail','a hand whose whole pot goes to the jackpot has no winner and owes nobody; this counts only the ones still holding chips'),
      'no_winner_recorded');
    v_alerts := v_alerts + 1;
  END IF;

  v_result := jsonb_build_object(
    'ok', true,
    'since_hours', v_hours,
    'hands_checked', v_hands,
    'pot_not_distributed', v_bad,
    'pot_not_distributed_chips', v_chips,
    'no_winner_recorded', v_nowin,
    'no_winner_recorded_chips', v_nowin_chips,
    -- NOT "alerts_raised": the dedupe path returns an existing row's id, so a
    -- standing condition reports itself on every pass without a new row being
    -- written. This counts CONDITIONS that are open, which is what it means.
    'conditions_alerted', v_alerts);

  IF v_count > 0 THEN
    v_summary := jsonb_build_object(
      'check_id',v_check_id,'schema_version',1,'source_contract','cash-pot-check-evidence/v1',
      'baseline_definition_md5','484ca087624199de5a28678a2799ff75',
      'requested_since_hours',p_since_hours,'effective_since_hours',v_hours,
      'transaction_reference_at',now(),'lower_bound_inclusive',v_since,
      'upper_bound',NULL,'window_semantics','lower_only_statement_snapshot',
      'scan_started_at',v_scan_started,'scan_finished_at',v_scan_finished,
      'serialization_timezone',v_timezone,'result',v_result,
      'financial_alert_ids',jsonb_build_object('pot_not_distributed',v_bad_alert,
                                              'no_winner_recorded',v_nowin_alert),
      'financial_link_semantics','exact_rpc_return_not_new_versus_reused',
      'amount_semantics','recorded_hand_arithmetic_not_payment_proof');
    -- One conversion of an already admitted buffer, not an unbounded source
    -- aggregation. Copy/allocation costs still require native resource proof.
    v_anomalies := to_jsonb(v_rows);
    IF jsonb_array_length(v_anomalies) IS DISTINCT FROM v_count
       OR octet_length(convert_to(v_anomalies::text,'UTF8')) IS DISTINCT FROM v_detail_bytes THEN
      RAISE EXCEPTION 'cash_pot_check_evidence_serialization_mismatch check_id=%',v_check_id;
    END IF;
    v_header_bytes := octet_length(convert_to(v_summary::text,'UTF8'));
    IF v_detail_bytes + v_header_bytes > 8388608 THEN
      RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='cash_pot_check_evidence_limit',
        DETAIL=jsonb_build_object('check_id',v_check_id,'limit_kind','narrow_evidence_bytes',
          'maximum',8388608,'observed_lower_bound',v_detail_bytes+v_header_bytes,'partial',true)::text;
    END IF;
    -- A single immutable complete record. There is no provisional header or
    -- deferred FK, and no caller constraint mode is changed.
    INSERT INTO public.ca_cash_pot_check_evidence(
      check_id,schema_version,source_contract,summary,anomalies,anomaly_rows,detail_bytes,header_bytes)
    VALUES(v_check_id,1,'cash-pot-check-evidence/v1',v_summary,v_anomalies,v_count,v_detail_bytes,v_header_bytes);

    FOREACH v_kind IN ARRAY ARRAY['pot_not_distributed','no_winner_recorded'] LOOP
      v_condition_count := CASE WHEN v_kind='pot_not_distributed' THEN v_bad ELSE v_nowin END;
      IF v_condition_count=0 THEN CONTINUE; END IF;
      v_link := CASE WHEN v_kind='pot_not_distributed' THEN v_bad_alert ELSE v_nowin_alert END;
      v_condition_amount := CASE WHEN v_kind='pot_not_distributed' THEN v_chips ELSE v_nowin_chips END;
      v_severity := CASE WHEN v_kind='pot_not_distributed' THEN 'critical' ELSE 'warning' END;
      v_preview := '[]'::jsonb;
      v_payload := jsonb_build_object(
        'schema_version',1,'check_id',v_check_id,'source_contract','cash-pot-check-evidence/v1',
        'target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'condition_kind',v_kind,'condition_count',v_condition_count,
        'condition_amount',v_condition_amount,'financial_alert_id',v_link,
        'financial_link_outcome',CASE WHEN v_link IS NULL THEN 'rpc_returned_null' ELSE 'linked' END,
        'evidence_table','ca_cash_pot_check_evidence','detail_table','ca_cash_pot_check_anomalies',
        'stored_anomaly_rows',v_count,'stored_omitted_count',0,
        'narrow_evidence_bytes',v_detail_bytes+v_header_bytes,
        'preview_order','created_at,hand_id','preview_limit',20,
        'preview',v_preview,'preview_count',0,'preview_omitted_count',v_condition_count,
        'amount_semantics','recorded_hand_arithmetic_not_payment_proof',
        'window',jsonb_build_object('transaction_reference_at',now(),'lower_bound_inclusive',v_since,
          'upper_bound',NULL,'effective_since_hours',v_hours,'semantics','lower_only_statement_snapshot'),
        'scan_started_at',v_scan_started,'scan_finished_at',v_scan_finished);
      IF octet_length(convert_to(v_payload::text,'UTF8')) > 32768 THEN
        RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='cash_pot_check_evidence_limit',
          DETAIL=jsonb_build_object('check_id',v_check_id,'limit_kind','queue_envelope_bytes',
            'maximum',32768,'observed_lower_bound',octet_length(convert_to(v_payload::text,'UTF8')),
            'partial',true)::text;
      END IF;
      FOR v_s IN SELECT * FROM public.ca_cash_pot_check_anomalies
        WHERE check_id=v_check_id AND condition_kind=v_kind
        ORDER BY created_at,hand_id LIMIT 20
      LOOP
        v_trial := v_preview || jsonb_build_array(to_jsonb(v_s)-'check_id'-'evidence_bytes');
        v_trial := v_payload || jsonb_build_object('preview',v_trial,
          'preview_count',jsonb_array_length(v_trial),
          'preview_omitted_count',v_condition_count-jsonb_array_length(v_trial));
        IF octet_length(convert_to(v_trial::text,'UTF8')) > 32768 THEN EXIT; END IF;
        v_payload := v_trial;
        v_preview := v_payload->'preview';
      END LOOP;
      v_event_key := v_check_id::text || ':' || v_kind;
      v_event_id := public.fn_record_operational_alert(
        'cash-pot-conservation-measurement',v_event_key,'CashPotConservation:'||v_kind,
        'firing',v_severity,v_payload);
      IF v_event_id IS NULL OR v_event_id <= 0 OR NOT EXISTS (
        SELECT 1 FROM public.operational_alert_events e WHERE e.id=v_event_id
          AND e.source='cash-pot-conservation-measurement' AND e.event_key=v_event_key
          AND e.alertname='CashPotConservation:'||v_kind AND e.status='firing'
          AND e.severity=v_severity AND e.payload=v_payload) THEN
        RAISE EXCEPTION 'cash_pot_check_evidence_receipt_mismatch check_id=% condition=%',v_check_id,v_kind;
      END IF;
    END LOOP;
  END IF;
  -- A completed check resolves earlier checks' rows for a condition it no
  -- longer finds (2026-11-24).
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
           'resolution', 'a later complete check no longer found this condition', 'resolved_by_check', v_check_id)
   WHERE e.source = 'cash-pot-conservation-measurement' AND e.status = 'firing'
     AND split_part(e.event_key, ':', 1) <> v_check_id::text
     AND NOT EXISTS (SELECT 1 FROM public.ca_cash_pot_check_anomalies x
                      WHERE x.check_id = v_check_id AND x.condition_kind = split_part(e.event_key, ':', 2));
  RETURN v_result;

END;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_pot_conservation_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_pot_conservation_check(integer) TO service_role;
-- @probe-for: public.fn_cash_pot_conservation_check
DO $probe$
BEGIN
  PERFORM public.fn_cash_pot_conservation_check(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
