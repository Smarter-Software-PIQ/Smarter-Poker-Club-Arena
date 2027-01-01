CREATE OR REPLACE FUNCTION public.fn_ca_ledger_day_manifest_verify_all(p_budget_ms integer DEFAULT 60000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE
  r            record;
  v_checked    int   := 0;
  v_drifted    int   := 0;
  v_unattested int   := 0;
  v_deferred   int   := 0;
  v_days       jsonb := '[]'::jsonb;
  v_missing    jsonb := '[]'::jsonb;
  v_t0         timestamptz := clock_timestamp();
  v_sha        text;
  v_count      bigint;
  v_oldest_age numeric;
  v_never      int;
BEGIN
  /* COVERAGE, every run. Which finished days have legs, and which of those
     carry no manifest. Loose index scan: proportional to days, not legs. */
  FOR r IN
    SELECT d.day
      FROM public.fn_ca_ledger_finished_days() d(day)
     WHERE NOT EXISTS (SELECT 1 FROM public.ca_ledger_day_manifests m WHERE m.day = d.day)
     ORDER BY d.day
  LOOP
    v_unattested := v_unattested + 1;
    v_missing := v_missing || jsonb_build_object('day', r.day);
  END LOOP;

  /* THE ROTATION. Least recently re-read first (never re-read first of all),
     until the budget is spent. Every manifest is a candidate, including one
     whose day has lost every row - that recomputes to the empty digest and is
     reported as drift with rows_present=false, the same failure #3463 named. */
  FOR r IN
    SELECT m.day, m.row_count AS stored_rows, m.sha256 AS stored_sha
      FROM public.ca_ledger_day_manifests m
     ORDER BY m.last_checked_at ASC NULLS FIRST, m.day ASC
  LOOP
    IF extract(epoch from (clock_timestamp() - v_t0)) * 1000 > p_budget_ms THEN
      v_deferred := v_deferred + 1;
      CONTINUE;
    END IF;

    /* The same expression fn_ca_ledger_day_manifest uses. If that one changes,
       this must change with it, or the pair will disagree about a journal
       neither has touched. */
    SELECT count(*),
           encode(extensions.digest(
             COALESCE(string_agg(
               id::text || '|' || amount::text || '|' || from_type || ':' || COALESCE(from_entity_id::text,'') ||
               '>' || to_type || ':' || COALESCE(to_entity_id::text,'') || '|' || category || '|' ||
               extract(epoch from created_at)::text || '|' || COALESCE(row_hash,''),
               E'\n' ORDER BY created_at, id), ''), 'sha256'), 'hex')
      INTO v_count, v_sha
      FROM public.chip_ledger
     WHERE created_at >= r.day AND created_at < r.day + 1;

    v_checked := v_checked + 1;
    UPDATE public.ca_ledger_day_manifests SET last_checked_at = now() WHERE day = r.day;

    IF v_sha IS DISTINCT FROM r.stored_sha THEN
      v_drifted := v_drifted + 1;
      v_days := v_days || jsonb_build_object(
        'day', r.day, 'stored_rows', r.stored_rows, 'actual_rows', v_count,
        'stored_sha', r.stored_sha, 'recomputed_sha', v_sha,
        'rows_present', v_count > 0);

      PERFORM public.fn_ca_raise_drift_incident(
        'fn_ca_ledger_day_manifest_verify_all', 'unauthorized_adjustment', 'critical',
        'manifest-mismatch:' || r.day::text,
        0, NULL, NULL, 'ledger', 'ca_ledger_day_manifests',
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        'the ledger manifest for ' || r.day || ' no longer matches the journal: '
          || r.stored_rows || ' rows attested, ' || v_count || ' present. Sanctioned maintenance '
          || 'restates a manifest in its own transaction (zz_ca_attested_day_is_restated), so a mismatch '
          || 'here means the day changed some other way. Read ca_ledger_mutation_log for it first.',
        false,
        jsonb_build_object('day', r.day, 'stored_rows', r.stored_rows, 'actual_rows', v_count,
                           'stored', r.stored_sha, 'recomputed', v_sha));
    END IF;
  END LOOP;

  IF v_unattested > 0 THEN
    /* Not folded into `drifted`. They are different facts and a reader has to
       be able to tell them apart: drifted means a day changed, unattested
       means a day was never looked at. */
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_ledger_day_manifest_verify_all', 'unauthorized_adjustment', 'critical',
      'manifest-unattested-days',
      0, NULL, NULL, 'ledger', 'ca_ledger_day_manifests',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      v_unattested || ' day(s) of chip_ledger carry no manifest at all, so nothing is '
        || 'verifying them. fn_ca_ledger_day_manifest_backfill() attests every finished day '
        || 'the journal has, and the daily job calls it, so seeing this means that call did not '
        || 'run or could not write.',
      false, jsonb_build_object('unattested', v_unattested, 'days', v_missing));
  END IF;

  /* HOW WIDE THE MESH IS. The oldest re-read, in days, over every manifest -
     a manifest never re-read counts from the moment it was written. */
  SELECT max(extract(epoch from (now() - COALESCE(m.last_checked_at, m.created_at))) / 86400.0),
         count(*) FILTER (WHERE m.last_checked_at IS NULL)
    INTO v_oldest_age, v_never
    FROM public.ca_ledger_day_manifests m;

  IF COALESCE(v_oldest_age, 0) > 30 THEN
    /* Measured basis, 2026-09-07: the whole journal (35 days, 2.18M legs)
       re-reads inside the 60 s budget in about two nights. Thirty days is
       fifteen-fold headroom. When this fires the rotation can no longer cover
       the journal in a month, and the decision - a bigger budget or a longer
       rotation - is Dan's, made on this number. Warning, not critical: nothing
       has drifted, something has merely not been re-read lately. */
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_ledger_day_manifest_verify_all', 'unauthorized_adjustment', 'warning',
      'manifest-rotation-stale',
      0, NULL, NULL, 'ledger', 'ca_ledger_day_manifests',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'the oldest ledger-day manifest was last re-read ' || round(v_oldest_age, 1)
        || ' days ago: the nightly budget of ' || p_budget_ms || ' ms no longer re-reads the whole '
        || 'journal inside 30 days. Raise the budget (cron.job ca-ledger-day-manifest) or accept a '
        || 'longer rotation; either is a decision, not a repair.',
      true, jsonb_build_object('oldest_check_age_days', round(v_oldest_age, 2),
                               'never_checked', v_never, 'budget_ms', p_budget_ms));
  END IF;

  RETURN jsonb_build_object(
    'checked', v_checked, 'drifted', v_drifted, 'days', v_days,
    /* The coverage travels WITH the answer. "0 drifted" on its own was the
       defect #3463 was written for; "checked N" on its own is the one this
       migration was written for. */
    'unattested', v_unattested, 'unattested_days', v_missing,
    'deferred', v_deferred,
    'oldest_check_age_days', round(COALESCE(v_oldest_age, 0), 2),
    'never_checked', v_never,
    'budget_ms', p_budget_ms,
    'ms', round(extract(epoch from (clock_timestamp() - v_t0)) * 1000));
END $function$
