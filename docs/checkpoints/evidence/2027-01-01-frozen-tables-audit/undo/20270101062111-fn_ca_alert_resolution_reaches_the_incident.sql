CREATE OR REPLACE FUNCTION public.fn_ca_alert_resolution_reaches_the_incident()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
/* ONE STATEMENT, ONE ROLL-UP PER INCIDENT (2026-11-18, incident 075013fd).
   Bound AFTER UPDATE FOR EACH STATEMENT with transition tables. The FOR EACH
   ROW binding re-read a 7,693-member cause group once per resolved alert -
   169 ms each, ~880 s for one closer page - and the closer's whole
   transaction rolled back at its timeout. AFTER ROW triggers fired only after
   the statement had updated every row, so each per-row roll-up saw the same
   alert states; this evaluates each touched incident once against them.
   An alert resolved here is a row whose resolved went from not-true to true
   in this statement (the old row trigger's own test).

   The resolved rows are read from the transition tables ONCE, into a jsonb
   object keyed by alert id. Every later "was this alert resolved by this
   statement" is a key lookup (O(log n)), never a join the planner can turn
   into a nested loop: a tuplestore has no statistics, and a misestimated
   join of 5,000 resolved rows against 8,000 member events is the same
   quadratic this replaces (measured: 33 s). */
DECLARE
  v_state text; v_msg text; v_storm record; v_group record; v_mirror record; v_key text;
  v_members bigint; v_bad bigint; v_current boolean; v_final text;
  v_src text; v_first text; v_n bigint;
  v_set jsonb;        -- alert id -> {s: source, h: cause hash, ra: resolved_at, rn: resolution}
  v_pairs jsonb;      -- 'financial_alerts:'||source || chr(31) || exact cause-group key -> true
  v_isources text[];  -- distinct 'financial_alerts:'||source
  c_sep constant text := chr(31);
BEGIN
  IF TG_LEVEL <> 'STATEMENT' OR TG_OP <> 'UPDATE' OR TG_WHEN <> 'AFTER'
     OR TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'financial_alerts' THEN
    RAISE EXCEPTION 'fn_ca_alert_resolution_reaches_the_incident must be bound AFTER UPDATE FOR EACH STATEMENT on public.financial_alerts';
  END IF;

  SELECT count(*), min(r.id::text),
         jsonb_object_agg(r.id::text, jsonb_build_object('s', r.source, 'h', r.h,
           'ra', r.resolved_at, 'rn', r.resolution)),
         jsonb_object_agg('financial_alerts:' || r.source || c_sep || 'fa:' || r.source || ':' || r.h, true),
         array_agg(DISTINCT 'financial_alerts:' || r.source)
    INTO v_n, v_first, v_set, v_pairs, v_isources
    FROM (SELECT n.id, n.source, n.resolved_at, n.resolution,
                 md5(public.fn_ca_normalize_alert_text(left(n.message,200)) || '|' ||
                     public.fn_ca_normalize_alert_text(left(COALESCE(n.context->>'error',''),200))) AS h
            FROM ca_alert_resolution_new n JOIN ca_alert_resolution_old o ON o.id = n.id
           WHERE COALESCE(n.resolved,false) AND NOT COALESCE(o.resolved,false)) r;
  IF v_n = 0 THEN RETURN NULL; END IF;

  -- The original raise and resolution share transaction ownership before any
  -- incident row lock. A conflict cannot resolve between DO NOTHING and fallback.
  -- Every cause group this statement touches, locked once, in one sorted order.
  FOR v_key IN
    SELECT DISTINCT i.dedupe_key FROM public.ca_drift_incidents i
     WHERE i.status <> 'resolved' AND i.source = ANY (v_isources)
       AND (v_pairs ? (i.source || c_sep || i.dedupe_key)
         OR 'financial_alerts:' || (v_set -> (i.metadata->>'alert_id') ->> 's') = i.source
         OR EXISTS(SELECT 1 FROM public.ca_incident_events e WHERE e.incident_id=i.id
              AND e.kind IN ('created','recurred')
              AND 'financial_alerts:' || (v_set -> lower(e.detail->>'alert_id') ->> 's') = i.source))
     ORDER BY i.dedupe_key
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('ca-financial-incident-members:' || public.fn_ca_stable_dedupe_key(v_key),0));
  END LOOP;

  -- A cause group may contain different original entities. Lock its owner row
  -- before reading membership so concurrent final resolutions see prior commits.
  FOR v_group IN
    SELECT i.id,i.source,i.dedupe_key,i.occurrences,i.detected_at
      FROM public.ca_drift_incidents i
     WHERE i.status <> 'resolved' AND i.source = ANY (v_isources)
       AND (v_pairs ? (i.source || c_sep || i.dedupe_key)
         -- versioned_membership_survives_alert_refresh
         OR (right(i.dedupe_key,32) ~ '^[0-9a-f]{32}$'
           AND left(i.source, length('financial_alerts:')) = 'financial_alerts:'
           AND i.dedupe_key = 'fa:' || substr(i.source, length('financial_alerts:') + 1) || ':' || right(i.dedupe_key,32)
           AND EXISTS(SELECT 1 FROM public.ca_incident_events e
             WHERE e.incident_id=i.id AND e.kind IN ('created','recurred')
               AND e.detail->'financial_member_version'='1'::jsonb
               AND e.detail->>'source'=i.source
               AND 'financial_alerts:' || (v_set -> lower(e.detail->>'alert_id') ->> 's') = i.source)))
     ORDER BY i.id FOR UPDATE OF i
  LOOP
    BEGIN
      v_src := substr(v_group.source, length('financial_alerts:') + 1);

      -- A versioned member whose exact alert is still open makes the proof
      -- below count a bad member, so it cannot close: answer that first.
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.ca_incident_events e
          JOIN public.financial_alerts a ON a.id = CASE
            WHEN e.detail->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            THEN (e.detail->>'alert_id')::uuid END
         WHERE e.incident_id = v_group.id AND e.kind IN ('created','recurred')
           AND e.detail->'financial_member_version' = '1'::jsonb
           AND jsonb_typeof(e.detail->'alert_id') = 'string'
           AND a.source = v_src AND a.resolved IS NOT TRUE);

      v_members := NULL; v_bad := NULL; v_current := NULL; v_final := NULL;
      WITH members AS (
        SELECT e.id,e.detail,m.matches,m.current_member,m.current_id,m.all_resolved,
               m.legacy_event_count,m.mixed_bucket
        FROM public.ca_incident_events e
        CROSS JOIN LATERAL (
          SELECT count(*) AS matches,
                 COALESCE(bool_or(a.sel),false) AS current_member,
                 min(a.id::text) FILTER (WHERE a.sel) AS current_id,
                 bool_and(a.resolved IS TRUE) AS all_resolved,
                 (SELECT count(*) FROM public.ca_incident_events le
                   WHERE le.incident_id=v_group.id AND le.at=e.at
                     AND le.kind IN ('created','recurred')
                     AND NOT(le.detail ? 'financial_member_version')) AS legacy_event_count,
                 EXISTS(SELECT 1 FROM public.ca_incident_events ve
                   WHERE ve.incident_id=v_group.id AND ve.at=e.at
                     AND ve.kind IN ('created','recurred')
                     AND ve.detail ? 'financial_member_version') AS mixed_bucket
          FROM (
            -- sel: this member was resolved by this statement and that row
            -- selected this group (its exact cause key, or the versioned
            -- group shape it is a member of) - the old per-row own-id test.
            SELECT a.id,a.resolved,
                   COALESCE((v_set -> (a.id::text) ->> 's') = v_src
                     AND (v_group.dedupe_key = 'fa:' || v_src || ':' || (v_set -> (a.id::text) ->> 'h')
                       OR (right(v_group.dedupe_key,32) ~ '^[0-9a-f]{32}$'
                         AND v_group.dedupe_key = 'fa:' || v_src || ':' || right(v_group.dedupe_key,32))), false) AS sel
              FROM public.financial_alerts a
            WHERE e.detail->'financial_member_version'='1'::jsonb
              AND jsonb_typeof(e.detail->'alert_id')='string'
              AND a.id=CASE WHEN e.detail->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                           THEN (e.detail->>'alert_id')::uuid END
              AND a.source=v_src
            UNION ALL
            SELECT a.id,a.resolved,
                   COALESCE((v_set -> (a.id::text) ->> 's') = v_src
                     AND (v_group.dedupe_key = 'fa:' || v_src || ':' || (v_set -> (a.id::text) ->> 'h')
                       OR (right(v_group.dedupe_key,32) ~ '^[0-9a-f]{32}$'
                         AND v_group.dedupe_key = 'fa:' || v_src || ':' || right(v_group.dedupe_key,32))), false) AS sel
              FROM public.financial_alerts a
            WHERE NOT(e.detail ? 'financial_member_version')
              AND a.source=v_src AND a.created_at=e.at AND a.severity='critical'
              AND v_group.dedupe_key='fa:' || a.source || ':' || md5(
                public.fn_ca_normalize_alert_text(left(a.message,200)) || '|' ||
                public.fn_ca_normalize_alert_text(left(COALESCE(a.context->>'error',''),200)))
          ) a
        ) m
        WHERE e.incident_id=v_group.id AND e.kind IN ('created','recurred')
      )
      -- A legacy cron transaction can raise many originals at the same now().
      -- Individual permutation is unknown, but its complete same-source/cause/time
      -- set is proved when the alert count equals the original-event count and
      -- every member resolves. Mixed formats and missing/extra rows remain unknown.
      SELECT count(*),count(*) FILTER(WHERE matches<1
              OR (detail ? 'financial_member_version' AND matches<>1)
              OR (NOT(detail ? 'financial_member_version')
                  AND (matches<>legacy_event_count OR mixed_bucket))
              OR all_resolved IS DISTINCT FROM true
              OR detail->>'source' IS DISTINCT FROM v_group.source),
             COALESCE(bool_or(current_member),false),
             min(current_id)
        INTO v_members,v_bad,v_current,v_final FROM members
      HAVING count(*) FILTER (WHERE detail ? 'financial_member_version')
           = count(DISTINCT lower(detail->>'alert_id')) FILTER (WHERE detail ? 'financial_member_version');
      IF v_members>0 AND v_members=v_group.occurrences AND v_bad=0 AND v_current THEN
        UPDATE public.ca_drift_incidents SET status='resolved',
          resolved_at=GREATEST(now(),detected_at),closure_basis='verified_remeasured',
          correction_ref=COALESCE(NULLIF(correction_ref,''),'verified: every exact cause-group source alert is resolved'),
          root_cause=COALESCE(NULLIF(root_cause,''),
            'This incident is a same-cause financial alert group. Every exact original source alert or complete legacy transaction set is resolved. Typed entity fields retain the first witness; metadata retains the latest witness.'),
          resolution=COALESCE(NULLIF(resolution,'') || ' | ','') ||
            'Verified all ' || v_members || ' exact original source alert members resolved; the final original transition was ' || v_final || '. No financial operation was replayed for incident closure.'
        WHERE id=v_group.id AND status<>'resolved';
      END IF;
    EXCEPTION
      WHEN query_canceled THEN RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        BEGIN
          INSERT INTO public.ca_incident_file_failures
            (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
          VALUES ('fn_ca_alert_resolution_reaches_the_incident',
                  'propagate:alert->incident:' || v_first,
                  'unknown', 'warning', 0, v_state,
                  'a resolved alert did not close the incident mirroring it: incident '
                    || v_group.id::text || ' (' || v_n || ' alerts resolved in the statement): ' || v_msg);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        RAISE WARNING 'fn_ca_alert_resolution_reaches_the_incident failed: %', v_msg;
    END;
  END LOOP;

  -- Mirrors: an open incident whose metadata names an alert this statement
  -- resolved closes with that alert. Open incidents are few; each is a key
  -- lookup into the resolved set.
  FOR v_mirror IN
    SELECT i.id, (i.metadata->>'alert_id')::uuid::text AS alert_id
      FROM public.ca_drift_incidents i
     WHERE i.status <> 'resolved'
       AND i.metadata->>'alert_id' ~ '^[0-9a-fA-F-]{36}$'
     ORDER BY i.id
  LOOP
    CONTINUE WHEN NOT (v_set ? v_mirror.alert_id);
    BEGIN
      UPDATE public.ca_drift_incidents i
         SET status      = 'resolved',
             resolved_at = GREATEST(COALESCE((v_set -> v_mirror.alert_id ->> 'ra')::timestamptz, now()), i.detected_at),
             correction_ref = COALESCE(NULLIF(i.correction_ref,''),
                                       'verified: closed with financial alert ' || v_mirror.alert_id),
             root_cause  = COALESCE(NULLIF(i.root_cause,''),
                            'This incident is a mirror of financial alert ' || v_mirror.alert_id
                            || ', raised by ' || COALESCE(v_set -> v_mirror.alert_id ->> 's','an unnamed source')
                            || '. The condition it describes was diagnosed and closed on that '
                            || 'alert; this row exists only because the alert was copied onto '
                            || 'the drift board when it was raised.'),
             resolution  = COALESCE(NULLIF(i.resolution,'') || ' | ', '')
                           || 'Closed with the financial alert it mirrors ('
                           || v_mirror.alert_id || '): '
                           || COALESCE(NULLIF(v_set -> v_mirror.alert_id ->> 'rn',''), 'no note given on the alert')
       WHERE i.id = v_mirror.id
         AND i.status <> 'resolved'
         AND (left(i.source,length('financial_alerts:'))<>'financial_alerts:'
           OR i.source='financial_alerts:' || (v_set -> v_mirror.alert_id ->> 's'))
         AND NOT(left(i.source,length('financial_alerts:'))='financial_alerts:'
           AND right(i.dedupe_key,32) ~ '^[0-9a-f]{32}$'
           AND i.dedupe_key='fa:' || substr(i.source,length('financial_alerts:')+1) || ':' || right(i.dedupe_key,32));
    EXCEPTION
      WHEN query_canceled THEN RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        BEGIN
          INSERT INTO public.ca_incident_file_failures
            (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
          VALUES ('fn_ca_alert_resolution_reaches_the_incident',
                  'propagate:alert->incident:' || v_mirror.alert_id,
                  'unknown', 'warning', 0, v_state,
                  'a resolved alert did not close the incident mirroring it: ' || v_msg);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        RAISE WARNING 'fn_ca_alert_resolution_reaches_the_incident failed: %', v_msg;
    END;
  END LOOP;

  -- The same original resolution transition also owns its capped aggregate.
  -- Lock first, then read membership in a NEW command snapshot: concurrent last
  -- members must observe the predecessor commit, rather than both leave it open.
  FOR v_storm IN
    SELECT i.id,i.source,i.occurrences,i.detected_at,i.metadata FROM public.ca_drift_incidents i
     WHERE i.status<>'resolved'
       AND i.source = ANY (v_isources)
       AND i.dedupe_key='storm:' || i.source
     ORDER BY i.id FOR UPDATE OF i
  LOOP
    BEGIN
      v_src := substr(v_storm.source, length('financial_alerts:') + 1);

      -- A member whose exact alert of this source is still open is a bad
      -- member of the proof below: it cannot close.
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.ca_incident_events e
          JOIN public.financial_alerts a ON a.id = CASE
            WHEN jsonb_typeof(e.detail->'alert_id')='string'
              AND e.detail->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            THEN (e.detail->>'alert_id')::uuid END
         WHERE e.incident_id = v_storm.id AND e.kind = 'recurred'
           AND a.source = v_src AND a.resolved IS NOT TRUE);

      v_members := NULL; v_bad := NULL; v_current := NULL;
      SELECT count(*),count(*) FILTER(WHERE a.id IS NULL
                 OR a.source IS DISTINCT FROM v_src OR a.resolved IS DISTINCT FROM true),
             COALESCE(bool_or((v_set -> (a.id::text) ->> 's') = v_src),false)
        INTO v_members,v_bad,v_current
        FROM public.ca_incident_events e
        LEFT JOIN public.financial_alerts a ON a.id=CASE
          WHEN jsonb_typeof(e.detail->'alert_id')='string'
            AND e.detail->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          THEN (e.detail->>'alert_id')::uuid END
       WHERE e.incident_id=v_storm.id AND e.kind='recurred'
      HAVING (v_src='Tournament.atomic_finish_refused' AND v_storm.metadata->>'storm_member_version'='1')
          OR (count(DISTINCT a.id)=count(*)
            AND bool_and(COALESCE(e.detail->'financial_member_version'='1'::jsonb
                  AND e.detail->>'source'='financial_alerts:' || v_src,false)));
      IF v_members>0 AND v_members=v_storm.occurrences AND v_bad=0 AND v_current THEN
        UPDATE public.ca_drift_incidents SET status='resolved',
          resolved_at=GREATEST(now(),detected_at),
          closure_basis='verified_remeasured',
          correction_ref='verified: every exact storm member financial alert is resolved',
          root_cause='The original findings were resolved by their authoritative financial alert transitions. This capped incident retained their exact alert identities and every member now has a resolved financial record.',
          resolution='Closed in the last member financial alert resolution transaction after verifying all exact members exist, belong to this source and are resolved. No chips moved for incident closure.'
        WHERE id=v_storm.id AND status<>'resolved';
      END IF;
    EXCEPTION
      WHEN query_canceled THEN RAISE;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        BEGIN
          INSERT INTO public.ca_incident_file_failures
            (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
          VALUES ('fn_ca_alert_resolution_reaches_the_incident',
                  'propagate:alert->incident:' || v_first,
                  'unknown', 'warning', 0, v_state,
                  'a resolved alert did not close the incident mirroring it: storm '
                    || v_storm.id::text || ' (' || v_n || ' alerts resolved in the statement): ' || v_msg);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
        RAISE WARNING 'fn_ca_alert_resolution_reaches_the_incident failed: %', v_msg;
    END;
  END LOOP;
  RETURN NULL;
EXCEPTION
  WHEN query_canceled THEN RAISE;
  WHEN OTHERS THEN
  /* Never roll back the resolve that triggered us - but never disappear
     either. RAISE WARNING alone is how this defect hid from its own author. */
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
  BEGIN
    INSERT INTO public.ca_incident_file_failures
      (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
    VALUES ('fn_ca_alert_resolution_reaches_the_incident',
            'propagate:alert->incident:' || COALESCE(v_first, 'statement'),
            'unknown', 'warning', 0, v_state,
            'a resolved alert did not close the incident mirroring it: ' || v_msg);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RAISE WARNING 'fn_ca_alert_resolution_reaches_the_incident failed: %', v_msg;
  RETURN NULL;
END $function$;
