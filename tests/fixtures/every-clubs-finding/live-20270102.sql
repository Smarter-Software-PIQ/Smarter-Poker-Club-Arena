-- Production's own bodies, read January 2, 2027, 7:20 AM Central. The proof installs the migration over them.
CREATE OR REPLACE FUNCTION public.fn_ca_is_fixture_account(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND COALESCE(p.is_horse, false))
    AND (
      p_user_id::text LIKE '00000000-0000-0000-0000-%'
      OR EXISTS (SELECT 1 FROM public.ca_cert_accounts c WHERE c.user_id = p_user_id AND c.active)
      OR EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id AND u.email LIKE '%.invalid')
    );
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_is_cert_account(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- DEFINER, like fn_ca_is_fixture_account. It reads auth.users, which `authenticated` cannot
  -- select from, so as INVOKER it answered one thing for service_role and another for everyone
  -- else - a predicate whose result depended on the caller rather than the account.
  --
  -- A HORSE IS A PLAYER (CLAUDE.md 10.5), so it is never certification equipment, whatever its
  -- address looks like. The fleet shares an email domain, which classified 468 of them as test
  -- equipment until 2026-09-08.
  SELECT p_user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND COALESCE(p.is_horse, false))
    AND (
      EXISTS (SELECT 1 FROM public.ca_cert_accounts c WHERE c.user_id = p_user_id AND c.active)
      OR p_user_id::text LIKE '00000000-0000-0000-0000-%'
      OR EXISTS (SELECT 1 FROM auth.users u
                  WHERE u.id = p_user_id
                    AND (u.email LIKE '%@horses.smarter.poker'
                         OR u.email LIKE '%.invalid'))
    );
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_user_id
       AND (p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
         OR p.email LIKE 'club-create-cert-%@smarter-poker.invalid')
       AND NOT COALESCE(p.is_horse, false)
       AND NOT COALESCE(p.is_admin, false)
  )
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only(p_kind text, p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The people of record of fn_accounting_invoice_party_users BEFORE its
  -- certification filter, including soft-deleted certification accounts
  -- (20261130132056, hardened 20261228141801). PostDeploy certification
  -- runs soft-delete their temporary owner profile (profiles.status='deleted')
  -- when finished; filtering status<>'deleted' here made raw empty and
  -- caused fn_deliver_accounting_invoice to raise
  -- accounting_invoice_recipient_missing on Monday close. A party is
  -- certification-only iff it has at least one recorded identity (active or
  -- deleted) and EVERY recorded identity is a reserved certification identity.
  -- Any real owner/admin (active or deleted) makes this return false, so
  -- real clubs with deleted owners still refuse as before.
  WITH raw_all AS (
    SELECT DISTINCT p.id FROM public.profiles p WHERE p.id IN (
      SELECT p_id WHERE p_kind IN ('agent','player')
      UNION SELECT c.owner_id FROM public.clubs c WHERE p_kind = 'club' AND c.id = p_id
      UNION SELECT m.user_id FROM public.club_members m WHERE p_kind = 'club' AND m.club_id = p_id
        AND m.role IN ('owner','co_owner','admin') AND COALESCE(m.status,'active') IN ('active','approved')
        AND m.membership_lifecycle_status = 'active'
      UNION SELECT u.owner_id FROM public.unions u WHERE p_kind = 'union' AND u.id = p_id
      UNION SELECT a.user_id FROM public.union_admins a WHERE p_kind = 'union' AND a.union_id = p_id
        AND public.fn_union_overseer_of_record(p_id, a.user_id)))
  SELECT EXISTS (SELECT 1 FROM raw_all)
     AND NOT EXISTS (SELECT 1 FROM raw_all r WHERE NOT public.fn_ca_reserved_certification_identity(r.id))
$function$;

CREATE OR REPLACE FUNCTION smarter_private.sp_counted_club_ids()
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(array_agg(x.id), '{}'::uuid[])
    FROM (SELECT c.id FROM public.clubs c
           WHERE NOT coalesce(public.fn_ca_is_fixture_account(c.owner_id), false)
          UNION
          SELECT u.id FROM public.unions u) x
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_is_midway_scope(p_union_id uuid DEFAULT NULL::uuid, p_club_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((
    -- THE FOUR ESTATES (Dan, 2026-09-03): Midway Union with Club JAQK and
    -- SHARK CLUB inside it, and Deep Stack Society standing alone. Until
    -- chip standard Phase 4.3 (2026-09-04) this scope was Midway only, so an
    -- incident about Deep Stack Society's money - its jackpot reserve running
    -- dry, a payout that could not reconcile - was dropped before it was
    -- filed. Deep Stack is an estate; its incidents file.
    -- platform-substrate incidents: no entity dimension anywhere = global
    -- checks (supply, suspense, guards, crons, diamonds) that protect every
    -- union including Midway. These always file.
    (p_union_id IS NULL AND p_club_id IS NULL AND p_table_id IS NULL
     AND p_tournament_id IS NULL
     AND COALESCE(p_metadata->>'union_id','') = ''
     AND COALESCE(p_metadata->>'club_id','') = '')
    OR p_union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    OR p_club_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id = p_club_id
         AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.tables t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_table_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR EXISTS (
      SELECT 1 FROM public.tournaments t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_tournament_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR COALESCE(p_metadata->>'union_id', '') = 'fade0000-0000-0000-0000-000000000001'
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id::text = COALESCE(p_metadata->>'club_id', '')
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )), false);
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_incidents_stay_in_midway()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.fn_ca_is_midway_scope(
    NEW.union_id, NEW.club_id, NEW.table_id, NEW.tournament_id, NEW.metadata
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_stable_dedupe_key(p_key text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* Strips a trailing period label: :2026-09-06, :2026-09-06-18, :2026-36.
     Used ONLY together with an equal discrepancy, so an hourly bucket that
     reports a different number is never folded into another one. */
  SELECT regexp_replace($1, ':([0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]{2})?|[0-9]{4}-[0-9]{1,2})$', '')
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_normalize_alert_text(p_text text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* Order matters. UUIDs first (digits and hyphens), then timestamps, then
     decimals, then bare integers, then whitespace. What is left is the WORDS,
     which is what distinguishes one cause from another. */
  SELECT regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(
                   lower(coalesce(p_text, '')),
                   '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
                   '<id>', 'g'),
                 '\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|z)?',
                 '<ts>', 'g'),
               '\d+\.\d+', '<amt>', 'g'),
             '\d+', '<n>', 'g'),
           '\s+', ' ', 'g')
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_raise_drift_incident(p_source text, p_classification text, p_severity text, p_dedupe_key text, p_discrepancy numeric DEFAULT NULL::numeric, p_expected numeric DEFAULT NULL::numeric, p_actual numeric DEFAULT NULL::numeric, p_layer text DEFAULT NULL::text, p_entity_type text DEFAULT NULL::text, p_entity_id uuid DEFAULT NULL::uuid, p_club_id uuid DEFAULT NULL::uuid, p_union_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_hand_id uuid DEFAULT NULL::uuid, p_settlement_id text DEFAULT NULL::text, p_wallet_ids uuid[] DEFAULT NULL::uuid[], p_transaction_ids uuid[] DEFAULT NULL::uuid[], p_suspected_cause text DEFAULT NULL::text, p_ledger_balanced boolean DEFAULT NULL::boolean, p_metadata jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET lock_timeout TO '50ms'
AS $function$
DECLARE
  v_id uuid;
  v_class text := p_classification;
  v_sev   text := lower(COALESCE(p_severity,'critical'));
  v_stable text;
  v_financial_member jsonb := '{}'::jsonb;
  /* A FINDING RECORDS ITS CURRENCY (2026-09-29, Diamond Phase 10). A finding
     whose metadata says asset = diamonds is recorded in diamonds, and its
     alert and headline say Diamonds: the engine's DiamondCustody alerts
     (their context already carries the tag), the Diamond supply snapshot and
     the Diamond rule trigger. Every other finding is filed in chips, word for
     word as before. The headline names the rule when there is one, else the
     detector, and the Diamonds in doubt when there are any. */
  v_currency text := CASE WHEN lower(COALESCE(p_metadata->>'asset', '')) = 'diamonds'
                          THEN 'diamonds' ELSE 'club_chips' END;
  v_diamond_headline text := COALESCE('Diamond rule ' || (p_metadata->>'rule'), p_source)
    || CASE WHEN COALESCE(p_discrepancy, 0) <> 0
            THEN ': ' || to_char(p_discrepancy, 'FM999999999990') || ' Diamonds in doubt'
            ELSE ' is ' || v_sev END;
BEGIN
  IF NOT public.fn_ca_is_midway_scope(
    p_union_id, p_club_id, p_table_id, p_tournament_id, p_metadata
  ) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_detector_registry r WHERE r.source = p_source AND r.status = 'retired') THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ca_detector_registry (source, owner, sla_hours, note)
  VALUES (p_source, 'unassigned', 24, 'auto-registered on first sight (Phase 6 gate); give it an owner')
  ON CONFLICT (source) DO NOTHING;

  IF v_class IS NULL OR v_class NOT IN (
      'ledger_imbalance','settlement_error','duplicate_payment','missing_payment',
      'projection_delay','cache_mismatch','reporting_mismatch','delayed_event',
      'duplicate_event','rounding_error','incorrect_rake','incorrect_weighted_rake',
      'incorrect_rakeback','bbj_error','treasury_error','credit_line_error',
      'cross_club_posting','cross_union_posting','unauthorized_adjustment',
      'historical_migration','unknown') THEN
    v_class := 'unknown';
  END IF;
  IF v_sev NOT IN ('critical','warning','info') THEN v_sev := 'critical'; END IF;

  -- Keep validated original alert identity in the append-only event at the
  -- original raise, including recurrence and concurrent insertion fallback.
  IF left(p_source,length('financial_alerts:'))='financial_alerts:' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ca-financial-incident-members:' || public.fn_ca_stable_dedupe_key(p_dedupe_key),0));
    v_financial_member:=jsonb_build_object('financial_member_version',1,'alert_id',
      CASE WHEN jsonb_typeof(p_metadata->'alert_id')='string'
        AND p_metadata->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND EXISTS(SELECT 1 FROM public.financial_alerts a
          WHERE a.id=CASE WHEN p_metadata->>'alert_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                         THEN (p_metadata->>'alert_id')::uuid END
            AND a.source=substr(p_source,length('financial_alerts:')+1)
            AND a.severity='critical')
      THEN lower(p_metadata->>'alert_id') ELSE NULL END);
  END IF;
  UPDATE public.ca_drift_incidents
     SET occurrences  = occurrences + 1,
         last_seen_at = now(),
         discrepancy_amount = COALESCE(p_discrepancy, discrepancy_amount),
         actual_amount      = COALESCE(p_actual, actual_amount),
         expected_amount    = COALESCE(p_expected, expected_amount),
         suspected_cause    = COALESCE(p_suspected_cause, suspected_cause),
         metadata           = COALESCE(p_metadata, metadata)
   WHERE dedupe_key = p_dedupe_key AND status <> 'resolved'
   RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    INSERT INTO public.ca_incident_events (incident_id, kind, detail)
    VALUES (v_id, 'recurred', jsonb_build_object('source', p_source,
            'discrepancy', p_discrepancy) || v_financial_member);
    RETURN v_id;
  END IF;

  /* ONE STANDING CONDITION IS ONE INCIDENT (2026-09-06).
     A sweep that puts the date in its key defeats the exact-match fold above
     and files a fresh critical every run: sweep:fn_bbj_promo_bank_check:
     2026-09-02 .. -09-06, five rows, all 6705.21, one condition.

     The amount is what makes this safe. `diamond-unexplained:2026-09-02-18`
     is an hourly bucket where each bucket is a DIFFERENT event, so folding on
     the key alone would hide real ones. A standing condition re-reports the
     same number; a new event reports a new one. Same detector, same key
     without its period label, same discrepancy - then and only then is it the
     same finding said twice. */
  v_stable := public.fn_ca_stable_dedupe_key(p_dedupe_key);
  IF v_stable <> p_dedupe_key THEN
    UPDATE public.ca_drift_incidents
       SET occurrences     = occurrences + 1,
           last_seen_at    = now(),
           suspected_cause = COALESCE(p_suspected_cause, suspected_cause),
           metadata        = COALESCE(p_metadata, metadata)
     WHERE status <> 'resolved'
       AND source = p_source
       AND public.fn_ca_stable_dedupe_key(dedupe_key) = v_stable
       AND COALESCE(discrepancy_amount,0) = COALESCE(p_discrepancy,0)
     RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.ca_incident_events (incident_id, kind, detail)
      VALUES (v_id, 'recurred', jsonb_build_object(
        'source', p_source, 'rotated_key', p_dedupe_key,
        'note', 'same condition under a new period label; folded rather than re-filed') || v_financial_member);
      RETURN v_id;
    END IF;
  END IF;

  /* DETECTOR STORM CAP (2026-09-09). One source cannot own the board.
     Reached only after the exact-key fold and the stable-key fold above have
     both declined to absorb this finding, i.e. it really would be a NEW row. */
  IF (SELECT count(*) FROM public.ca_drift_incidents
       WHERE source = p_source AND status <> 'resolved') >= 25 THEN
    IF left(p_source,length('financial_alerts:'))='financial_alerts:' THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('ca-financial-incident-members:storm:' || p_source,0));
    END IF;
    UPDATE public.ca_drift_incidents
       SET occurrences = occurrences + 1, last_seen_at = now()
     WHERE dedupe_key = 'storm:' || p_source AND status <> 'resolved'
     RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      INSERT INTO public.ca_drift_incidents (
        classification, severity, layer, source, dedupe_key,
        discrepancy_amount, suspected_cause, metadata)
      VALUES ('unknown', v_sev, COALESCE(p_layer,'unknown'), p_source,
        'storm:' || p_source, 0,
        'DETECTOR STORM: this source has 25 or more open incidents, so further findings are counted here rather than filed as new rows. See this incident''s event log for the original capped finding keys and reported discrepancies; this branch does not create a separate financial_alerts row for each finding. Fix the detector, or the condition behind it, then resolve this.',
        jsonb_build_object('storm', true, 'capped_from', p_dedupe_key)
          || CASE WHEN p_source='financial_alerts:Tournament.atomic_finish_refused'
               THEN jsonb_build_object('storm_member_version',1) ELSE '{}'::jsonb END)
      ON CONFLICT (dedupe_key) WHERE status <> 'resolved' DO NOTHING
      RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        UPDATE public.ca_drift_incidents
           SET occurrences = occurrences + 1, last_seen_at = now()
         WHERE dedupe_key = 'storm:' || p_source AND status <> 'resolved'
         RETURNING id INTO v_id;
      END IF;
    END IF;
    IF v_id IS NOT NULL THEN
      INSERT INTO public.ca_incident_events (incident_id, kind, detail)
      VALUES (v_id, 'recurred', jsonb_build_object(
        'source', p_source, 'capped_dedupe_key', p_dedupe_key,
        'discrepancy', p_discrepancy, 'suspected_cause', p_suspected_cause,
        'note', 'counted on the storm incident: this source is over its open-incident cap')
        || CASE WHEN p_source='financial_alerts:Tournament.atomic_finish_refused'
             THEN jsonb_build_object('alert_id',p_metadata->'alert_id') ELSE '{}'::jsonb END || v_financial_member);
    END IF;
    RETURN v_id;
  END IF;

  INSERT INTO public.ca_drift_incidents (
    classification, severity, layer, source, dedupe_key,
    union_id, club_id, entity_type, entity_id, table_id, tournament_id,
    hand_id, settlement_id, wallet_ids, transaction_ids,
    expected_amount, actual_amount, discrepancy_amount,
    ledger_balanced, suspected_cause, metadata, currency)
  VALUES (
    v_class, v_sev, COALESCE(p_layer,'unknown'), p_source, p_dedupe_key,
    p_union_id, p_club_id, p_entity_type, p_entity_id, p_table_id, p_tournament_id,
    p_hand_id, p_settlement_id, p_wallet_ids, p_transaction_ids,
    p_expected, p_actual, COALESCE(p_discrepancy, 0),
    p_ledger_balanced, p_suspected_cause, COALESCE(p_metadata,'{}'::jsonb), v_currency)
  ON CONFLICT (dedupe_key) WHERE status <> 'resolved' DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    UPDATE public.ca_drift_incidents
       SET occurrences     = occurrences + 1,
           last_seen_at    = now(),
           suspected_cause = COALESCE(p_suspected_cause, suspected_cause),
           metadata        = COALESCE(p_metadata, metadata)
     WHERE dedupe_key = p_dedupe_key AND status <> 'resolved'
     RETURNING id INTO v_id;
    IF v_id IS NOT NULL AND v_financial_member <> '{}'::jsonb THEN
      INSERT INTO public.ca_incident_events(incident_id,kind,detail)
      VALUES(v_id,'recurred',jsonb_build_object('source',p_source,'discrepancy',p_discrepancy) || v_financial_member);
    END IF;
    RETURN v_id;
  END IF;

  INSERT INTO public.ca_incident_events (incident_id, kind, detail)
  VALUES (v_id, 'created', jsonb_build_object('source', p_source) || v_financial_member);

  BEGIN
    PERFORM public.fn_raise_server_financial_alert(
      v_sev, 'drift_incident:' || p_source,
      CASE WHEN v_currency = 'diamonds' THEN v_diamond_headline
           ELSE v_class || ' drift ' || COALESCE(p_discrepancy,0)::text || ' chips' END,
      jsonb_build_object('incident_id', v_id) || COALESCE(p_metadata,'{}'::jsonb));
  EXCEPTION WHEN OTHERS THEN
    -- A mirror alert that met a lock is queued with its finding.
    IF SQLSTATE IN ('55P03', '40P01') THEN RAISE; END IF;
  END;

  IF p_severity = 'info' THEN
    NULL;
  ELSIF (SELECT count(*) FROM public.ca_drift_incidents
       WHERE created_at > now() - interval '2 minutes') >= 10
       AND abs(COALESCE(p_discrepancy, 0)) < (SELECT t.large_amount FROM smarter_private.ca_money_page_terms() t) THEN
    INSERT INTO public.ca_incident_events (incident_id, kind, detail)
    VALUES (v_id, 'notified', jsonb_build_object('storm_suppressed', true));
  ELSE
    -- A page that meets a lock is queued with its finding, never lost.
    PERFORM set_config('ca.finding_can_be_queued', 'on', true);
    PERFORM public.fn_ca_incident_notify(
      v_id, 'notified',
      CASE WHEN v_currency = 'diamonds' THEN v_diamond_headline
           /* A FINDING WITH NO AMOUNT IS NOT A CHIP DRIFT (2026-10-15). A
              liveness check (the knockout door, tables that cannot deal)
              files at 0.00 and is let through by fn_ca_incident_notify; its
              title named "0.00 chip drift" and hid which check fired. It is
              headlined by its detector, as a Diamond rule already is. */
           WHEN COALESCE(p_discrepancy, 0) = 0 THEN p_source || ' is ' || v_sev
           ELSE to_char(COALESCE(p_discrepancy,0),'FM999999999990.00') || ' chip drift: ' || v_class END,
      false);
    PERFORM set_config('ca.finding_can_be_queued', '', true);
  END IF;

  RETURN v_id;
EXCEPTION WHEN OTHERS THEN
  DECLARE v_state text; v_msg text;
  BEGIN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    /* AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT (2027-01-01). A money or
       game write raises a finding inside its own transaction. Another open
       transaction may own the same incident row, so a lock here is waited for
       50 ms at most and the finding is then filed after the commit, by
       smarter_private.ca_owner_pages_drain. Nothing is lost: it is queued in
       this same transaction. */
    IF v_state IN ('55P03', '40P01') THEN
      BEGIN
        INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object(
          'p_source', to_jsonb(p_source), 'p_classification', to_jsonb(p_classification), 'p_severity', to_jsonb(p_severity),
          'p_dedupe_key', to_jsonb(p_dedupe_key), 'p_discrepancy', to_jsonb(p_discrepancy), 'p_expected', to_jsonb(p_expected),
          'p_actual', to_jsonb(p_actual), 'p_layer', to_jsonb(p_layer), 'p_entity_type', to_jsonb(p_entity_type),
          'p_entity_id', to_jsonb(p_entity_id), 'p_club_id', to_jsonb(p_club_id), 'p_union_id', to_jsonb(p_union_id),
          'p_table_id', to_jsonb(p_table_id), 'p_tournament_id', to_jsonb(p_tournament_id), 'p_hand_id', to_jsonb(p_hand_id),
          'p_settlement_id', to_jsonb(p_settlement_id), 'p_wallet_ids', to_jsonb(p_wallet_ids), 'p_transaction_ids', to_jsonb(p_transaction_ids),
          'p_suspected_cause', to_jsonb(p_suspected_cause), 'p_ledger_balanced', to_jsonb(p_ledger_balanced), 'p_metadata', to_jsonb(p_metadata)));
        RETURN NULL;
      EXCEPTION WHEN OTHERS THEN
        v_msg := v_msg || ' (and it could not be queued: ' || SQLERRM || ')';
      END;
    END IF;
    RAISE WARNING 'fn_ca_raise_drift_incident(%) failed: %', p_source, v_msg;
    BEGIN
      INSERT INTO public.ca_incident_file_failures
        (source, dedupe_key, classification, severity, discrepancy, sqlstate, message)
      VALUES (p_source, p_dedupe_key, v_class, v_sev, p_discrepancy, v_state, v_msg);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_financial_alert_to_incident()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET lock_timeout TO '50ms'
AS $function$
DECLARE
  v_dedupe text;
  v_echo_id uuid;
  v_severity text;
  v_shape text;
BEGIN
  IF NEW.severity <> 'critical' THEN RETURN NEW; END IF;
  IF NEW.source LIKE 'drift_incident:%' THEN RETURN NEW; END IF;

  /* A RESOLVED SETTLEMENT DOES NOT OPEN A LIVE INCIDENT (2026-09-24). A
     row inserted already resolved=true is a settlement's own proof that
     the damage it names is already fixed and restored - not a live
     condition. This trigger is AFTER INSERT ONLY, so an incident opened
     here from an already-resolved row can never close itself; it would
     sit open and re-escalate forever for something already fixed. */
  IF NEW.resolved THEN RETURN NEW; END IF;

  /* A REFUSED HAND IS A RATE, NOT AN INCIDENT (2026-09-09). */
  IF NEW.source = 'ServerTableEngine.authoritative_hand_semantic_refusal'
     OR COALESCE(NEW.context->>'error', '') LIKE '%authoritative_hand_semantic_refusal%' THEN
    RETURN NEW;
  END IF;

  /* A HANDOFF THAT NAMES ITS SUCCESSOR IS NOT AN INCIDENT (2026-09-10). */
  IF NEW.source = 'ServerTableEngine.post_commit_obligations_pending' THEN
    RETURN NEW;
  END IF;

  /* ONE CAUSE IS ONE INCIDENT (2026-09-09). The key is the SHAPE of the
     finding, not its instance. */
  v_shape := public.fn_ca_normalize_alert_text(left(NEW.message, 200))
             || '|' ||
             public.fn_ca_normalize_alert_text(left(COALESCE(NEW.context->>'error', ''), 200));

  v_dedupe := CASE
      -- A failed post-hand obligation belongs to this exact table/hand. Keep its
      -- exact entity; normalizing hand numbers must not merge another leave.
      WHEN NEW.source IN ('postHandTasks.leave_pending_failed', 'postHandTasks.hand_history_failed')
        THEN 'fa:' || NEW.source || ':'
          || CASE
              WHEN jsonb_typeof(NEW.context->'table_id') = 'string'
               AND (NEW.context->>'table_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
               AND jsonb_typeof(NEW.context->'hand_number') = 'number'
               AND (NEW.context->>'hand_number') ~ '^[1-9][0-9]*$'
               AND (length(NEW.context->>'hand_number') < 19
                    OR (length(NEW.context->>'hand_number') = 19
                        AND (NEW.context->>'hand_number') COLLATE "C" <= '9223372036854775807'))
              THEN 'table:' || (NEW.context->>'table_id')::uuid::text
                   || ':hand:' || (NEW.context->>'hand_number')
              ELSE 'alert:' || NEW.id::text
             END
          || ':' || md5(v_shape)
      -- A terminal refusal belongs to one tournament. Normalizing the error
      -- removes its UUID; shape-only folding then mixes different events.
      -- Without an entity, retain the original alert as its own unknown.
      WHEN NEW.source = 'Tournament.atomic_finish_refused'
        THEN 'fa:Tournament.atomic_finish_refused:'
          || COALESCE(NULLIF(lower(NEW.context->>'tournament_id'), ''),
                      'alert:' || NEW.id::text)
          || ':' || md5(v_shape)
      WHEN NEW.source ~* 'prize_credit_failed' AND NULLIF(NEW.context->>'tournament_id','') IS NOT NULL
        THEN 'fa:prize_credit_failed:' || (NEW.context->>'tournament_id')
      ELSE 'fa:' || NEW.source || ':' || md5(v_shape) END;

  -- Echo selection and the original raise share the same transaction owner.
  PERFORM pg_advisory_xact_lock(hashtextextended('ca-financial-incident-members:' || public.fn_ca_stable_dedupe_key(v_dedupe),0));
  SELECT i.id INTO v_echo_id FROM public.ca_drift_incidents i
   WHERE i.dedupe_key = v_dedupe AND i.status = 'resolved'
     AND i.resolved_at > now() - interval '48 hours'
     AND i.suspected_cause = left(NEW.message, 300)
     AND NOT EXISTS(SELECT 1 FROM public.ca_drift_incidents active_group
       WHERE active_group.dedupe_key=v_dedupe AND active_group.status<>'resolved')
   ORDER BY i.resolved_at DESC LIMIT 1;
  IF v_echo_id IS NOT NULL THEN
    UPDATE public.ca_drift_incidents SET occurrences = occurrences + 1 WHERE id = v_echo_id;
    INSERT INTO public.ca_incident_events (incident_id, at, kind, actor_label, detail)
    VALUES (v_echo_id, now(), 'comment', 'system',
            jsonb_build_object('note', 'Byte-identical echo of this resolved incident re-reported by '
              || NEW.source || '; folded without re-paging (alert ' || NEW.id || ').'));
    RETURN NEW;
  END IF;

  /* A DRIFT INCIDENT IS CRITICAL WHEN CHIPS ARE AT STAKE (2026-09-10). */
  v_severity := CASE
      WHEN NEW.source ~* 'conservation' THEN 'info'
      /* THE ENGINE ALREADY DECIDED THIS ONE (2026-09-12, incident bf4ef6e0).
         ServerTableEngineSettlement.runStep raises a financial alert ONLY when
         its moneyCritical argument is true, so every postHandTasks.* row here
         is already filtered to "this moves chips" - the five steps that move
         none (promo_playthrough, horse_rebuys, chip_continuity, horse_cashouts,
         deferred_sitouts) never arrive. Re-deciding it in SQL downgraded all of
         them, on two broken tests: a source-name scan for money words, which
         'leave_pending' fails while returning a player's whole stack to their
         wallet; and COALESCE(discrepancy, amount, 0) = 0 as proof of zero, when
         runStep writes neither key - 0 of 1,551 alerts in seven days carry one,
         so the test was unconditionally true and this branch could only ever
         return info. And info is not a colour: fn_ca_raise_drift_incident opens
         with IF p_severity = 'info' THEN NULL, so six failures across six
         tables paged nobody. When the engine asserts moves_chips in the
         context, that fact decides; absent, critical, because absent must fail
         toward being seen. Compared as text rather than cast to boolean on
         purpose: this trigger ends in EXCEPTION WHEN OTHERS ... RETURN NEW, so
         a bad cast would silently stop creating incidents rather than raise. */
      /* A HAND REFUSED FOR LOST OWNERSHIP IS A WARNING (2026-10-02). runStep
         re-reports the engine's own lease refusal - the one exempted above as
         authoritative_hand_semantic_refusal - under postHandTasks.hand_history_failed.
         The engine refused before writing (it could not prove it owns the
         table), so nothing moved; the successor commits the exact hand or it
         was never played (812 of 812 since 2026-10-01). Warning, not critical:
         it still opens, still pages, and stays an open unknown until the alert
         closes on its receipt. Exact reasons only; every other refusal and
         every other post-hand step keeps the branch below. */
      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND split_part(COALESCE(NEW.context->>'error', ''), ')', 1)
               IN ('atomic hand commit refused (lease_proof_expired',
                   'atomic hand commit refused (hand_lease_stale')
        THEN 'warning'
      /* A CASH HAND REFUSED WHOLE FOR A CASHOUT-BEFORE-DEAL SEAT GENERATION RACE
         IS A WARNING (2026-12-16). fn_ca_commit_hand_settlement rolled back
         before writing a single chip, and Wave 12 disposes the dead submission
         after 2 minutes (which Class 4B of fn_resolve_settled_financial_alerts
         closes on the durable disposal receipt). Warning, not critical and
         never info: it still opens, pages, and stays tracked until closed on
         its receipt. Every other refusal keeps the branch below. */
      WHEN NEW.source = 'postHandTasks.hand_history_failed'
           AND COALESCE(NEW.context->>'error', '')
               LIKE 'atomic hand commit refused (rolled_back): exact seat generation missing or replaced%'
        THEN 'warning'
      /* A BUSY FINISH LANE IS A WARNING UNTIL IT STRANDS A WINNER (2026-10-03).
         A finish the database refused BEFORE commit for a timeout or a
         deadlock moved nothing, and the next pass pays it (03f5b137: refused
         three times 15:33-15:36, paid exactly once at 15:37:02). The unpaid
         winner it could become is paged by
         fn_ca_tournament_finished_but_not_completed. Warning, not critical:
         it still opens, pages, and stays an open unknown until that detector
         closes it on the terminal receipt. Rule refusals and unknown
         outcomes keep the branch below. */
      WHEN NEW.source = 'Tournament.atomic_finish_refused'
           AND lower(COALESCE(NEW.context->>'proven_refusal', '')) IN ('true', 't', '1')
           AND lower(COALESCE(NEW.context->>'outcome_unknown', 'false')) IN ('false', 'f', '0')
           AND COALESCE(NEW.context->>'refusal_reason', '') IN ('timeout', 'deadlock')
        THEN 'warning'
      WHEN NEW.source LIKE 'postHandTasks.%'
        THEN CASE WHEN lower(COALESCE(NEW.context->>'moves_chips','true')) IN ('false','f','0')
                  THEN 'info' ELSE 'critical' END
      WHEN NEW.source LIKE 'ServerTableEngine.%'
           AND NOT (NEW.source ~* 'prize|payout|bounty|rake|treasury|guarantee|insurance|bbj|rakeback')
           AND COALESCE(NULLIF(NEW.context->>'discrepancy','')::numeric,
                        NULLIF(NEW.context->>'amount','')::numeric, 0) = 0
        THEN 'info'
      WHEN NEW.source ~* 'prize_credit_failed'
           AND NULLIF(NEW.context->>'user_id','') IS NOT NULL
           AND public.fn_ca_is_cert_account((NEW.context->>'user_id')::uuid) THEN 'info'
      ELSE 'critical' END;

  PERFORM public.fn_ca_raise_drift_incident(
    p_source         => 'financial_alerts:' || NEW.source,
    p_classification => CASE
        WHEN NEW.source ~* 'rake'                   THEN 'incorrect_rake'
        WHEN NEW.source ~* 'bbj'                    THEN 'bbj_error'
        WHEN NEW.source ~* 'rakeback'               THEN 'incorrect_rakeback'
        WHEN NEW.source ~* 'treasury|guarantee'     THEN 'treasury_error'
        WHEN NEW.source ~* 'payout|prize|bounty'    THEN 'settlement_error'
        WHEN NEW.source ~* 'insurance'              THEN 'settlement_error'
        WHEN NEW.source ~* 'conservation'           THEN 'ledger_imbalance'
        ELSE 'unknown' END,
    p_severity       => v_severity,
    p_dedupe_key     => v_dedupe,
    p_discrepancy    => COALESCE(NULLIF(NEW.context->>'discrepancy','')::numeric,
                                 NULLIF(NEW.context->>'amount','')::numeric, 0),
    p_layer          => 'ledger',
    p_club_id        => NULLIF(NEW.context->>'club_id','')::uuid,
    p_tournament_id  => NULLIF(NEW.context->>'tournament_id','')::uuid,
    p_table_id       => CASE WHEN NEW.source IN ('postHandTasks.leave_pending_failed', 'postHandTasks.hand_history_failed')
                            THEN CASE WHEN jsonb_typeof(NEW.context->'table_id') = 'string'
                                       AND (NEW.context->>'table_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                                      THEN (NEW.context->>'table_id')::uuid
                                      ELSE NULL::uuid END
                            ELSE NULLIF(NEW.context->>'table_id','')::uuid END,
    p_suspected_cause => left(NEW.message, 300),
    p_metadata       => COALESCE(NEW.context,'{}'::jsonb) ||
                        jsonb_build_object('alert_id', NEW.id));
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  /* AN ALERT NEVER HOLDS UP THE WRITE THAT RAISED IT (2027-01-01). */
  IF SQLSTATE IN ('55P03', '40P01') THEN
    BEGIN
      INSERT INTO smarter_private.ca_incident_raise_queue (args) VALUES (jsonb_build_object('alert_raised', NEW.id));
      RETURN NEW;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'financial alert % was not queued for its incident: %', NEW.id, SQLERRM;
      RETURN NEW;
    END;
  END IF;
  RAISE WARNING 'fn_ca_financial_alert_to_incident failed: %', SQLERRM;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_results jsonb := '[]'::jsonb;
  v_failing text[] := '{}';
  v_ok boolean; v_note text; v_sqlstate text; v_n int; v_sev text;
  v_unarmed text[] := '{}'; v_silent text[] := '{}';
  c_midway_club uuid;  -- chosen with the subject (20261119171234)
  c_cert_user  uuid;
  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
  v_res jsonb; v_detail text; v_drill_hand uuid;
  v_lease_table uuid; v_lease_instance text; v_lease_gen uuid;
  v_drill_id bigint;
BEGIN
  SET LOCAL statement_timeout = '110s';
  -- THE SUBJECT IS CHOSEN, NOT PINNED (2026-10-06): a balance-holding
  -- member of the drill club that is an available random-id house horse,
  -- not closed and not seated. Every arm below still unwinds.
  -- THE CLUB IS CHOSEN TOO (20261119171234): pinned to KINGS CLUB, the drill
  -- aborted every week from 2026-11-09 once the horse fleet stopped holding
  -- balances there. Any Midway union club in incident scope qualifies; KINGS
  -- CLUB first while it still has a subject, then by id, so a run is repeatable.
  SELECT cm.club_id, cm.user_id INTO c_midway_club, c_cert_user
    FROM public.club_members cm
    JOIN public.profiles p ON p.id = cm.user_id
    JOIN public.clubs c ON c.id = cm.club_id
   WHERE (c.union_id = 'fade0000-0000-0000-0000-000000000001'
          OR EXISTS (SELECT 1 FROM public.union_clubs u
                      WHERE u.club_id = c.id AND u.union_id = 'fade0000-0000-0000-0000-000000000001'))
     AND cm.club_id <> c_other_club
     AND public.fn_ca_is_midway_scope(NULL, cm.club_id, NULL, NULL, NULL)
     AND cm.chip_balance > 3
     AND p.is_horse IS TRUE
     AND p.horse_status = 'available'
     AND p.status IS DISTINCT FROM 'deleted'
     AND p.id::text !~ '^(00000000|face0000)-'
     -- A CLUB WHOSE MEMBER ROWS ARE DELETE-PROTECTED CANNOT BE DRILLED (20261119183127,
     -- restored by 20261120001649 after 20261119180800 overwrote it with a hardcoded UUID):
     -- arm 7 deletes the subject's row to prove the burn is journaled, and a
     -- BEFORE DELETE trigger on club_members that names the club (Deep Stack
     -- Society's guard or any future club guard) refuses it first, so the arm
     -- could never arm there.
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                      WHERE t.tgrelid = 'public.club_members'::regclass
                        AND NOT t.tgisinternal
                        AND t.tgenabled <> 'D'
                        AND (t.tgtype & 8) <> 0
                        AND (pg_catalog.pg_get_triggerdef(t.oid) LIKE '%' || cm.club_id::text || '%'
                             OR pg_catalog.pg_get_functiondef(t.tgfoid) LIKE '%' || cm.club_id::text || '%'))
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts
                      WHERE ts.user_id = cm.user_id AND ts.left_at IS NULL)
     -- A MEMBER WHOSE ROW IS DELETE-PROTECTED BY A ROW-LEVEL GUARD CANNOT BE
     -- DRILLED (2026-12-02, drift incident 9addcac6): arm 7 deletes the subject's
     -- club_members row to prove the burn is journaled, so an active unresolved
     -- promo profit custody grant (ca_promo_profit_source_membership) or a union
     -- owner membership (trg_union_owner_membership_is_kept) refuses the delete
     -- before the burn trigger runs.
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                       JOIN public.ca_promo_profit_gates gate ON gate.grant_id = g.id AND gate.unlocked_at IS NULL
                       JOIN public.ca_promo_profit_custody w ON w.grant_id = g.id AND w.amount > 0
                      WHERE g.club_id = cm.club_id AND g.user_id = cm.user_id
                        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id))
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc
                       JOIN public.unions u ON u.id = uc.union_id
                      WHERE uc.club_id = cm.club_id AND u.owner_id = cm.user_id)
   ORDER BY (cm.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4') DESC, cm.club_id, cm.user_id
   LIMIT 1;
  IF c_cert_user IS NULL THEN
    -- A DRILL THAT CANNOT RUN SAYS SO WHERE THE BOARD READS IT. An exception
    -- here reached only cron.job_run_details, and nobody read that for weeks.
    v_results := jsonb_build_array(jsonb_build_object('check', 'no_subject', 'pass', false, 'note', '',
      'detail', 'no available, unseated, balance-holding house horse in any Midway union club; no arm could run'));
    INSERT INTO public.ca_alarm_drills (pass, failing, results)
    VALUES (false, ARRAY['no_subject'], v_results);
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      1, NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT RUN: no Midway union club holds an available, unseated, balance-holding house horse to drill with, so no detector was proven this run.',
      true, jsonb_build_object('failing', ARRAY['no_subject']));
    RETURN jsonb_build_object('pass', false, 'failing', ARRAY['no_subject'], 'results', v_results);
  END IF;
  SET LOCAL lock_timeout = '4s';
  -- THE DRILL ARMS ITSELF EVEN DURING THE MAINTENANCE BREAK. Transaction
  -- local, and every arm below unwinds; nothing outside this transaction
  -- can see it.
  PERFORM set_config('app.freeze_bypass', 'on', true);

  -- 1. negative balance fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_autoskip_club_members','1',true);
    BEGIN
      UPDATE club_members SET chip_balance = -3
       WHERE club_id = c_midway_club AND user_id = c_cert_user;
      -- the write stood, so the watcher is the only guard there is
      v_ok := public.fn_ca_negative_balance_watch() > 0;
    EXCEPTION WHEN check_violation THEN
      -- the store cannot go below zero at all, which is more than a
      -- detector could ever promise
      v_ok := true;
      v_note := 'refused by a check constraint before any detector was asked';
    END;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','negative_balance','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'negative_balance'); END IF;

  -- 2. suspense regression fires
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO chip_ledger (performed_by, from_type, to_type, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','settlement_suspense','club_treasury',
            60.00,'adjustment','alarm drill synthetic suspense');
    -- the check returns what it filed; an incident that was already open
    -- must not be able to make this arm pass
    v_ok := public.fn_ca_suspense_regression_check() > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','suspense_regression','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'suspense_regression'); END IF;

  -- 3. mint velocity fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_category','mint',true);
    INSERT INTO chip_ledger (performed_by, from_type, to_type, to_entity_id, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','issuance_reserve','club_treasury',
            c_other_club, 300000.00, 'mint', 'alarm drill synthetic mint');
    PERFORM public.fn_ca_mint_velocity_watch();
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key LIKE 'mint-velocity:%' AND status <> 'resolved';
    v_ok := v_n > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','mint_velocity','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'mint_velocity'); END IF;

  -- 4. a raise in Midway scope files critical AND notifies; out of scope stays out
  v_ok := false; v_note := '';
  BEGIN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill','unknown','critical','alarm-drill-raise-probe', 1.00,
      NULL, NULL, 'ledger', 'drill', NULL, c_midway_club);
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key = 'alarm-drill-raise-probe' AND severity = 'critical' AND status <> 'resolved';
    IF v_n = 1 THEN
      SELECT count(*) INTO v_n FROM notifications
       WHERE type='financial_incident' AND created_at > now() - interval '5 seconds';
      IF v_n > 0 THEN
        PERFORM public.fn_ca_raise_drift_incident(
          'fn_ca_alarm_drill','unknown','critical','alarm-drill-scope-probe', 1.00,
          NULL, NULL, 'ledger', 'drill', NULL, c_other_club);
        SELECT count(*) INTO v_n FROM ca_drift_incidents
         WHERE dedupe_key = 'alarm-drill-scope-probe';
        v_ok := v_n = 0;  -- the other-club raise must be filtered
        IF NOT v_ok THEN v_note := 'scope filter did not filter'; END IF;
      ELSE v_note := 'raise did not notify'; END IF;
    ELSE v_note := 'raise did not file critical'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','raise_scope_and_notify','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'raise_scope_and_notify'); END IF;

  -- 5. conservation alerts map to info (quarantine intact)
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO financial_alerts (source, severity, message, context)
    VALUES ('fn_spin_chip_conservation_check','critical',
            'alarm drill conservation probe ' || clock_timestamp()::text, '{"minted_games":1}'::jsonb);
    SELECT severity INTO v_sev FROM ca_drift_incidents
     WHERE source = 'financial_alerts:fn_spin_chip_conservation_check'
     ORDER BY detected_at DESC LIMIT 1;
    v_ok := v_sev = 'info';
    IF NOT v_ok THEN v_note := 'mapped severity=' || COALESCE(v_sev,'NONE'); END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','conservation_quarantine','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'conservation_quarantine'); END IF;

  -- 6. journals are append-only (chip + diamond)
  v_ok := false; v_note := '';
  BEGIN
    UPDATE chip_ledger SET amount = amount + 1
     WHERE id = (SELECT id FROM chip_ledger ORDER BY created_at DESC LIMIT 1);
    v_note := 'chip_ledger accepted a rewrite';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%append-only%' THEN
      BEGIN
        DELETE FROM diamond_transactions
         WHERE id = (SELECT id FROM diamond_transactions LIMIT 1);
        v_note := 'diamond_transactions accepted a delete';
        RAISE EXCEPTION 'CA_DRILL_UNWIND';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM ILIKE '%append-only%' THEN v_ok := true;
        ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
      END;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','journals_append_only','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'journals_append_only'); END IF;

  -- 7. deleting a balance-holding row journals its burn
  v_ok := false; v_note := ''; v_sqlstate := '';
  BEGIN
    DELETE FROM club_members WHERE club_id = c_midway_club AND user_id = c_cert_user;
    SELECT count(*) INTO v_n FROM chip_ledger
     WHERE created_at > now() - interval '5 seconds'
       AND to_type = 'chip_retirement' AND category = 'burn' AND from_type = 'player_wallet';
    v_ok := v_n > 0;
    IF NOT v_ok THEN v_note := 'delete journaled no burn'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      v_ok := false;
      v_note := left(SQLERRM, 120);
    END IF;
  END;
  v_results := v_results || jsonb_build_object(
    'check','delete_journals_burn','pass',v_ok,'note',v_note,
    'selected_user_id', c_cert_user, 'selected_club_id', c_midway_club,
    'sqlstate', NULLIF(v_sqlstate, ''));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'delete_journals_burn'); END IF;

  -- 8. settlement state machine refuses an illegal jump
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO ca_settlements (id, settlement_type, external_ref, state, totals)
    VALUES (gen_random_uuid(), 'union_rakeback_close',
            'alarm-drill:' || clock_timestamp()::text, 'open', '{}'::jsonb);
    UPDATE ca_settlements SET state = 'final'
     WHERE external_ref LIKE 'alarm-drill:%' AND state = 'open';
    v_note := 'an illegal open to final jump was accepted';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%invalid settlement transition%' THEN v_ok := true;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','settlement_guard','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'settlement_guard'); END IF;

  -- 9. corrections refuse to post without linkage
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_ok := (public.fn_ca_post_correction('club_treasury', NULL, 'player_wallet', NULL,
             1.00, 'alarm drill probing the linkage requirement') ->> 'reason')
            = 'linkage_required_incident_or_write_failure';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','correction_linkage','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'correction_linkage'); END IF;

  -- 10. a stored rake refused by a rule no retry can change is held terminal,
  --     named once, not asked again under the same law, and so no longer holds
  --     its hand or table (20261118192000, incident d2d79c4f). The refusal is a
  --     hand number past the integer the banker passes on: deterministic 22003,
  --     raised before atomic_distribute_rake moves anything. A detector that
  --     stays quiet leaves the note empty (silent, critical); why it failed is
  --     in detail.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    v_drill_hand := gen_random_uuid();
    INSERT INTO public.cash_rake_pending (hand_id, table_id, hand_number, amount, rake)
    VALUES (v_drill_hand, gen_random_uuid(), 9999999999999, 0.01,
            jsonb_build_object('amount', 0.01, 'club_id', c_midway_club::text,
                               'num_players', 2, 'contributions', '{}'::jsonb));
    v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
    IF v_res->>'status' IS DISTINCT FROM 'terminal' THEN
      v_detail := 'a deterministic refusal was answered ' || COALESCE(v_res->>'status', 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'bank_obligation_terminal_refusal'
         AND context->>'hand_id' = v_drill_hand::text;
      IF v_n <> 1 THEN
        v_detail := 'the terminal refusal raised ' || v_n || ' alerts, not one';
      ELSE
        SELECT attempts INTO v_n FROM public.cash_rake_pending WHERE hand_id = v_drill_hand;
        v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
        IF v_res->>'status' IS DISTINCT FROM 'terminal'
           OR (SELECT attempts FROM public.cash_rake_pending WHERE hand_id = v_drill_hand) <> v_n THEN
          v_detail := 'a terminal refusal was asked again under the same law';
        ELSE
          v_ok := true;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','rake_terminal_refusal_releases_its_table',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'rake_terminal_refusal_releases_its_table'); END IF;

  -- 11. a dealt manifest capture that fails on a defect returns refused and
  --     names it once, critical, at its source (20261119005831). The defect
  --     is a participant id that is not a uuid: 22P02, which is neither one
  --     of the function's own refusals nor a transient state. It needs a live
  --     cash table lease to get that far; with none, the arm cannot arm.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    SELECT l.table_id, l.instance_id, l.lease_generation
      INTO v_lease_table, v_lease_instance, v_lease_gen
      FROM public.engine_table_leases l JOIN public.tables t ON t.id = l.table_id
     WHERE l.protocol_version = 2 AND t.tournament_id IS NULL
       AND l.heartbeat_at >= clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds())
     ORDER BY l.heartbeat_at DESC LIMIT 1;
    IF v_lease_table IS NULL THEN
      RAISE EXCEPTION 'no live cash table lease to arm the manifest refusal';
    END IF;
    v_res := public.fn_cash_capture_hand_manifest(v_lease_table, 9000000000000000000,
      '[{"user_id":"alarm-drill-not-a-uuid"},{"user_id":"alarm-drill-not-a-uuid-2"}]'::jsonb,
      v_lease_instance, v_lease_gen);
    IF v_res->>'refused' IS DISTINCT FROM 'true' OR v_res->>'sqlstate' IS DISTINCT FROM '22P02' THEN
      v_detail := 'the defect was answered ' || COALESCE(v_res::text, 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'fn_cash_capture_hand_manifest' AND NOT resolved AND severity = 'critical'
         AND context->>'sqlstate' = '22P02' AND context->>'error' = v_res->>'error';
      IF v_n <> 1 THEN
        v_detail := 'the refusal is named by ' || v_n || ' open critical alerts, not one';
      ELSE
        v_ok := true;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','manifest_refusal_is_named',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'manifest_refusal_is_named'); END IF;

  -- record; page ONLY if an alarm stayed silent
  INSERT INTO public.ca_alarm_drills (pass, failing, results)
  VALUES (cardinality(v_failing) = 0, NULLIF(v_failing, '{}'), v_results)
  RETURNING id INTO v_drill_id;

  /* A DRILL THAT COULD NOT ARM IS NOT A SILENT DETECTOR. An arm that
     threw carries the error in its note and never reached its assertion;
     an arm that ran and found nothing has an empty note. Those are two
     different findings and only the second one is about a detector. */
  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_unarmed
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') <> '';

  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_silent
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') = '';

  IF cardinality(v_silent) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_silent), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL FAILED: ' || array_to_string(v_silent, ', ')
        || ' stayed silent when their drift condition was created. The detectors need repair before anything else.',
      true, jsonb_build_object('failing', v_silent, 'results', v_results));
  END IF;

  IF cardinality(v_unarmed) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'warning',
      'alarm-drill-unarmed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_unarmed), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT ARM: ' || array_to_string(v_unarmed, ', ')
        || ' threw before their drift condition existed, so their detectors were never called and nothing was proven either way. Read the note on each arm in ca_alarm_drills. This is a defect in the drill, not evidence about the detectors.',
      true, jsonb_build_object('unarmed', v_unarmed, 'results', v_results));
  END IF;

  -- A PASSING DRILL CLOSES PRIOR UNARMED DRILL INCIDENTS (2026-12-02, drift
  -- incident 9addcac6): an unarmed drill was a defect in arming the drill, not
  -- a silent detector, so a subsequent run where every arm arms and passes
  -- proves the drill is healthy again. Critical alarm-drill-failed incidents
  -- (silent detectors) are never auto-closed here.
  IF cardinality(v_failing) = 0 THEN
    UPDATE public.ca_drift_incidents
       SET status = 'resolved',
           resolved_at = now(),
           closure_basis = COALESCE(closure_basis, 'verified_remeasured'),
           root_cause = COALESCE(NULLIF(btrim(root_cause), ''),
             'An earlier weekly alarm drill could not arm one or more arms because its selected subject or precondition was blocked; a subsequent complete run of fn_ca_alarm_drill armed and passed every arm.'),
           correction_ref = COALESCE(NULLIF(btrim(correction_ref), ''),
             'verified: fn_ca_alarm_drill run #' || v_drill_id::text || ' passed all arms'),
           resolution = COALESCE(NULLIF(btrim(resolution), ''),
             format('Verified by fn_ca_alarm_drill run #%s at %s: all %s arms armed and passed.',
                    v_drill_id, now(), jsonb_array_length(v_results)))
     WHERE source = 'fn_ca_alarm_drill'
       AND status <> 'resolved'
       AND dedupe_key LIKE 'alarm-drill-unarmed:%';
  END IF;

  -- A COMPLETED DRILL IS A RUN OF ITS JOB (20261119183127): fn_ca_cron_failure_watch
  -- reads this row as proof that a failed ca-alarm-drill-weekly run's cause no
  -- longer holds, so a fixed drill clears without waiting a week for its cron.
  -- Only a drill that had a subject and ran every arm records it.
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_alarm_drill', jsonb_build_object('pass', cardinality(v_failing) = 0,
                                                  'failing', v_failing,
                                                  'club_id', c_midway_club));

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0,
                            'failing', v_failing, 'results', v_results);
END $function$;

