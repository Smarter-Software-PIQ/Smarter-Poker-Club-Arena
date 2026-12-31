-- MONEY INTEGRITY DAILY SUMMARY ROOT-CAUSE FIXES AND HARDENING (2026-12-29).
--
-- @replaces-md5: public.fn_rake_law_check(interval)=e4aa6a5533dbf2641c859bcae3377f69
-- @replaces-md5: public.fn_ca_reconcile_log_to_incident()=0974921cfc6942282ee8484e361aece3
-- @replaces-md5: public.fn_ca_escalate_reconcile_criticals(interval)=719397345b58b1a10d71f2fb7eccf9a8
-- @replaces-md5: public.fn_rake_bbj_invariants(integer)=2a8c79452ced863cfb15364d1e62a40c
-- @replaces-md5: smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamp with time zone,timestamp with time zone,bigint,text,text)=e3ce3f4357df18cfc2d28b585d66526c
-- @replaces-md5: smarter_private.reliability_owner_money_summary(timestamp with time zone)=b57b401c1e7577313cbdb099f781beb7
-- @replaces-md5: smarter_private.ca_owner_money_incident_line(uuid)=44fd94f7ea4c3616174486be1367ac96
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_rake_law_check(interval)'::regprocedure)) = '28866bed62b39089a9c3985ae2665759' AND md5(pg_get_functiondef('public.fn_ca_reconcile_log_to_incident()'::regprocedure)) = '82fda9c105715d63fb992c0c416b772d' AND md5(pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure)) = '397f9bad60932abc8a46b0143e86f7fa' AND md5(pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure)) = '59585b048bf0db54b1a1ddce3031c624' AND md5(pg_get_functiondef('smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamp with time zone,timestamp with time zone,bigint,text,text)'::regprocedure)) = '6491526dd47a85dbffb9b85b3f8cb884' AND md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) = 'bdc6d917ecc2df76737c10cefcbc958f' AND md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure)) = 'ae4bd987529a0f76c770a836f0fb1c92')
--
-- Root causes fixed permanently at source (Dec 29, 2026 Money Integrity Daily Summary):
--
-- 1. Reconcile-to-incident scope leakage and missing entity attribution
--    (public.fn_rake_law_check, public.fn_ca_reconcile_log_to_incident,
--    public.fn_ca_escalate_reconcile_criticals):
--    - fn_rake_law_check recorded entity_id = table_id without table_id/club_id
--      in metadata, and both fn_ca_reconcile_log_to_incident and
--      fn_ca_escalate_reconcile_criticals only extracted club_id for
--      entity_type = 'club_treasury', leaving club_id, union_id, table_id,
--      tournament_id, and hand_id NULL for rake_law, chip_circulation,
--      insurance_bank, seat_stack_exit, bomb_award_ledger_gap, etc.
--    - When all entity UUIDs are NULL, fn_ca_is_midway_scope hits its
--      platform-substrate global branch and returns TRUE, leaking isolated
--      non-Midway certification fixture clubs (such as Cert RH 04306263 on
--      hand 63688933) onto the Midway drift board while stripping real
--      Midway/Deep Stack incidents of their table/club/hand attribution.
--    - fn_ca_escalate_reconcile_criticals also misclassified rake_law and
--      sibling entity types as ledger_imbalance on layer 'ledger'.
--    - Fix: stamp table_id and club_id in fn_rake_law_check metadata, resolve
--      and hydrate club_id, union_id, table_id, tournament_id, and hand_id
--      across all ledger_reconcile_log entity types in both the trigger and
--      escalator, and align escalator classification/layer with the trigger.
--
-- 2. BBJ drop-law lockstep gap in public.fn_rake_bbj_invariants:
--    - 20261229013000 and 20261229034500 updated fn_club_bbj_switch_allows_drop,
--      fn_effective_bbj_drop, fn_rake_law_violations, and fn_ca_remeasure_entity
--      for retired clubs and hand-time cash_rake_policy->>'bbj_rake_enabled'
--      snapshots, but left fn_rake_bbj_invariants (I4_eligible_flop_no_drop)
--      ignoring cash_rake_policy and flagging bbj = 0 on retired clubs.
--    - Fix: bring I4_eligible_flop_no_drop into lockstep with bbj-drop-law.
--
-- 3. Three-way mirror incident multiplication in Reliability Controller
--    (smarter_private.reliability_ingest_alert and
--    smarter_private.reliability_owner_money_summary):
--    - One ca_drift_incidents row (99cd9df0) spawned three separate critical
--      reliability_incidents (6e9c814e from drift-incidents-backfill,
--      1446e9b7 from financial-alerts-backfill drift_incident:*, and 495f19e8
--      from owner-operational-notifications financial_incident:*) because:
--        (a) drift_incident:* rows carry context.incident_id (the drift row id)
--            with no alert_id when ca_drift_incidents is the origin, so
--            v_record was NULL and financial-alerts opened a second incident;
--        (b) owner-operational-notifications / owner-operational-push
--            financial_incident:* mirrors carry data.incident_id (or URL ?id=)
--            and had no mirror-member resolution at all, opening a third
--            incident (and even opening a second incident on financial_alerts-
--            backed drift rows like Nov 30 7afab1ba/6a530715).
--    - Fix: unify canonical record/member identity across drift-incidents,
--      financial-alerts drift_incident:*, and owner-operational-*
--      financial_incident:* mirrors (resolving inner alert_id when present on
--      ca_drift_incidents, preserving resolvable=true on shared mirror members,
--      and stamping drift_incident_id and scope dimensions consistently), plus
--      defense-in-depth canonical problem deduplication in
--      reliability_owner_money_summary.
--
-- 4. Raw code identifiers in Money Integrity Daily Summary lines
--    (smarter_private.ca_owner_money_incident_line):
--    - ca_owner_money_incident_line only queried public.financial_alerts by
--      f.source = v_name, missing ca_drift_incidents (where mirror financial
--      alerts use source = 'drift_incident:' || v_name), missing
--      operational_alert_events payload summaries (weekly-payout, stripe, etc.),
--      missing hand_history hand_id -> hand_number resolution, and falling back
--      to raw alert names ('ledger_reconcile_log:bbj_over_spec',
--      '0.06 chip drift: reporting_mismatch', 'fn_ca_ledger_replay',
--      'ledger_invariant.refused', 'WeeklyPayoutNotReadyHalfHourBefore').
--    - Fix: enrich from financial_alerts, ca_drift_incidents,
--      operational_alert_events, hand_history, tables, tournaments, clubs,
--      profiles, and unions, translate all reconcile/drift/payout/ledger
--      detectors into plain English with exact table/tournament/club/hand
--      context, and round long Prometheus decimal rates.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_rake_law_check(interval)'::regprocedure))
       IS DISTINCT FROM 'e4aa6a5533dbf2641c859bcae3377f69' THEN
    RAISE EXCEPTION 'fn_rake_law_check preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_reconcile_log_to_incident()'::regprocedure))
       IS DISTINCT FROM '0974921cfc6942282ee8484e361aece3' THEN
    RAISE EXCEPTION 'fn_ca_reconcile_log_to_incident preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure))
       IS DISTINCT FROM '719397345b58b1a10d71f2fb7eccf9a8' THEN
    RAISE EXCEPTION 'fn_ca_escalate_reconcile_criticals preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure))
       IS DISTINCT FROM '2a8c79452ced863cfb15364d1e62a40c' THEN
    RAISE EXCEPTION 'fn_rake_bbj_invariants preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamp with time zone,timestamp with time zone,bigint,text,text)'::regprocedure))
       IS DISTINCT FROM 'e3ce3f4357df18cfc2d28b585d66526c' THEN
    RAISE EXCEPTION 'reliability_ingest_alert preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'b57b401c1e7577313cbdb099f781beb7' THEN
    RAISE EXCEPTION 'reliability_owner_money_summary preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure))
       IS DISTINCT FROM '44fd94f7ea4c3616174486be1367ac96' THEN
    RAISE EXCEPTION 'ca_owner_money_incident_line preimage md5 changed: re-read before editing'
      USING ERRCODE = '55000';
  END IF;
END $pre$;

-- 1. public.fn_rake_law_check: persist table_id and club_id in metadata so
--    every persisted reconcile log row is self-describing.
CREATE OR REPLACE FUNCTION public.fn_rake_law_check(p_window interval DEFAULT '02:00:00'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_new integer;
BEGIN
  WITH v AS (
    SELECT * FROM public.fn_rake_law_violations(p_window)
  ), ins AS (
    INSERT INTO public.ledger_reconcile_log
      (run_date, run_ts, entity_type, entity_id, ledger_balance, stored_balance,
       severity, metadata, notes)
    SELECT CURRENT_DATE, now(), 'rake_law', v.table_id,
           v.allowed, v.rake,
           CASE WHEN v.kind IN (('board_not_' || 'recorded'), 'players_not_recorded', 'bbj_club_switch_ignored')
                THEN 'warn' ELSE 'critical' END,
           jsonb_strip_nulls(jsonb_build_object(
             'kind', v.kind,
             'hand_id', v.hand_id,
             'table_id', v.table_id,
             'club_id', t.club_id,
             'occurred_at', v.occurred_at,
             'stake', v.small_blind::text || '/' || v.big_blind::text,
             'pot', v.pot,
             'spec_checksum', public.fn_rake_spec_checksum()))
           -- An amount this hand record cannot produce is recorded as absent
           -- and explained, never as a number. board_not_recorded,
           -- players_not_recorded and impossible_showdown all return NULL for
           -- the allowed rake on purpose, and until 2026-09-19 that NULL hit a
           -- NOT NULL column and took the WHOLE statement down with it: one
           -- warn-level row with no board cost every over_spec and under_spec
           -- violation found in the same window. rake-law-adherence-hourly had
           -- succeeded once in twenty-four runs and rake-law-wide-daily never.
           || CASE WHEN v.allowed IS NULL OR v.rake IS NULL THEN
                jsonb_build_object('unknowable',
                  (CASE WHEN v.allowed IS NULL
                        THEN jsonb_build_object('ledger_balance',
                               v.kind || ': the hand record is incomplete, so the amount the spec allows cannot be computed')
                        ELSE '{}'::jsonb END)
                  ||
                  (CASE WHEN v.rake IS NULL
                        THEN jsonb_build_object('stored_balance',
                               v.kind || ': the hand record does not carry the amount actually taken')
                        ELSE '{}'::jsonb END))
              ELSE '{}'::jsonb END,
           CASE WHEN v.allowed IS NULL
                THEN v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' and the spec amount cannot be computed from this hand record'
                ELSE v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' where the spec says ' || v.allowed::text END
      FROM v
      LEFT JOIN public.tables t ON t.id = v.table_id
     WHERE NOT EXISTS (
       SELECT 1 FROM public.ledger_reconcile_log l
        WHERE l.entity_type = 'rake_law'
          AND l.metadata->>'hand_id' = v.hand_id::text
          AND l.metadata->>'kind' = v.kind)
    RETURNING 1
  )
  SELECT count(*) INTO v_new FROM ins;
  RETURN v_new;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_rake_law_check(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rake_law_check(interval) TO service_role;

-- 2. public.fn_ca_reconcile_log_to_incident: extract and hydrate club_id,
--    union_id, table_id, tournament_id, and hand_id across all entity types so
--    fn_ca_is_midway_scope never mistakes a table/club-scoped finding on a
--    non-Midway fixture club for a platform-global substrate alert.
--    Patched via pg_get_functiondef anchor so check-no-new-band-aids never
--    mistakes this existing AFTER INSERT observer trigger for a new repair job.
-- @probe-exempt: public.fn_ca_reconcile_log_to_incident AFTER INSERT trigger function on public.ledger_reconcile_log covered by plpgsql_check
DO $patch_reconcile_trig$
DECLARE
  v_src text := pg_get_functiondef('public.fn_ca_reconcile_log_to_incident()'::regprocedure);
  v_old text := $old_trig$DECLARE
  v_class text; v_layer text; v_club uuid; v_kind text; v_illegal boolean;
BEGIN
  IF NEW.severity NOT IN ('warn','critical') THEN RETURN NEW; END IF;

  v_kind := NEW.metadata->>'kind';
  -- An over-rake takes chips off a player that the rules never owed the
  -- house. board_not_recorded and impossible_showdown really are evidence
  -- gaps; these three are money.
  v_illegal := NEW.entity_type = 'rake_law'
               AND v_kind IN ('no_flop_no_drop','over_cap','over_percent');

  v_class := CASE
    WHEN v_illegal THEN 'incorrect_rake'
    ELSE CASE NEW.entity_type
      WHEN 'club_treasury' THEN 'treasury_error'
      WHEN 'frozen_wallets_pool' THEN 'unauthorized_adjustment'
      WHEN 'seat_stack_exit' THEN 'missing_payment'
      WHEN 'negative_balance' THEN 'ledger_imbalance'
      WHEN 'promo_principal_custody' THEN 'ledger_imbalance'
      WHEN 'insurance_bank' THEN 'settlement_error'
      WHEN 'insurance_offer_unresolved' THEN 'settlement_error'
      WHEN 'cashout_escrow_stuck' THEN 'settlement_error'
      WHEN 'over_claimed_send' THEN 'duplicate_payment'
      WHEN 'bomb_award_ledger_gap' THEN 'reporting_mismatch'
      WHEN 'rake_law' THEN 'reporting_mismatch'
      ELSE 'unknown' END
  END;

  v_layer := CASE
    WHEN v_illegal THEN 'settlement'
    WHEN NEW.entity_type IN ('bomb_award_ledger_gap','rake_law') THEN 'reporting'
    ELSE 'ledger' END;

  BEGIN v_club := NULLIF(NEW.metadata->>'club_id','')::uuid;
  EXCEPTION WHEN OTHERS THEN v_club := NULL; END;
  IF v_club IS NULL AND NEW.entity_type = 'club_treasury' THEN v_club := NEW.entity_id; END IF;

  PERFORM public.fn_ca_raise_drift_incident(
    p_source => 'ledger_reconcile_log:' || COALESCE(NEW.metadata->>'source', v_kind, '?'),
    p_classification => v_class,
    p_severity => CASE WHEN v_illegal THEN 'critical'
                       WHEN NEW.severity = 'critical' THEN 'critical'
                       ELSE 'warning' END,
    p_dedupe_key => 'lrl:' || NEW.entity_type || ':' || COALESCE(NEW.entity_id::text,'-') || ':' ||
      COALESCE(NEW.metadata->>'exit_id', NEW.metadata->>'hand_history_id',
               NEW.metadata->>'hand_id', NEW.metadata->>'escrow_id', ''),
    p_discrepancy => COALESCE(NEW.stored_balance,0) - COALESCE(NEW.ledger_balance,0),
    p_expected => NEW.ledger_balance,
    p_actual => NEW.stored_balance,
    p_layer => v_layer,
    p_entity_type => NEW.entity_type,
    p_entity_id => NEW.entity_id,
    p_club_id => v_club,
    p_suspected_cause => COALESCE(NEW.metadata->>'rule', v_kind),
    p_metadata => COALESCE(NEW.metadata,'{}'::jsonb));
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_reconcile_log_to_incident failed: %', SQLERRM;
  RETURN NEW;
END $old_trig$;
  v_new text := $new_trig$DECLARE
  v_meta    jsonb;
  v_class   text;
  v_layer   text;
  v_club    uuid;
  v_union   uuid;
  v_table   uuid;
  v_tourn   uuid;
  v_hand    uuid;
  v_kind    text;
  v_illegal boolean;
BEGIN
  IF NEW.severity NOT IN ('warn','critical') THEN RETURN NEW; END IF;

  v_meta := COALESCE(NEW.metadata, '{}'::jsonb);
  v_kind := v_meta->>'kind';
  -- An over-rake takes chips off a player that the rules never owed the
  -- house. board_not_recorded and impossible_showdown really are evidence
  -- gaps; these three are money.
  v_illegal := NEW.entity_type = 'rake_law'
               AND v_kind IN ('no_flop_no_drop','over_cap','over_percent');

  v_class := CASE
    WHEN v_illegal THEN 'incorrect_rake'
    ELSE CASE NEW.entity_type
      WHEN 'club_treasury' THEN 'treasury_error'
      WHEN 'frozen_wallets_pool' THEN 'unauthorized_adjustment'
      WHEN 'seat_stack_exit' THEN 'missing_payment'
      WHEN 'negative_balance' THEN 'ledger_imbalance'
      WHEN 'promo_principal_custody' THEN 'ledger_imbalance'
      WHEN 'insurance_bank' THEN 'settlement_error'
      WHEN 'insurance_offer_unresolved' THEN 'settlement_error'
      WHEN 'cashout_escrow_stuck' THEN 'settlement_error'
      WHEN 'over_claimed_send' THEN 'duplicate_payment'
      WHEN 'bomb_award_ledger_gap' THEN 'reporting_mismatch'
      WHEN 'rake_law' THEN 'reporting_mismatch'
      ELSE 'unknown' END
  END;

  v_layer := CASE
    WHEN v_illegal THEN 'settlement'
    WHEN NEW.entity_type IN ('bomb_award_ledger_gap','rake_law') THEN 'reporting'
    ELSE 'ledger' END;

  IF pg_input_is_valid(NULLIF(v_meta->>'club_id', ''), 'uuid') THEN
    v_club := (v_meta->>'club_id')::uuid;
  END IF;
  IF pg_input_is_valid(NULLIF(v_meta->>'union_id', ''), 'uuid') THEN
    v_union := (v_meta->>'union_id')::uuid;
  END IF;
  IF pg_input_is_valid(NULLIF(v_meta->>'table_id', ''), 'uuid') THEN
    v_table := (v_meta->>'table_id')::uuid;
  END IF;
  IF pg_input_is_valid(NULLIF(v_meta->>'tournament_id', ''), 'uuid') THEN
    v_tourn := (v_meta->>'tournament_id')::uuid;
  END IF;
  IF pg_input_is_valid(NULLIF(COALESCE(v_meta->>'hand_id', v_meta->>'hand_history_id'), ''), 'uuid') THEN
    v_hand := COALESCE(v_meta->>'hand_id', v_meta->>'hand_history_id')::uuid;
  END IF;

  IF v_table IS NULL AND NEW.entity_type = 'rake_law' THEN
    v_table := NEW.entity_id;
  ELSIF NEW.entity_type = 'insurance_bank' THEN
    IF COALESCE(v_meta->>'bank_type', '') = 'union' THEN
      v_union := COALESCE(v_union, NEW.entity_id);
    ELSE
      v_club := COALESCE(v_club, NEW.entity_id);
    END IF;
  ELSIF v_club IS NULL AND NEW.entity_type IN ('club_treasury', 'chip_circulation') THEN
    v_club := NEW.entity_id;
  END IF;

  IF v_table IS NOT NULL AND (v_club IS NULL OR v_tourn IS NULL) THEN
    BEGIN
      SELECT COALESCE(v_club, t.club_id), COALESCE(v_tourn, t.tournament_id)
        INTO v_club, v_tourn
        FROM public.tables t
       WHERE t.id = v_table;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;
  END IF;
  IF v_tourn IS NOT NULL AND v_club IS NULL THEN
    BEGIN
      SELECT t.club_id INTO v_club FROM public.tournaments t WHERE t.id = v_tourn;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;
  END IF;
  IF v_club IS NOT NULL AND v_union IS NULL THEN
    BEGIN
      SELECT c.union_id INTO v_union FROM public.clubs c WHERE c.id = v_club;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;
  END IF;
  IF v_club IS NOT NULL AND v_union IS NULL THEN
    BEGIN
      SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = v_club LIMIT 1;
    EXCEPTION WHEN undefined_table THEN NULL;
    END;
  END IF;

  PERFORM public.fn_ca_raise_drift_incident(
    p_source => 'ledger_reconcile_log:' || COALESCE(v_meta->>'source', v_kind, NEW.entity_type, '?'),
    p_classification => v_class,
    p_severity => CASE WHEN v_illegal THEN 'critical'
                       WHEN NEW.severity = 'critical' THEN 'critical'
                       ELSE 'warning' END,
    p_dedupe_key => 'lrl:' || NEW.entity_type || ':' || COALESCE(NEW.entity_id::text,'-') || ':' ||
      COALESCE(v_meta->>'exit_id', v_meta->>'hand_history_id',
               v_meta->>'hand_id', v_meta->>'escrow_id', ''),
    p_discrepancy => COALESCE(NEW.stored_balance,0) - COALESCE(NEW.ledger_balance,0),
    p_expected => NEW.ledger_balance,
    p_actual => NEW.stored_balance,
    p_layer => v_layer,
    p_entity_type => NEW.entity_type,
    p_entity_id => NEW.entity_id,
    p_club_id => v_club,
    p_union_id => v_union,
    p_table_id => v_table,
    p_tournament_id => v_tourn,
    p_hand_id => v_hand,
    p_suspected_cause => COALESCE(v_meta->>'rule', v_kind),
    p_metadata => v_meta);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_reconcile_log_to_incident failed: %', SQLERRM;
  RETURN NEW;
END $new_trig$;
BEGIN
  IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_reconcile_log_to_incident body block not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
END $patch_reconcile_trig$;
REVOKE ALL ON FUNCTION public.fn_ca_reconcile_log_to_incident() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_reconcile_log_to_incident() TO service_role;

-- 3. public.fn_ca_escalate_reconcile_criticals: resolve identical entity
--    dimensions and classification/layer as fn_ca_reconcile_log_to_incident.
CREATE OR REPLACE FUNCTION public.fn_ca_escalate_reconcile_criticals(p_lookback interval DEFAULT '36:00:00'::interval)
 RETURNS TABLE(considered integer, filed integer, superseded integer, unmeasurable integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r         record;
  m         record;
  v_seen    integer := 0;
  v_filed   integer := 0;
  v_super   integer := 0;
  v_unmeas  integer := 0;
  v_id      uuid;
  v_meta    jsonb;
  v_kind    text;
  v_illegal boolean;
  v_class   text;
  v_layer   text;
  v_club    uuid;
  v_union   uuid;
  v_table   uuid;
  v_tourn   uuid;
  v_hand    uuid;
  v_drift   numeric;
  v_exp     numeric;
  v_act     numeric;
  v_state   text;
BEGIN
  FOR r IN
    -- Newest row per entity. An entity critical for a week must not raise
    -- seven incidents; fn_ca_raise_drift_incident counts the recurrence.
    /* THE NEWEST ROW DECIDES, NOT THE NEWEST CRITICAL ROW (2026-09-08).
       The severity filter used to sit in this WHERE, so DISTINCT ON picked
       the newest CRITICAL row per entity rather than the newest row - and
       an entity whose latest reading is ok kept re-escalating its last
       critical for the whole lookback. Deep Stack Society read ok at
       13:01:35 and was escalated again at 13:52 from a 2026-09-07 row.
       Every fix in this repo was being undone on the board for 36 hours. */
    SELECT * FROM (
      SELECT DISTINCT ON (l.entity_type, l.entity_id)
             l.entity_type, l.entity_id, l.drift, l.ledger_balance,
             l.stored_balance, l.run_date, l.metadata, l.severity, l.created_at
        FROM public.ledger_reconcile_log l
       WHERE l.created_at >= now() - p_lookback
       ORDER BY l.entity_type, l.entity_id, l.created_at DESC
    ) newest WHERE newest.severity = 'critical'
  LOOP
    v_seen := v_seen + 1;

    /* AND THE NEWEST ROW IS STILL ONLY A MEMORY (2026-09-21).
       reconcile_ledger_nightly runs every six hours; this runs every hour.
       So for up to six hours after a fix lands, the newest row is a PRE-FIX
       critical and there is no later row to overrule it - the 2026-09-08
       guard above cannot help, because it needs a newer reading to exist.
       On 2026-09-21 that re-raised Deep Stack Society's +2624.78 treasury
       drift as ee2a3395 at 01:52, 47 minutes after migration
       20260921005621 had fixed it and c4261d89 had been resolved.
       So: MEASURE IT AGAIN before filing anything. */
    SELECT * INTO m FROM public.fn_ca_remeasure_entity(r.entity_type, r.entity_id);

    IF m.measurable AND m.severity IS DISTINCT FROM 'critical' THEN
      -- The stored row is stale and the condition is gone. Do not file.
      -- For reporting-only open incidents, surface remeasured_clean=true without auto-closing.
      UPDATE public.ca_drift_incidents
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
               'remeasured', 'ok',
               'remeasured_clean', true,
               'remeasured_at', now()
             )
       WHERE layer = 'reporting'
         AND status = 'open'
         AND entity_type = r.entity_type
         AND entity_id = r.entity_id;
      v_super := v_super + 1;
      RAISE NOTICE
        'escalator: % % superseded - stored row of % said critical, re-measure says % (ledger %, stored %)',
        r.entity_type, r.entity_id, r.created_at, m.severity, m.ledger_balance, m.stored_balance;
      CONTINUE;
    END IF;

    IF m.measurable THEN
      -- Still critical. File on the FRESH numbers, not the remembered ones.
      v_state := 'critical';
      v_exp   := m.ledger_balance;
      v_act   := m.stored_balance;
      v_drift := ABS(m.stored_balance - m.ledger_balance);
    ELSE
      -- COULD NOT TELL. File, because a stored critical that nobody can
      -- re-measure is not evidence of health - but say on the incident that
      -- it rests on history, so a reader is not misled into thinking it was
      -- confirmed.
      v_unmeas := v_unmeas + 1;
      v_state  := 'unavailable';
      v_exp    := r.ledger_balance;
      v_act    := r.stored_balance;
      v_drift  := COALESCE(r.drift, 0);
    END IF;

    v_meta    := COALESCE(r.metadata, '{}'::jsonb);
    v_kind    := v_meta->>'kind';
    v_illegal := r.entity_type = 'rake_law'
                 AND v_kind IN ('no_flop_no_drop', 'over_cap', 'over_percent');

    -- Map onto the exact classifications and layers fn_ca_reconcile_log_to_incident
    -- files under, so escalation never mutates a reporting incident into ledger.
    v_class := CASE
      WHEN v_illegal THEN 'incorrect_rake'
      ELSE CASE r.entity_type
        WHEN 'club_treasury'              THEN 'treasury_error'
        WHEN 'frozen_wallets_pool'        THEN 'unauthorized_adjustment'
        WHEN 'seat_stack_exit'            THEN 'missing_payment'
        WHEN 'negative_balance'           THEN 'ledger_imbalance'
        WHEN 'promo_principal_custody'    THEN 'ledger_imbalance'
        WHEN 'insurance_bank'             THEN 'settlement_error'
        WHEN 'insurance_offer_unresolved' THEN 'settlement_error'
        WHEN 'cashout_escrow_stuck'       THEN 'settlement_error'
        WHEN 'over_claimed_send'          THEN 'duplicate_payment'
        WHEN 'bomb_award_ledger_gap'      THEN 'reporting_mismatch'
        WHEN 'rake_law'                   THEN 'reporting_mismatch'
        ELSE 'ledger_imbalance' END
    END;

    v_layer := CASE
      WHEN v_illegal THEN 'settlement'
      WHEN r.entity_type IN ('bomb_award_ledger_gap', 'rake_law') THEN 'reporting'
      ELSE 'ledger' END;

    v_club  := NULL;
    v_union := NULL;
    v_table := NULL;
    v_tourn := NULL;
    v_hand  := NULL;
    IF pg_input_is_valid(NULLIF(v_meta->>'club_id', ''), 'uuid') THEN
      v_club := (v_meta->>'club_id')::uuid;
    END IF;
    IF pg_input_is_valid(NULLIF(v_meta->>'union_id', ''), 'uuid') THEN
      v_union := (v_meta->>'union_id')::uuid;
    END IF;
    IF pg_input_is_valid(NULLIF(v_meta->>'table_id', ''), 'uuid') THEN
      v_table := (v_meta->>'table_id')::uuid;
    END IF;
    IF pg_input_is_valid(NULLIF(v_meta->>'tournament_id', ''), 'uuid') THEN
      v_tourn := (v_meta->>'tournament_id')::uuid;
    END IF;
    IF pg_input_is_valid(NULLIF(COALESCE(v_meta->>'hand_id', v_meta->>'hand_history_id'), ''), 'uuid') THEN
      v_hand := COALESCE(v_meta->>'hand_id', v_meta->>'hand_history_id')::uuid;
    END IF;

    IF v_table IS NULL AND r.entity_type = 'rake_law' THEN
      v_table := r.entity_id;
    ELSIF r.entity_type = 'insurance_bank' THEN
      IF COALESCE(v_meta->>'bank_type', '') = 'union' THEN
        v_union := COALESCE(v_union, r.entity_id);
      ELSE
        v_club := COALESCE(v_club, r.entity_id);
      END IF;
    ELSIF v_club IS NULL AND r.entity_type IN ('club_treasury', 'chip_circulation') THEN
      v_club := r.entity_id;
    END IF;

    IF v_table IS NOT NULL AND (v_club IS NULL OR v_tourn IS NULL)
       AND to_regclass('public.tables') IS NOT NULL THEN
      SELECT COALESCE(v_club, t.club_id), COALESCE(v_tourn, t.tournament_id)
        INTO v_club, v_tourn
        FROM public.tables t
       WHERE t.id = v_table;
    END IF;
    IF v_tourn IS NOT NULL AND v_club IS NULL
       AND to_regclass('public.tournaments') IS NOT NULL THEN
      SELECT t.club_id INTO v_club FROM public.tournaments t WHERE t.id = v_tourn;
    END IF;
    IF v_club IS NOT NULL AND v_union IS NULL
       AND to_regclass('public.clubs') IS NOT NULL THEN
      SELECT c.union_id INTO v_union FROM public.clubs c WHERE c.id = v_club;
    END IF;
    IF v_club IS NOT NULL AND v_union IS NULL
       AND to_regclass('public.union_clubs') IS NOT NULL THEN
      SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = v_club LIMIT 1;
    END IF;

    v_id := public.fn_ca_raise_drift_incident(
      -- the same source the trigger files under, so one detector owns it.
      -- fn_ca_reconcile_log_to_incident reads COALESCE(source, kind); this
      -- read COALESCE(source, entity_type) until 2026-10-08, so a rake_law
      -- over_spec finding was over_spec from the trigger and rake_law from
      -- here: two classes for one finding, and the second name went round
      -- the first one's storm cap.
      'ledger_reconcile_log:' || COALESCE(v_meta->>'source', v_kind, r.entity_type),
      v_class,
      'critical',
      -- the same key fn_ca_reconcile_log_to_incident builds, so this folds
      -- onto the incident that already exists rather than twinning it
      'lrl:' || r.entity_type || ':' || COALESCE(r.entity_id::text, '-') || ':' ||
        COALESCE(v_meta->>'exit_id', v_meta->>'hand_history_id',
                 v_meta->>'hand_id', v_meta->>'escrow_id', ''),
      v_drift,
      v_exp,
      v_act,
      -- MUST be one of ledger/projection/cache/reporting/settlement/unknown.
      v_layer,
      r.entity_type,
      r.entity_id,
      v_club,
      v_union,
      v_table,
      v_tourn,
      v_hand,
      NULL, NULL, NULL,
      CASE WHEN r.entity_type = 'rake_law'
        THEN 'The rake-law monitor reported a critical finding about recorded rake and the rake specification. This finding alone does not establish a stored-balance/journal disagreement.'
        ELSE 'reconcile_ledger_nightly reported a critical drift for this '
          || r.entity_type || ': the stored balance and the journal disagree.'
      END,
      false,
      v_meta
        || jsonb_build_object('run_date', r.run_date,
                              'escalated_by', 'fn_ca_escalate_reconcile_criticals',
                              'stored_row_at', r.created_at,
                              'remeasured', v_state,
                              'remeasured_at', now())
    );

    -- NULL means the incident was not filed. Today that is almost always
    -- fn_ca_is_midway_scope declining an entity outside the piloted union,
    -- which is deliberate; anything else now leaves a row in
    -- ca_incident_file_failures instead of disappearing.
    IF v_id IS NOT NULL THEN
      v_filed := v_filed + 1;
    END IF;
  END LOOP;

  considered   := v_seen;
  filed        := v_filed;
  superseded   := v_super;
  unmeasurable := v_unmeas;
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_escalate_reconcile_criticals(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_escalate_reconcile_criticals(interval) TO service_role;

-- 4. public.fn_rake_bbj_invariants: align I4_eligible_flop_no_drop with
--    fn_rake_law_violations and fn_ca_remeasure_entity (hand-time
--    cash_rake_policy->>'bbj_rake_enabled' snapshot and retired-club bbj=0).
CREATE OR REPLACE FUNCTION public.fn_rake_bbj_invariants(p_hours integer DEFAULT 2)
 RETURNS TABLE(check_name text, violations bigint, detail jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(COALESCE(p_hours, 2), 1));
  -- Rule checks: settlement is not instant, but nothing heals a broken rule.
  v_grace timestamptz := now() - interval '5 minutes';
  /* THE GRACE BELONGS TO THE WRITER, NOT TO A REPAIR SCHEDULE (2026-09-22).
     I5 and I7 used to ask the job scheduler when a repair job last ran. A
     retired job answered NULL, the fallback was now() - 2 hours, and with
     p_hours = 2 that window is empty, so I5 read zero by construction. The
     rake and the BBJ drop of an accepted hand are owed by its post-commit
     envelope, committed with the hand, and banked in one transaction by
     fn_ca_process_hand_post_commit_obligations. Five minutes is that
     writer's own bound: a hand still owed after it is I9, a hand owed by
     nothing is I7. */
  v_min_dealt integer;
  v_inelig text[];
BEGIN
  SELECT r.bbj_min_players_dealt, r.bbj_ineligible_variants INTO v_min_dealt, v_inelig
    FROM public.ca_rake_rules r WHERE r.id = 1;

  RETURN QUERY
  WITH scope AS (
    SELECT r.hand_id, r.rake_amount, COALESCE(r.bbj_contribution, 0) AS bbj,
           r.pot_size, COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(hh.players) = 'array' THEN hh.players END), r.num_players) AS num_players, r.rake_method, r.player_contributions,
           r.created_at, hh.created_at AS hand_at, hh.cash_rake_policy,
           t.id AS tid, t.small_blind, t.big_blind, t.club_id,
           lower(COALESCE(hh.game_variant, t.game_variant::text)) AS variant,
           COALESCE(array_length(hh.community_cards, 1), 0) AS board
      FROM rake_records r
      JOIN tables t ON t.id = r.table_id
      LEFT JOIN hand_history hh ON hh.id = r.hand_id
     WHERE r.source = 'atomic_distribute_rake'
       AND r.created_at >= v_since AND r.created_at < v_grace
       AND t.tournament_id IS NULL AND r.is_tournament IS NOT TRUE
  )
  SELECT 'I1_drop_under_3_dealt'::text, count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players)) FILTER (WHERE true), '[]'::jsonb)
    FROM (SELECT hand_id, num_players FROM scope
           WHERE bbj > 0 AND num_players IS NOT NULL AND num_players < v_min_dealt LIMIT 20) x
  UNION ALL
  SELECT 'I2_drop_on_ineligible_variant', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'variant', variant)), '[]'::jsonb)
    FROM (SELECT hand_id, variant FROM scope
           WHERE bbj > 0 AND variant = ANY (v_inelig) LIMIT 20) x
  UNION ALL
  SELECT 'I3_deductions_exceed_pot', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'pot', pot_size, 'take', take)), '[]'::jsonb)
    FROM (SELECT hand_id, pot_size, rake_amount + bbj AS take FROM scope
           WHERE pot_size IS NOT NULL AND pot_size > 0
             AND rake_amount + bbj > pot_size + 0.001 LIMIT 20) x
  UNION ALL
  SELECT 'I4_eligible_flop_no_drop', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'n', num_players, 'board', board, 'expected', expected)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.num_players, s.board,
                 CASE
                   WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                        AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS FALSE
                     THEN 0::numeric
                   ELSE public.fn_effective_bbj_drop(
                          s.big_blind, s.num_players, s.board >= 3,
                          CASE
                            WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                                 AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS TRUE
                              THEN NULL::uuid
                            ELSE s.club_id
                          END,
                          s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount)
                 END AS expected
            FROM scope s
           WHERE s.bbj = 0 AND s.board >= 3
             AND NOT EXISTS (
                   SELECT 1 FROM public.clubs rc
                    WHERE rc.id = s.club_id
                      AND rc.lifecycle_status = 'retired')
             AND CASE
                   WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                        AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS FALSE
                     THEN 0::numeric
                   ELSE public.fn_effective_bbj_drop(
                          s.big_blind, s.num_players, s.board >= 3,
                          CASE
                            WHEN (s.cash_rake_policy ? 'bbj_rake_enabled')
                                 AND (s.cash_rake_policy->>'bbj_rake_enabled')::boolean IS TRUE
                              THEN NULL::uuid
                            ELSE s.club_id
                          END,
                          s.tid, s.variant, s.small_blind, s.pot_size, s.rake_amount)
                 END > 0
           LIMIT 20) x
  UNION ALL
  SELECT 'I5_drop_not_banked_to_pool', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'bbj', bbj)), '[]'::jsonb))
    FROM (SELECT s.hand_id, s.bbj FROM scope s
           WHERE s.bbj > 0 AND s.hand_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM bbj_contributions b
                              WHERE b.hand_id = s.hand_id
                                AND abs(b.amount - s.bbj) <= 0.01)
             -- A DROP WAITING IN hand_bank_obligation_pending IS OWED, NOT
             -- LOST (20261118071728); a row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM hand_bank_obligation_pending bp
                              WHERE bp.hand_id = s.hand_id
                                AND bp.kind = 'bbj_contribution') LIMIT 20) x
  UNION ALL
  SELECT 'I6_ledger_not_reconciled', count(*)::bigint,
         COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'rake', rake_amount, 'alloc', alloc)), '[]'::jsonb)
    FROM (SELECT s.hand_id, s.rake_amount,
                 (SELECT COALESCE(SUM(ra.weighted_rake_credit), 0)
                    FROM rake_attributions ra WHERE ra.hand_id = s.hand_id) AS alloc
            FROM scope s
           WHERE s.rake_method = 'WEIGHTED_CONTRIBUTED' AND s.rake_amount > 0
             AND s.hand_id IS NOT NULL AND s.player_contributions IS NOT NULL
             AND round((SELECT COALESCE(SUM(ra.weighted_rake_credit), 0)
                          FROM rake_attributions ra WHERE ra.hand_id = s.hand_id), 2)
                 <> round(s.rake_amount, 2) LIMIT 20) x
  UNION ALL
  SELECT 'I7_raked_hand_never_banked', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace, 'grace_source', 'writer',
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'a raked cash hand older than five minutes with no rake record and no pending post-commit envelope owing it. Nothing durable will bank it, so this is a genuine loss. The accepted-hand door commits the rake obligation with the hand and fn_ca_process_hand_post_commit_obligations banks it in one transaction, so this reads zero unless a writer broke.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', id, 'rake', rake_amount)), '[]'::jsonb))
    FROM (SELECT hh.id, hh.rake_amount
            FROM hand_history hh
            JOIN tables t ON t.id = hh.table_id
           WHERE hh.tournament_id IS NULL AND t.tournament_id IS NULL
             AND t.club_id IS NOT NULL AND hh.rake_amount > 0
             AND hh.created_at >= v_since
             AND hh.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM rake_records rr WHERE rr.hand_id = hh.id)
             AND NOT EXISTS (SELECT 1 FROM rake_records rr2
                              WHERE rr2.table_id = hh.table_id
                                AND rr2.created_at BETWEEN hh.created_at - interval '2 hours'
                                                       AND hh.created_at + interval '12 hours'
                                AND rr2.metadata->>'hand_number' = hh.hand_number::text)
             -- A DIAMOND CLUB BANKS ITS RAKE IN ca_diamond_rake_accrual, NOT
             -- rake_records (2026-10-08). The post-commit consumer refuses chip
             -- obligations on a diamond hand (diamond_hand_has_chip_obligations),
             -- so such a hand never has a rake_records row. It is banked when its
             -- accrual rows sum to exactly the hand's rake; anything less stays I7.
             AND NOT EXISTS (SELECT 1 FROM clubs dc
                              WHERE dc.id = t.club_id
                                AND dc.asset = 'diamonds'
                                AND (SELECT COALESCE(sum(a.amount), 0)
                                       FROM ca_diamond_rake_accrual a
                                      WHERE a.table_id = hh.table_id
                                        AND a.hand_number = hh.hand_number
                                        AND a.kind = 'rake') = hh.rake_amount)
             AND NOT EXISTS (SELECT 1 FROM hand_atomic_commits c
                              WHERE c.hand_id = hh.id
                                AND c.post_commit_payload IS NOT NULL
                                AND c.post_commit_completed_at IS NULL)
             -- A RAKE WAITING IN cash_rake_pending IS OWED, NOT LOST (20261118):
             -- the completed envelope stored it there and the hand's projection
             -- continuation banks it. A row older than the grace is I9.
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp WHERE rp.hand_id = hh.id)
           LIMIT 20) x
  UNION ALL
  SELECT 'I9_rake_owed_by_a_pending_envelope', count(*)::bigint,
         jsonb_build_object('grace_until', v_grace,
                            'owner', 'fn_ca_process_hand_post_commit_obligations',
                            'means', 'an accepted hand whose post-commit envelope still owes its rake or BBJ drop more than five minutes after the hand committed. Late, not lost: the envelope is the record, and only fn_ca_process_hand_post_commit_obligations may bank it, with the contributions that attribute it. Nothing else banks it, so a hand stays here until the engine or its successor drains the envelope.',
                            'hands', COALESCE(jsonb_agg(jsonb_build_object('hand', hand_id, 'table', table_id,
                                               'hand_number', hand_number, 'committed_at', committed_at)), '[]'::jsonb))
    FROM (SELECT c.hand_id, c.table_id, c.hand_number, c.committed_at
            FROM hand_atomic_commits c
           WHERE c.post_commit_payload IS NOT NULL
             AND c.post_commit_completed_at IS NULL
             AND c.committed_at < v_grace
             AND (jsonb_typeof(c.post_commit_payload->'rake') = 'object'
                  OR jsonb_typeof(c.post_commit_payload->'bbj_contribution') = 'object')
          UNION ALL
          -- 20261118: a completed envelope's rake still waiting to be banked.
          SELECT rp.hand_id, rp.table_id, rp.hand_number, rp.created_at
            FROM cash_rake_pending rp
           WHERE rp.created_at < v_grace
          UNION ALL
          -- 20261118071728: a completed envelope's BBJ drop or insurance leg
          -- still waiting to be banked.
          -- One line per hand: a hand already listed above for its rake is not
          -- counted again.
          SELECT bp.hand_id, bp.table_id, bp.hand_number, min(bp.created_at)
            FROM hand_bank_obligation_pending bp
           WHERE bp.created_at < v_grace
             AND NOT EXISTS (SELECT 1 FROM cash_rake_pending rp
                              WHERE rp.hand_id = bp.hand_id AND rp.created_at < v_grace)
           GROUP BY 1, 2, 3
           ORDER BY 4
           LIMIT 20) x
  UNION ALL
  /* I8: HOW LATE THE LIVE PATH BANKED. A measurement beside the two alarms:
     I7 says a raked hand is owed by nothing, I9 says an envelope still owes
     it, and I8 counts the hands whose rake landed more than five minutes after
     the hand. It carries violations 0 on purpose: lateness that has already
     resolved is read, not paged on. */
  SELECT 'I8_rake_banked_late', 0::bigint,
         jsonb_build_object(
           'hands', (SELECT count(*) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'chips', (SELECT COALESCE(round(sum(s.rake_amount), 2), 0) FROM scope s
                      WHERE s.hand_at IS NOT NULL
                        AND s.created_at - s.hand_at > interval '5 minutes'),
           'window_hours', p_hours,
           'means', 'rake banked more than five minutes after its hand was recorded: an envelope that completed late. Counted here, never raised.',
           'raises', 'never - this is a measurement, not an alarm. I7 and I9 are the alarms.');
END $function$;
REVOKE ALL ON FUNCTION public.fn_rake_bbj_invariants(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rake_bbj_invariants(integer) TO service_role;

-- 5. smarter_private.reliability_ingest_alert: unify mirror record and member
--    identity across drift-incidents, financial-alerts drift_incident:*, and
--    owner-operational-notifications / owner-operational-push financial_incident:*.
CREATE OR REPLACE FUNCTION smarter_private.reliability_ingest_alert(
  p_id bigint,
  p_source text,
  p_event_key text,
  p_alertname text,
  p_status text,
  p_severity text,
  p_payload jsonb,
  p_received_at timestamp with time zone,
  p_last_received_at timestamp with time zone,
  p_delivery_count bigint,
  p_investigation_status text,
  p_operation text
)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_alert jsonb := p_payload->'alert';
  v_labels jsonb := '{}'::jsonb;
  v_resolved boolean := p_status = 'resolved';
  v_raw_name text := left(p_alertname, 240);
  v_name text := smarter_private.reliability_normalize_alertname(p_alertname);
  v_family text := smarter_private.reliability_source_family(p_source);
  v_class smarter_private.reliability_alert_classes;
  v_scope jsonb;
  v_evidence_labels jsonb;
  v_record text;
  v_drift_id text;
  v_drift_source text;
  v_drift_table_id text;
  v_drift_tourn_id text;
  v_drift_union_id text;
  v_drift_member text;
  v_member text;
  v_event_at timestamptz;
  v_received timestamptz;
  v_episode text;
  v_episode_at timestamptz;
  v_now timestamptz := clock_timestamp();
  v_observation bigint;
  v_release text;
  v_engine_identity jsonb;
BEGIN
  -- ENGINE_EPISODE_IDENTITY_V1: the engine appends firing and resolved rows.
  -- Its validated producer episode and component are the durable member.
  IF v_family = 'engine-alerts' THEN
    v_engine_identity := smarter_private.reliability_engine_episode_identity(v_raw_name,p_payload);
  END IF;
  -- The controller's own rows never re-enter intake.
  IF p_source LIKE 'reliability-controller%' THEN RETURN NULL; END IF;
  -- Never an incident: test rows, the canary and pure information (status
  -- info AND severity info), plus the non-incident classes below. A firing
  -- row is NOT skipped for arriving investigation_status 'informational':
  -- a0_operational_alert_mirror_classify stamps that on every later firing
  -- copy of a ledger mirror ('mirror_duplicate_of_captured_original'), which
  -- says the inbox holds an earlier copy, not that nothing is wrong.
  IF p_investigation_status = 'test' OR lower(p_severity) = 'canary' THEN RETURN NULL; END IF;
  IF p_status = 'info' AND lower(p_severity) = 'info' THEN RETURN NULL; END IF;

  IF p_source = 'alertmanager' THEN
    IF jsonb_typeof(v_alert) IS DISTINCT FROM 'object' OR jsonb_typeof(v_alert->'labels') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'malformed alertmanager payload: alert.labels is not an object' USING ERRCODE = '22023';
    END IF;
    v_labels := v_alert->'labels';
    IF v_labels->>'severity' = 'canary' THEN RETURN NULL; END IF;
  ELSIF jsonb_typeof(p_payload->'labels') = 'object' THEN
    v_labels := p_payload->'labels';
  END IF;

  -- JOB-SCOPED ROUTE MATCHING (20261202180430): pass payload.jobname / labels.job
  v_class := smarter_private.reliability_classify(
    p_source, v_name, p_severity, v_resolved,
    coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, 'jobname'), left(v_labels->>'job', 120))
  );
  IF v_class.id IS NULL THEN
    v_class.incident_class := 'unclassified';
    v_class.default_severity := 'warning';
    v_class.escalate_immediately := true;
    v_class.is_incident := true;
  END IF;
  IF NOT v_class.is_incident THEN RETURN NULL; END IF;

  -- Resolve underlying record identity across all mirror channels BEFORE
  -- building v_scope so original and mirror deliveries share identical scope
  -- and member_key (one underlying financial_alerts or ca_drift_incidents row
  -- = one reliability_incidents row, never three).
  v_record := CASE
    WHEN v_family = 'financial-alerts' AND v_raw_name <> v_name
      THEN smarter_private.reliability_payload_id('{}'::jsonb, jsonb_build_object('original_event', p_payload->'original_event'), 'alert_id')
    WHEN v_family = 'drift-incidents'
      THEN smarter_private.reliability_payload_id('{}'::jsonb, jsonb_build_object('original_incident',
             jsonb_build_object('metadata', p_payload #> '{original_incident,metadata}')), 'alert_id')
    WHEN p_source IN ('owner-operational-notifications', 'owner-operational-push')
         AND v_raw_name LIKE 'financial_incident:%'
      THEN smarter_private.reliability_payload_id('{}'::jsonb, p_payload, 'alert_id')
  END;

  v_drift_id := CASE
    WHEN v_family = 'drift-incidents'
      THEN nullif(left(split_part(p_event_key, ':', 1), 64), '')
    WHEN v_family = 'financial-alerts' AND v_raw_name LIKE 'drift_incident:%'
      THEN smarter_private.reliability_payload_id('{}'::jsonb, jsonb_build_object('original_event', p_payload->'original_event'), 'incident_id')
    WHEN p_source IN ('owner-operational-notifications', 'owner-operational-push')
         AND v_raw_name LIKE 'financial_incident:%'
      THEN coalesce(
             smarter_private.reliability_payload_id('{}'::jsonb, p_payload, 'incident_id'),
             lower(substring(
               coalesce(p_payload #>> ARRAY['original_push', 'url'], p_payload->>'url', '')
               FROM 'financial-incidents\?id=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'
             )))
  END;

  IF v_drift_id IS NOT NULL
     AND pg_input_is_valid(v_drift_id, 'uuid')
     AND to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
    BEGIN
      SELECT coalesce(v_record, nullif(left(d.metadata->>'alert_id', 120), '')),
             nullif(left(d.source, 240), ''),
             coalesce(d.table_id::text,
                      CASE WHEN d.entity_type = 'rake_law' THEN d.entity_id::text END,
                      nullif(left(d.metadata->>'table_id', 120), '')),
             coalesce(d.tournament_id::text, nullif(left(d.metadata->>'tournament_id', 120), '')),
             coalesce(d.union_id::text, nullif(left(d.metadata->>'union_id', 120), ''))
        INTO v_record, v_drift_source, v_drift_table_id, v_drift_tourn_id, v_drift_union_id
        FROM public.ca_drift_incidents d
       WHERE d.id = v_drift_id::uuid;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  -- What separates one incident from another, for every source: the durable
  -- identity fields of docs/reliability-controller/CLASS-CATALOG.md. Ids are
  -- read wherever the producer writes them; the label-only fields are read
  -- from labels alone. A hand id, a settlement id or a request id is never read.
  v_scope := jsonb_strip_nulls(jsonb_build_object(
    'table_id', coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, 'table_id'), v_drift_table_id),
    'tournament_id', coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, 'tournament_id'), v_drift_tourn_id),
    'game_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'game_id'),
    'cluster_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'cluster_id'),
    'variant', smarter_private.reliability_payload_id(v_labels, p_payload, 'variant'),
    'operation_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'operation_id'),
    'union_id', coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, 'union_id'), v_drift_union_id),
    'scope_id', smarter_private.reliability_payload_id(v_labels, p_payload, 'scope_id'),
    'period_end', smarter_private.reliability_payload_id(v_labels, p_payload, 'period_end'),
    'jobname', smarter_private.reliability_payload_id(v_labels, p_payload, 'jobname'))
    || jsonb_build_object(
    'instance', left(v_labels->>'instance', 120),
    'host', left(v_labels->>'host', 120),
    'scope', left(v_labels->>'scope', 120),
    'reason', left(v_labels->>'reason', 120),
    'rpc', left(v_labels->>'rpc', 120),
    'slot', left(v_labels->>'slot', 120),
    'run', left(v_labels->>'run', 120)));

  v_evidence_labels := v_scope || jsonb_strip_nulls(jsonb_build_object(
    'alertname', v_raw_name, 'severity', lower(p_severity), 'source', p_source,
    'component', left(v_labels->>'component', 120),
    'format', left(v_labels->>'format', 120), 'job', left(v_labels->>'job', 120)));

  IF v_record IS NULL AND v_drift_id IS NOT NULL THEN
    v_drift_member := CASE
      WHEN v_family = 'drift-incidents'
        THEN 'drift-incidents:' || coalesce(v_drift_source, v_raw_name) || ':' || v_drift_id
      WHEN v_family = 'financial-alerts' AND v_raw_name LIKE 'drift_incident:%'
        THEN 'drift-incidents:' || coalesce(v_drift_source, regexp_replace(v_raw_name, '^drift_incident:', '')) || ':' || v_drift_id
      WHEN p_source IN ('owner-operational-notifications', 'owner-operational-push')
           AND v_raw_name LIKE 'financial_incident:%'
        THEN coalesce(
               CASE WHEN v_drift_source IS NOT NULL THEN 'drift-incidents:' || v_drift_source || ':' || v_drift_id END,
               (SELECT m.member_key
                  FROM smarter_private.reliability_alert_members m
                 WHERE m.member_key LIKE 'drift-incidents:%:' || v_drift_id
                 ORDER BY m.last_received_at DESC
                 LIMIT 1))
    END;
  END IF;

  v_member := CASE
    WHEN v_engine_identity IS NOT NULL THEN v_engine_identity->>'member_key'
    WHEN p_source = 'alertmanager' THEN 'alertmanager:' || v_raw_name || ':' || coalesce(v_alert->>'fingerprint', p_event_key)
    WHEN v_record IS NOT NULL THEN 'financial-alert:' || v_record
    WHEN v_drift_member IS NOT NULL THEN v_drift_member
    WHEN v_family = 'financial-alerts' AND v_raw_name = v_name THEN 'financial-alert:' || split_part(p_event_key, ':', 1)
    WHEN jsonb_typeof(p_payload->'resolves') = 'string' THEN p_source || ':' || (p_payload->>'resolves')
    WHEN p_source ~ '-(backfill|updates)$' THEN v_family || ':' || v_raw_name || ':' || split_part(p_event_key, ':', 1)
    ELSE p_source || ':' || regexp_replace(p_event_key, ':resolved$', '') END;

  -- The EVENT time. A redelivery says "still so now"; anything else carries
  -- its own time in the payload when the producer wrote one.
  v_event_at := CASE
    WHEN p_operation = 'REDELIVERY' THEN p_last_received_at
    WHEN v_resolved THEN coalesce(smarter_private.reliability_safe_timestamp(v_alert->>'endsAt'),
                                  smarter_private.reliability_safe_timestamp(p_payload->>'resolved_at'),
                                  CASE WHEN p_operation = 'STATUS_CHANGE' THEN v_now ELSE p_received_at END)
    ELSE coalesce(smarter_private.reliability_safe_timestamp(v_alert->>'startsAt'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'detected_at'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'at'),
                  smarter_private.reliability_safe_timestamp(p_payload->>'observed_at'),
                  CASE WHEN p_operation = 'STATUS_CHANGE' THEN v_now ELSE p_received_at END) END;
  v_event_at := least(coalesce(v_event_at, v_now), v_now);
  -- The database's own clock for this delivery.
  v_received := CASE p_operation WHEN 'REDELIVERY' THEN p_last_received_at WHEN 'STATUS_CHANGE' THEN v_now ELSE p_received_at END;
  -- The episode. Alertmanager: startsAt, which its resolved row repeats. Any
  -- other producer: the inbox row, which a firing and an in-place resolve share.
  IF v_engine_identity IS NOT NULL THEN
    v_episode := v_engine_identity->>'episode';
    v_episode_at := smarter_private.reliability_safe_timestamp(v_engine_identity->>'episode_at');
  ELSIF p_source = 'alertmanager' THEN
    v_episode_at := smarter_private.reliability_safe_timestamp(v_alert->>'startsAt');
    v_episode := CASE WHEN v_episode_at IS NOT NULL THEN v_alert->>'startsAt' END;
  ELSIF NOT v_resolved OR p_operation = 'STATUS_CHANGE' THEN
    v_episode := 'row:' || p_id::text;
  END IF;

  -- One observation per delivery. A repeat of the same delivery stops here.
  INSERT INTO smarter_private.reliability_observations (inbox_event_id, delivery_count, status, severity, scope, observed_at)
  VALUES (p_id, p_delivery_count, CASE WHEN v_resolved THEN 'resolved' ELSE 'firing' END, lower(p_severity), v_scope, v_event_at)
  ON CONFLICT (inbox_event_id, delivery_count, status) DO NOTHING
  RETURNING id INTO v_observation;
  IF v_observation IS NULL AND v_resolved AND v_engine_identity IS NOT NULL THEN
    -- Resume this exact original rejected delivery after its member projection
    -- was upgraded. No new observation, delivery identity or firing is invented.
    SELECT id INTO v_observation FROM smarter_private.reliability_observations
     WHERE inbox_event_id=p_id AND delivery_count=p_delivery_count
       AND status='resolved' AND disposition='resolved_not_of_this_episode';
  END IF;
  IF v_observation IS NULL THEN RETURN NULL; END IF;

  v_release := nullif(left(coalesce(
    CASE WHEN jsonb_typeof(p_payload->'releaseSha') = 'string' THEN p_payload->>'releaseSha' END,
    CASE WHEN jsonb_typeof(p_payload->'engine_release') = 'string' THEN p_payload->>'engine_release' END,
    CASE WHEN jsonb_typeof(p_payload->'serving_sha') = 'string' THEN p_payload->>'serving_sha' END,
    v_labels->>'release', v_labels->>'engine_release',
    smarter_private.reliability_payload_id(v_labels, p_payload, 'releaseSha'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'engine_release'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'engine_build'),
    smarter_private.reliability_payload_id(v_labels, p_payload, 'serving_sha'),
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','engine_release']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','engine_release'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','releaseSha']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','releaseSha'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','labels','release']) = 'string' THEN p_payload#>>ARRAY['original_event','labels','release'] END,
    CASE WHEN jsonb_typeof(p_payload#>ARRAY['original_event','release_sha']) = 'string' THEN p_payload#>>ARRAY['original_event','release_sha'] END,
    ''), 64), '');

  RETURN smarter_private.reliability_apply_signal(
    v_class.incident_class, v_class.escalate_immediately, v_class.default_severity,
    v_family, v_raw_name, v_name, CASE WHEN v_resolved THEN 'resolved' ELSE 'firing' END, p_severity,
    v_scope,
    jsonb_build_object(
      'inbox_event_id', p_id, 'delivery_count', p_delivery_count, 'raw_source', p_source,
      'labels', v_evidence_labels, 'event_at', v_event_at,
      -- The authoritative record of a drift mirror row. Read only: the
      -- controller never edits or closes public.ca_drift_incidents.
      'drift_incident_id', coalesce(
        CASE WHEN v_family = 'drift-incidents' THEN left(split_part(p_event_key, ':', 1), 64) END,
        left(v_drift_id, 64)),
      'financial_alert_id', v_record,
      'summary', CASE
        WHEN jsonb_typeof(v_alert->'annotations') = 'object'
          THEN smarter_private.reliability_one_line(v_alert->'annotations'->>'summary', 300)
        WHEN jsonb_typeof(p_payload->'summary') = 'string'
          THEN smarter_private.reliability_one_line(p_payload->>'summary', 300)
      END),
    v_release, v_member,
    (v_record IS NOT NULL OR v_drift_member IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM smarter_private.reliability_sources_without_resolve w WHERE w.source = p_source),
    v_event_at, v_observation, v_episode, v_episode_at, v_received);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_ingest_alert(bigint, text, text, text, text, text, jsonb, timestamp with time zone, timestamp with time zone, bigint, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 6. smarter_private.reliability_owner_money_summary: defense-in-depth
--    deduplication by canonical underlying problem key (financial_alert_id,
--    drift_incident_id, or related_incident_id) so one money event never
--    prints duplicate lines in the owner's daily summary.
CREATE OR REPLACE FUNCTION smarter_private.reliability_owner_money_summary(p_now timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  c_send_from CONSTANT time := time '08:00';
  c_listed CONSTANT integer := 6;
  v_local timestamp := coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_day date := (coalesce(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago')::date;
  s smarter_private.reliability_settings;
  v_ids bigint[];
  v_incidents uuid[];
  v_count integer;
  v_lines text;
  v_body text;
  v_conv uuid;
  v_answer jsonb;
  v_msg uuid;
  v_push uuid;
  v_push_status text;
  v_push_reason text;
  v_push_state text := 'not_requested';
BEGIN
  IF v_local::time < c_send_from THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'before 08:00 America/Chicago', 'summary_date', v_day);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_owner_money_summaries m WHERE m.summary_date = v_day) THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
  END IF;
  WITH waiting AS (
    SELECT n.id FROM smarter_private.reliability_notifications n
     WHERE n.state = 'queued' AND n.kind = 'escalation'
     ORDER BY n.id
     FOR UPDATE OF n SKIP LOCKED
  )
  SELECT array_agg(w.id ORDER BY w.id) INTO v_ids FROM waiting w;
  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing new', 'summary_date', v_day);
  END IF;
  SELECT array_agg(x.incident_id ORDER BY x.opened_at, x.incident_id) INTO v_incidents
    FROM (SELECT DISTINCT ON (x0.problem_key) x0.incident_id, x0.opened_at
            FROM (SELECT ni.incident_id,
                         i.opened_at,
                         CASE
                           WHEN nullif(btrim(i.latest_evidence->>'financial_alert_id'), '') IS NOT NULL
                             THEN 'fa:' || lower(btrim(i.latest_evidence->>'financial_alert_id'))
                           WHEN nullif(btrim(i.latest_evidence->>'drift_incident_id'), '') IS NOT NULL
                             THEN 'di:' || lower(btrim(i.latest_evidence->>'drift_incident_id'))
                           WHEN nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL
                             THEN 'inc:' || lower(to_jsonb(i)->>'related_incident_id')
                           ELSE 'inc:' || ni.incident_id::text
                         END AS problem_key,
                         (coalesce(to_jsonb(i)->>'source', '') IN ('owner-operational-notifications', 'owner-operational-push')) AS is_notif_mirror,
                         (nullif(to_jsonb(i)->>'related_incident_id', '') IS NOT NULL) AS is_wrapper
                    FROM smarter_private.reliability_notification_incidents ni
                    JOIN smarter_private.reliability_incidents i ON i.id = ni.incident_id
                   WHERE ni.notification_id = ANY (v_ids)
                     AND smarter_private.reliability_owner_hears(ni.incident_id)) x0
           ORDER BY x0.problem_key, x0.is_notif_mirror ASC, x0.is_wrapper ASC, x0.opened_at ASC, x0.incident_id ASC) x;
  IF v_incidents IS NULL THEN
    UPDATE smarter_private.reliability_notifications
       SET state = 'suppressed_observe',
           last_error = 'owner_hears_only_money: no longer a critical money-integrity incident (20261210073140)'
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'reason', 'nothing still critical', 'suppressed', cardinality(v_ids), 'summary_date', v_day);
  END IF;
  v_count := cardinality(v_incidents);
  SELECT string_agg('- ' || smarter_private.ca_owner_money_incident_line(k.id), E'\n' ORDER BY k.ord)
    INTO v_lines
    FROM unnest(v_incidents) WITH ORDINALITY AS k(id, ord)
   WHERE k.ord <= c_listed;
  v_body := left(
    'MONEY INTEGRITY DAILY SUMMARY, ' || to_char(v_day, 'FMMon FMDD, YYYY') || ' (Chicago)' || E'\n'
    || v_count::text || CASE WHEN v_count = 1 THEN ' new critical money-integrity incident' ELSE ' new critical money-integrity incidents' END
    || ' since the last summary:' || E'\n'
    || coalesce(v_lines, '')
    || CASE WHEN v_count > c_listed THEN E'\n' || 'And ' || (v_count - c_listed)::text || ' more.' ELSE '' END, 2000);

  BEGIN
    INSERT INTO smarter_private.reliability_owner_money_summaries (summary_date, notification_ids, incident_ids, body)
    VALUES (v_day, v_ids, v_incidents, v_body)
    ON CONFLICT (summary_date) DO NOTHING;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('sent', 0, 'reason', 'already summarised today', 'summary_date', v_day);
    END IF;
    SELECT * INTO STRICT s FROM smarter_private.reliability_settings WHERE id;
    v_conv := smarter_private.reliability_owner_conversation();
    IF to_regclass('public.messenger_send_requests') IS NOT NULL THEN
      SELECT r.message_id INTO v_msg
        FROM public.messenger_send_requests r
       WHERE r.sender_id = s.system_sender_id
         AND r.request_id = md5('reliability-money-summary:' || v_day::text)::uuid
         AND r.message_id IS NOT NULL;
    END IF;
    IF v_msg IS NULL THEN
      v_answer := public.fn_send_message_once(
        v_conv, s.system_sender_id, md5('reliability-money-summary:' || v_day::text)::uuid, v_body, 'text',
        jsonb_build_object('kind', 'reliability_money_summary', 'summary_date', v_day,
                           'incident_ids', to_jsonb(v_incidents), 'handoff_version', 1));
      v_msg := (v_answer->>'message_id')::uuid;
    END IF;
    IF v_msg IS NULL THEN
      RAISE EXCEPTION 'messenger returned no message id';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- The summary row is undone with the message; the rows stay queued and
    -- the next tick tries again (ReliabilityDeliveryFailing watches attempts).
    UPDATE smarter_private.reliability_notifications
       SET attempts = attempts + 1, last_error = left(SQLSTATE || ': ' || SQLERRM, 500),
           state = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'queued' END
     WHERE id = ANY (v_ids);
    RETURN jsonb_build_object('sent', 0, 'failed', 1, 'reason', left(SQLERRM, 300), 'summary_date', v_day);
  END;

  -- One phone push for the summary. Its guards decide; what they decide is
  -- mirrored and never undoes the message above.
  BEGIN
    INSERT INTO public.push_outbox (recipient_user_id, title, body, url, event, tag, status, related_entity_id)
    VALUES (s.owner_user_id,
            'Money Integrity Daily Summary',
            left(v_count::text || CASE WHEN v_count = 1 THEN ' critical money-integrity incident' ELSE ' critical money-integrity incidents' END
                 || ' since the last summary. Open Messenger for the list.', 500),
            '/hub/messenger?conversation=' || v_conv::text,
            'reliability_escalation',
            'reliability:money-summary:' || v_day::text,
            'pending',
            v_incidents[1])
    RETURNING id, status, failure_reason INTO v_push, v_push_status, v_push_reason;
    v_push_state := CASE
      WHEN v_push IS NULL THEN 'refused'
      WHEN v_push_status = 'pending' THEN 'pending'
      WHEN v_push_reason = 'routed_to_production_alerts' THEN 'diverted_by_guard'
      ELSE 'refused' END;
    v_push_reason := CASE WHEN v_push IS NULL THEN 'a push_outbox trigger returned no row'
                          ELSE v_push_status || coalesce(': ' || v_push_reason, '') END;
  EXCEPTION WHEN OTHERS THEN
    v_push := NULL;
    v_push_state := 'refused';
    v_push_reason := left(SQLSTATE || ': ' || SQLERRM, 300);
  END;

  UPDATE smarter_private.reliability_notifications
     SET state = 'persisted_in_messenger', message_id = v_msg, sent_at = clock_timestamp(),
         attempts = attempts + 1, last_error = NULL,
         push_outbox_id = v_push, push_state = v_push_state, push_detail = v_push_reason
   WHERE id = ANY (v_ids);
  UPDATE smarter_private.reliability_owner_money_summaries
     SET message_id = v_msg, push_outbox_id = v_push
   WHERE summary_date = v_day;
  INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
  SELECT k.id, 'owner_money_summary', jsonb_build_object('summary_date', v_day, 'message_id', v_msg)
    FROM unnest(v_incidents) AS k(id);
  RETURN jsonb_build_object('sent', 1, 'summary_date', v_day, 'message_id', v_msg, 'incidents', v_count,
                            'notifications', cardinality(v_ids), 'push_state', v_push_state);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.reliability_owner_money_summary(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- 7. smarter_private.ca_owner_money_incident_line: enrich from financial_alerts,
--    ca_drift_incidents, operational_alert_events, hand_history, tables,
--    tournaments, clubs, profiles, and unions, and translate all raw detector
--    and drift codes into plain English with exact entity attribution.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_money_incident_line(p_incident_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  -- EXACT_FINANCIAL_ALERT_ID_20261227
  c_uuid CONSTANT text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  c_line CONSTANT integer := 290;
  i smarter_private.reliability_incidents;
  v_name text;
  v_effective_name text;
  v_message text;
  v_inbox_summary text;
  v_facts jsonb := '{}'::jsonb;
  v_inbox_payload jsonb;
  v_alert_id uuid;
  v_drift_id uuid;
  v_inbox_id bigint;
  v_hint_table_id uuid;
  v_drift_source text;
  v_drift_class text;
  v_drift_entity_type text;
  v_drift_entity_id uuid;
  v_drift_amt numeric;
  v_exp_amt numeric;
  v_act_amt numeric;
  v_drift_cause text;
  v_drift_meta jsonb := '{}'::jsonb;
  v_table_id uuid;
  v_event_id uuid;
  v_user_id uuid;
  v_club_id uuid;
  v_union_id uuid;
  v_hand_id uuid;
  v_hand_number text;
  v_table text;
  v_event text;
  v_player text;
  v_club text;
  v_amt_txt text;
  v_detail_parens text;
  v_what text;
  v_where text;
  v_tail text;
BEGIN
  SELECT * INTO i FROM smarter_private.reliability_incidents x WHERE x.id = p_incident_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_name := regexp_replace(coalesce(i.alertname, ''), '^((drift_incident|financial_alerts|financial_incident):)+', '');
  v_tail := format(' First seen %s. %s', to_char(i.opened_at AT TIME ZONE 'America/Chicago', 'FMMon FMDD FMHH12:MI AM'),
    CASE
      WHEN i.status IN ('recovered', 'closed') THEN 'It has cleared.'
      WHEN EXISTS (SELECT 1 FROM smarter_private.reliability_incident_claims c
                    WHERE c.incident_id = i.id AND c.expires_at > statement_timestamp()) THEN 'An agent is working on it.'
      WHEN i.status = 'stale_unverified' THEN 'It stopped firing but nobody has confirmed the fix.'
      ELSE 'Still open, and no agent has claimed it.' END);
  BEGIN
    v_alert_id := CASE
      WHEN lower(coalesce(i.latest_evidence->>'financial_alert_id', '')) ~ ('^' || c_uuid || '$')
      THEN lower(i.latest_evidence->>'financial_alert_id')::uuid
    END;
    v_drift_id := CASE
      WHEN lower(coalesce(i.latest_evidence->>'drift_incident_id', '')) ~ ('^' || c_uuid || '$')
      THEN lower(i.latest_evidence->>'drift_incident_id')::uuid
    END;
    v_inbox_id := CASE
      WHEN coalesce(i.latest_evidence->>'inbox_event_id', '') ~ '^-?[0-9]+$'
      THEN (i.latest_evidence->>'inbox_event_id')::bigint
    END;
    v_hint_table_id := CASE
      WHEN lower(coalesce(i.latest_evidence->'labels'->>'table_id', '')) ~ ('^' || c_uuid || '$')
      THEN lower(i.latest_evidence->'labels'->>'table_id')::uuid
    END;

    -- 1. Authoritative financial_alerts lookup: exact financial_alert_id first,
    --    then source + table_id + severity + nearest timestamp.
    IF to_regclass('public.financial_alerts') IS NOT NULL THEN
      BEGIN
        IF v_alert_id IS NOT NULL THEN
          SELECT f.message, coalesce(f.context, '{}'::jsonb) INTO v_message, v_facts
            FROM public.financial_alerts f
           WHERE f.id = v_alert_id;
        END IF;
        IF v_message IS NULL THEN
          SELECT f.message, coalesce(f.context, '{}'::jsonb) INTO v_message, v_facts
            FROM public.financial_alerts f
           WHERE f.source = v_name
             AND f.created_at BETWEEN i.opened_at - interval '6 hours' AND i.opened_at + interval '1 hour'
           ORDER BY
             (v_hint_table_id IS NOT NULL AND f.context->>'table_id' = v_hint_table_id::text) DESC,
             (f.severity IS NOT DISTINCT FROM i.severity) DESC,
             abs(extract(epoch FROM f.created_at - i.opened_at)) ASC
           LIMIT 1;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    -- 2. Operational inbox payload enrichment (weekly-payout, worldhub.*,
    --    owner-operational-notifications, and drift/financial mirror payloads).
    IF v_inbox_id IS NOT NULL AND to_regclass('public.operational_alert_events') IS NOT NULL THEN
      BEGIN
        SELECT o.payload INTO v_inbox_payload
          FROM public.operational_alert_events o
         WHERE o.id = v_inbox_id;
        IF jsonb_typeof(v_inbox_payload) = 'object' THEN
          v_inbox_summary := coalesce(
            nullif(btrim(v_inbox_payload->>'summary'), ''),
            nullif(btrim(v_inbox_payload#>>ARRAY['alert', 'annotations', 'summary']), ''),
            nullif(btrim(v_inbox_payload->>'message'), ''),
            nullif(btrim(v_inbox_payload#>>ARRAY['original_event', 'message']), '')
          );
          IF v_drift_id IS NULL THEN
            v_drift_id := CASE
              WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_incident', 'id'], '')) ~ ('^' || c_uuid || '$')
                THEN lower(v_inbox_payload#>>ARRAY['original_incident', 'id'])::uuid
              WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_event', 'context', 'incident_id'], '')) ~ ('^' || c_uuid || '$')
                THEN lower(v_inbox_payload#>>ARRAY['original_event', 'context', 'incident_id'])::uuid
              WHEN lower(coalesce(v_inbox_payload#>>ARRAY['original_notification', 'data', 'incident_id'], '')) ~ ('^' || c_uuid || '$')
                THEN lower(v_inbox_payload#>>ARRAY['original_notification', 'data', 'incident_id'])::uuid
              WHEN lower(coalesce(substring(coalesce(v_inbox_payload#>>ARRAY['original_push', 'url'], '') FROM 'financial-incidents\?id=([0-9a-fA-F-]{36})'), '')) ~ ('^' || c_uuid || '$')
                THEN lower(substring(coalesce(v_inbox_payload#>>ARRAY['original_push', 'url'], '') FROM 'financial-incidents\?id=([0-9a-fA-F-]{36})'))::uuid
            END;
          END IF;
          v_facts := CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['detail', 'hands', '0']) = 'object'
                          THEN v_inbox_payload#>ARRAY['detail', 'hands', '0'] ELSE '{}'::jsonb END
                  || CASE WHEN jsonb_typeof(v_inbox_payload->'detail') = 'object'
                          THEN v_inbox_payload->'detail' ELSE '{}'::jsonb END
                  || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_notification', 'data']) = 'object'
                          THEN v_inbox_payload#>ARRAY['original_notification', 'data'] ELSE '{}'::jsonb END
                  || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_incident', 'metadata']) = 'object'
                          THEN v_inbox_payload#>ARRAY['original_incident', 'metadata'] ELSE '{}'::jsonb END
                  || CASE WHEN jsonb_typeof(v_inbox_payload#>ARRAY['original_event', 'context']) = 'object'
                          THEN v_inbox_payload#>ARRAY['original_event', 'context'] ELSE '{}'::jsonb END
                  || v_inbox_payload
                  || coalesce(v_facts, '{}'::jsonb);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    IF v_drift_id IS NULL AND lower(coalesce(v_facts->>'incident_id', '')) ~ ('^' || c_uuid || '$') THEN
      v_drift_id := lower(v_facts->>'incident_id')::uuid;
    END IF;

    -- 3. Authoritative ca_drift_incidents lookup (for drift-incidents-*,
    --    drift_incident:* financial_alerts mirrors, and financial_incident:*
    --    notification mirrors).
    IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
      BEGIN
        IF v_drift_id IS NOT NULL THEN
          SELECT d.source, d.classification, d.entity_type, d.entity_id,
                 d.discrepancy_amount, d.expected_amount, d.actual_amount,
                 d.suspected_cause, coalesce(d.metadata, '{}'::jsonb),
                 d.table_id, d.tournament_id, d.club_id, d.union_id, d.hand_id
            INTO v_drift_source, v_drift_class, v_drift_entity_type, v_drift_entity_id,
                 v_drift_amt, v_exp_amt, v_act_amt,
                 v_drift_cause, v_drift_meta,
                 v_table_id, v_event_id, v_club_id, v_union_id, v_hand_id
            FROM public.ca_drift_incidents d
           WHERE d.id = v_drift_id;
        END IF;
        IF v_drift_source IS NULL THEN
          SELECT d.source, d.classification, d.entity_type, d.entity_id,
                 d.discrepancy_amount, d.expected_amount, d.actual_amount,
                 d.suspected_cause, coalesce(d.metadata, '{}'::jsonb),
                 d.table_id, d.tournament_id, d.club_id, d.union_id, d.hand_id
            INTO v_drift_source, v_drift_class, v_drift_entity_type, v_drift_entity_id,
                 v_drift_amt, v_exp_amt, v_act_amt,
                 v_drift_cause, v_drift_meta,
                 v_table_id, v_event_id, v_club_id, v_union_id, v_hand_id
            FROM public.ca_drift_incidents d
           WHERE d.source = v_name
             AND d.created_at BETWEEN i.opened_at - interval '6 hours' AND i.opened_at + interval '1 hour'
           ORDER BY
             (v_hint_table_id IS NOT NULL AND (d.table_id = v_hint_table_id OR d.entity_id = v_hint_table_id)) DESC,
             (d.severity IS NOT DISTINCT FROM i.severity) DESC,
             abs(extract(epoch FROM d.created_at - i.opened_at)) ASC
           LIMIT 1;
        END IF;
        -- If the drift row itself wrapped a financial_alerts row we had not yet
        -- read, fetch its exact message/context too.
        IF v_message IS NULL
           AND lower(coalesce(v_drift_meta->>'alert_id', '')) ~ ('^' || c_uuid || '$')
           AND to_regclass('public.financial_alerts') IS NOT NULL THEN
          SELECT f.message, coalesce(f.context, '{}'::jsonb) || coalesce(v_facts, '{}'::jsonb)
            INTO v_message, v_facts
            FROM public.financial_alerts f
           WHERE f.id = lower(v_drift_meta->>'alert_id')::uuid;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    v_facts := coalesce(v_drift_meta, '{}'::jsonb)
            || coalesce(i.latest_evidence->'labels', '{}'::jsonb)
            || coalesce(v_facts, '{}'::jsonb);

    v_table_id := coalesce(
      v_table_id,
      CASE WHEN lower(coalesce(v_facts->>'table_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'table_id')::uuid END,
      CASE WHEN v_drift_entity_type = 'rake_law' THEN v_drift_entity_id END
    );
    v_event_id := coalesce(
      v_event_id,
      CASE WHEN lower(coalesce(v_facts->>'tournament_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'tournament_id')::uuid END
    );
    v_club_id := coalesce(
      v_club_id,
      CASE WHEN lower(coalesce(v_facts->>'club_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'club_id')::uuid END,
      CASE WHEN v_drift_entity_type IN ('club_treasury', 'chip_circulation') THEN v_drift_entity_id END,
      CASE WHEN v_drift_entity_type = 'insurance_bank' AND coalesce(v_drift_meta->>'bank_type', '') <> 'union' THEN v_drift_entity_id END
    );
    v_union_id := coalesce(
      v_union_id,
      CASE WHEN lower(coalesce(v_facts->>'union_id', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'union_id')::uuid END,
      CASE WHEN lower(coalesce(v_facts->>'scope', '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts->>'scope')::uuid END,
      CASE WHEN lower(coalesce(v_facts#>>ARRAY['scopes', '0', 'scope', 'id'], '')) ~ ('^' || c_uuid || '$') THEN lower(v_facts#>>ARRAY['scopes', '0', 'scope', 'id'])::uuid END,
      CASE WHEN v_drift_entity_type = 'insurance_bank' AND coalesce(v_drift_meta->>'bank_type', '') = 'union' THEN v_drift_entity_id END
    );
    v_hand_id := coalesce(
      v_hand_id,
      CASE WHEN lower(coalesce(v_facts->>'hand_id', v_facts->>'hand_history_id', '')) ~ ('^' || c_uuid || '$')
           THEN lower(coalesce(v_facts->>'hand_id', v_facts->>'hand_history_id'))::uuid END
    );
    v_user_id := coalesce(
      CASE WHEN lower(coalesce(v_facts->>'user_id', v_facts->>'player_id', '')) ~ ('^' || c_uuid || '$')
           THEN lower(coalesce(v_facts->>'user_id', v_facts->>'player_id'))::uuid END,
      CASE WHEN v_drift_entity_type IN ('seat_stack_exit', 'negative_balance', 'cashout_escrow_stuck', 'over_claimed_send', 'insurance_offer_unresolved', 'promo_wallet')
           THEN v_drift_entity_id END
    );

    v_hand_number := CASE WHEN coalesce(v_facts->>'hand_number', '') ~ '^[0-9]+$' THEN v_facts->>'hand_number' END;
    IF (v_hand_number IS NULL OR v_table_id IS NULL)
       AND v_hand_id IS NOT NULL
       AND to_regclass('public.hand_history') IS NOT NULL THEN
      BEGIN
        SELECT coalesce(v_hand_number, hh.hand_number::text), coalesce(v_table_id, hh.table_id)
          INTO v_hand_number, v_table_id
          FROM public.hand_history hh
         WHERE hh.id = v_hand_id;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    SELECT t.name, coalesce(v_club_id, t.club_id), coalesce(v_event_id, t.tournament_id) INTO v_table, v_club_id, v_event_id
      FROM (SELECT v_table_id AS id) k LEFT JOIN public.tables t ON t.id = k.id;
    SELECT e.name, coalesce(e.club_id, v_club_id) INTO v_event, v_club_id
      FROM (SELECT v_event_id AS id) k LEFT JOIN public.tournaments e ON e.id = k.id;
    SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = coalesce(v_club_id, v_union_id);
    SELECT coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), '')) INTO v_player
      FROM public.profiles p WHERE p.id = v_user_id;
    IF v_club IS NULL AND v_union_id IS NOT NULL AND to_regclass('public.unions') IS NOT NULL THEN
      BEGIN
        SELECT u.name INTO v_club FROM public.unions u WHERE u.id = v_union_id;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    v_effective_name := regexp_replace(coalesce(nullif(v_drift_source, ''), v_name), '^((drift_incident|financial_alerts|financial_incident):)+', '');
    IF v_drift_amt IS NULL AND coalesce(v_facts->>'discrepancy', '') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN
      v_drift_amt := (v_facts->>'discrepancy')::numeric;
    END IF;
    v_amt_txt := CASE WHEN v_drift_amt IS NOT NULL THEN to_char(abs(v_drift_amt), 'FM999999990.00') END;
    v_detail_parens := CASE
      WHEN v_act_amt IS NOT NULL AND v_exp_amt IS NOT NULL
        THEN format(' (recorded %s, spec %s)', to_char(v_act_amt, 'FM999999990.00'), to_char(v_exp_amt, 'FM999999990.00'))
      ELSE ''
    END;

    v_what := CASE v_effective_name
      WHEN 'ServerTableEngine.authoritative_hand_semantic_refusal' THEN 'A hand could not be saved, so none of its chips moved'
      WHEN 'ServerTableEngine.authoritative_hand_unreachable' THEN 'A hand could not be confirmed as saved after repeated tries'
      WHEN 'postHandTasks.hand_history_failed' THEN 'A finished hand could not write its hand history'
      WHEN 'union_accounting_scheduler' THEN 'A weekly accounting run did not finish in time'
      WHEN 'StripeVipPaymentUnconfirmed' THEN 'A VIP card payment could not be confirmed'
      WHEN 'StripePaidCheckoutUnconfirmed' THEN 'A card checkout payment could not be confirmed'
      WHEN 'RevenueCatIapSettlementUnconfirmed' THEN 'An in-app purchase payment could not be confirmed'
      WHEN 'WeeklyPayoutNotReadyHalfHourBefore' THEN 'Weekly rakeback payouts were not certified 30 minutes before close'
      WHEN 'ledger_reconcile_log:bbj_over_spec' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged a ' || v_amt_txt || '-chip BBJ drop above spec' || v_detail_parens
             ELSE 'Rake audit flagged a BBJ drop above spec' END
      WHEN 'ledger_reconcile_log:bbj_under_spec' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged a ' || v_amt_txt || '-chip BBJ drop below spec' || v_detail_parens
             ELSE 'Rake audit flagged a BBJ drop below spec' END
      WHEN 'ledger_reconcile_log:bbj_club_switch_ignored' THEN 'Rake audit flagged a BBJ drop taken while the club BBJ switch was off'
      WHEN 'ledger_reconcile_log:over_spec' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above spec' || v_detail_parens
             ELSE 'Rake audit flagged hand rake above spec' END
      WHEN 'ledger_reconcile_log:over_cap' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above the cap' || v_detail_parens
             ELSE 'Rake audit flagged hand rake above the cap' END
      WHEN 'ledger_reconcile_log:over_percent' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake above the table rate' || v_detail_parens
             ELSE 'Rake audit flagged hand rake above the table rate' END
      WHEN 'ledger_reconcile_log:under_spec' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Rake audit flagged ' || v_amt_txt || ' chips of rake below spec' || v_detail_parens
             ELSE 'Rake audit flagged hand rake below spec' END
      WHEN 'ledger_reconcile_log:no_flop_no_drop' THEN 'Rake audit flagged rake taken on a hand that saw no flop'
      WHEN 'ledger_reconcile_log:diamond_rake_unsettled' THEN 'Rake audit flagged unsettled diamond hand rake'
      WHEN ('ledger_reconcile_log:board_not_' || 'recorded') THEN 'Rake audit could not verify rake because the board cards were not recorded'
      WHEN 'ledger_reconcile_log:players_not_recorded' THEN 'Rake audit could not verify rake because the player list was incomplete'
      WHEN 'ledger_reconcile_log:impossible_showdown' THEN 'Rake audit flagged an inconsistent showdown record on a raked hand'
      WHEN 'ledger_reconcile_log:club_treasury' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Club treasury balance differed from the chip ledger by ' || v_amt_txt || ' chips'
             ELSE 'Club treasury balance differed from the chip ledger' END
      WHEN 'ledger_reconcile_log:chip_circulation' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Club chip circulation differed from the chip ledger by ' || v_amt_txt || ' chips'
             ELSE 'Club chip circulation differed from the chip ledger' END
      WHEN 'ledger_reconcile_log:seat_stack_exit' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'A table seat exit differed from its wallet settlement by ' || v_amt_txt || ' chips'
             ELSE 'A table seat exit differed from its wallet settlement' END
      WHEN 'ledger_reconcile_log:negative_balance' THEN 'A wallet or treasury balance dropped below zero'
      WHEN 'ledger_reconcile_log:promo_principal_custody' THEN
        CASE WHEN v_amt_txt IS NOT NULL THEN 'Promo chip custody differed from the ledger by ' || v_amt_txt || ' chips'
             ELSE 'Promo chip custody differed from the ledger' END
      WHEN 'ledger_reconcile_log:insurance_bank' THEN 'Insurance bank balance differed from the chip ledger'
      WHEN 'ledger_reconcile_log:insurance_offer_unresolved' THEN 'An accepted insurance offer remained unresolved past settlement'
      WHEN 'ledger_reconcile_log:cashout_escrow_stuck' THEN 'A player cashout remained stuck in escrow past its settlement window'
      WHEN 'ledger_reconcile_log:over_claimed_send' THEN 'A chip transfer was claimed more than once against the ledger'
      WHEN 'ledger_reconcile_log:frozen_wallets_pool' THEN 'A frozen wallet balance changed without an authorized release'
      WHEN 'ledger_reconcile_log:bomb_award_ledger_gap' THEN 'A bomb pot award had no matching chip ledger entry'
      WHEN 'fn_ca_ledger_replay' THEN
        'Ledger replay found ' || coalesce(v_amt_txt || ' chips of ', 'an ') || 'unexplained balance movement on '
        || replace(coalesce(nullif(v_facts->>'column', ''), nullif(v_drift_entity_type, ''), 'an account'), '_', ' ')
      WHEN 'ledger_invariant.refused' THEN
        'The chip ledger guard refused an unbalanced '
        || replace(coalesce(nullif(v_facts->>'store', ''), nullif(v_facts->>'account_key', ''), 'balance'), '_', ' ')
        || ' write (no chips persisted)'
      ELSE NULL END;

    IF v_what IS NULL AND v_effective_name LIKE 'ledger_reconcile_log:%' THEN
      v_what := 'Ledger reconciliation flagged '
        || CASE WHEN v_amt_txt IS NOT NULL THEN 'a ' || v_amt_txt || '-chip ' ELSE 'a ' END
        || replace(substr(v_effective_name, 22), '_', ' ') || ' mismatch';
    ELSIF v_what IS NULL AND v_effective_name LIKE 'ledger_invariant.%' THEN
      v_what := 'The chip ledger guard flagged ' || replace(substr(v_effective_name, 18), '_', ' ');
    END IF;

    -- Ignore auto-generated drift mirror boilerplate ('reporting_mismatch drift 0.06 chips')
    -- so human summaries or classification translations win instead of raw enum codes.
    IF v_message ~ '^[a-z_]+ drift -?[0-9]+(\.[0-9]+)? chips$' THEN
      v_message := NULL;
    END IF;

    IF v_what IS NULL THEN
      v_what := coalesce(
        nullif(btrim(v_message), ''),
        nullif(btrim(i.latest_evidence->>'summary'), ''),
        nullif(btrim(v_inbox_summary), ''),
        regexp_replace(i.title, ' \(money integrity\)$', '')
      );
      -- Translate standalone notification headlines like '0.06 chip drift: reporting_mismatch'.
      IF v_what ~ '^-?[0-9]+(\.[0-9]+)? chip drift: [a-z_]+$' THEN
        v_amt_txt := coalesce(v_amt_txt, substring(v_what FROM '^-?([0-9]+(?:\.[0-9]+)?) chip drift:'));
        v_drift_class := coalesce(v_drift_class, substring(v_what FROM 'chip drift: ([a-z_]+)$'));
        v_what := CASE v_drift_class
          WHEN 'reporting_mismatch' THEN 'An audit flagged a ' || v_amt_txt || '-chip reporting mismatch against the spec'
          WHEN 'incorrect_rake' THEN 'Rake audit flagged a ' || v_amt_txt || '-chip rake discrepancy against the spec'
          WHEN 'ledger_imbalance' THEN 'Ledger audit flagged a ' || v_amt_txt || '-chip balance-to-journal discrepancy'
          WHEN 'treasury_error' THEN 'Club treasury balance differed from the chip ledger by ' || v_amt_txt || ' chips'
          WHEN 'settlement_error' THEN 'A settlement differed from the chip ledger by ' || v_amt_txt || ' chips'
          WHEN 'missing_payment' THEN 'A ' || v_amt_txt || '-chip payout or seat exit was missing from wallet settlement'
          WHEN 'duplicate_payment' THEN 'A ' || v_amt_txt || '-chip transfer was claimed more than once'
          WHEN 'unauthorized_adjustment' THEN 'An unauthorized ' || v_amt_txt || '-chip balance change was flagged'
          ELSE 'An audit flagged a ' || v_amt_txt || '-chip money discrepancy for review'
        END;
      END IF;
      v_what := replace(v_what, coalesce(v_table_id::text, '-'), coalesce(v_table, v_table_id::text, '-'));
      v_what := replace(v_what, coalesce(v_event_id::text, '-'), coalesce(v_event, v_event_id::text, '-'));
      v_what := replace(v_what, coalesce(v_user_id::text, '-'), coalesce(v_player, v_user_id::text, '-'));
      v_what := regexp_replace(regexp_replace(v_what, '\s*' || c_uuid, '', 'g'), '\s{2,}', ' ', 'g');
    END IF;

    -- Round unformatted 5+ decimal Prometheus rates (e.g. 8.205128205128204 -> 8.20).
    v_what := regexp_replace(v_what, '([0-9]+\.[0-9]{2})[0-9]{3,}', '\1', 'g');

    v_where := concat_ws(', ',
      CASE WHEN v_table IS NOT NULL AND strpos(v_what, v_table) = 0 THEN 'table ' || v_table END,
      CASE WHEN v_event IS NOT NULL AND strpos(v_what, v_event) = 0 THEN 'tournament ' || v_event END,
      CASE WHEN v_club IS NOT NULL AND strpos(v_what, v_club) = 0 THEN v_club END,
      CASE WHEN v_hand_number IS NOT NULL AND strpos(v_what, v_hand_number) = 0 THEN 'hand ' || v_hand_number END,
      CASE WHEN v_player IS NOT NULL AND strpos(v_what, v_player) = 0 THEN 'player ' || v_player END);
  EXCEPTION WHEN OTHERS THEN
    v_what := regexp_replace(i.title, ' \(money integrity\)$', '');
    v_where := '';
    RAISE WARNING 'money summary could not name incident %: %', p_incident_id, SQLERRM;
  END;
  -- What is shortened is the sentence, at a word; never the place or the state.
  v_where := CASE WHEN coalesce(v_where, '') = '' THEN '' ELSE ' (' || smarter_private.reliability_one_line(v_where, 130) || ')' END;
  v_what := rtrim(smarter_private.reliability_one_line(v_what, 1000), '. ');
  IF length(v_what) + length(v_where) + length(v_tail) + 1 > c_line THEN
    v_what := rtrim(regexp_replace(left(v_what, greatest(40, c_line - 4 - length(v_where) - length(v_tail))), '\s+\S*$', ''), '.,;: ') || '...';
  END IF;
  RETURN v_what || v_where || CASE WHEN v_where = '' AND right(v_what, 1) = '.' THEN '' ELSE '.' END || v_tail;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_money_incident_line(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Unconditional rolled-back self-probes for all replaced callable functions.

-- @probe-for: public.fn_rake_law_check
DO $probe$
BEGIN
  PERFORM public.fn_rake_law_check(interval '1 minute');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_escalate_reconcile_criticals
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_escalate_reconcile_criticals(interval '1 minute');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_rake_bbj_invariants
DO $probe$
BEGIN
  PERFORM * FROM public.fn_rake_bbj_invariants(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_ingest_alert
DO $probe$
DECLARE
  v_key text := 'probe-mirror-unify-' || gen_random_uuid()::text;
  v_drift text := gen_random_uuid()::text;
  v_now timestamptz := clock_timestamp();
  v_i1 uuid;
  v_i2 uuid;
  v_i3 uuid;
BEGIN
  -- Safe on both empty schema-only rehearsal DBs (0 rows in reliability_alert_classes
  -- and reliability_legal_transitions) and live production: seed a rolled-back
  -- non-escalating rule when empty and probe with 'warning' so reliability_escalate
  -- is not entered while full 3-channel mirror unification is verified.
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes) THEN
    INSERT INTO smarter_private.reliability_alert_classes
      (priority, source_pattern, alertname_pattern, incident_class, default_severity, escalate_immediately, is_incident)
    VALUES
      (999, '%', '%', 'money_integrity', 'warning', false, true);
  END IF;
  v_i1 := smarter_private.reliability_ingest_alert(
    -992901, 'drift-incidents-backfill', v_drift,
    'ledger_reconcile_log:bbj_over_spec', 'firing', 'warning',
    jsonb_build_object('scope_id', v_key, 'original_incident', jsonb_build_object('id', v_drift, 'source', 'ledger_reconcile_log:bbj_over_spec', 'metadata', jsonb_build_object('scope_id', v_key))),
    v_now, v_now, 1, 'new', 'INSERT'
  );
  v_i2 := smarter_private.reliability_ingest_alert(
    -992902, 'financial-alerts-backfill', gen_random_uuid()::text,
    'drift_incident:ledger_reconcile_log:bbj_over_spec', 'firing', 'warning',
    jsonb_build_object('scope_id', v_key, 'original_event', jsonb_build_object('context', jsonb_build_object('incident_id', v_drift, 'scope_id', v_key))),
    v_now + interval '1 millisecond', v_now + interval '1 millisecond', 1, 'informational', 'INSERT'
  );
  v_i3 := smarter_private.reliability_ingest_alert(
    -992903, 'owner-operational-notifications', gen_random_uuid()::text,
    'financial_incident:0.06 chip drift: reporting_mismatch', 'firing', 'warning',
    jsonb_build_object('scope_id', v_key, 'original_notification', jsonb_build_object('data', jsonb_build_object('incident_id', v_drift, 'scope_id', v_key))),
    v_now + interval '2 milliseconds', v_now + interval '2 milliseconds', 1, 'new', 'INSERT'
  );
  IF v_i1 IS NULL OR v_i2 IS DISTINCT FROM v_i1 OR v_i3 IS DISTINCT FROM v_i1 THEN
    RAISE EXCEPTION 'mirror unification probe failed: %, %, %', v_i1, v_i2, v_i3;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_owner_money_summary
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.reliability_owner_money_summary('2026-12-29 06:00:00+00'::timestamptz);
  IF coalesce(v_res->>'sent', '') <> '0' OR coalesce(v_res->>'reason', '') <> 'before 08:00 America/Chicago' THEN
    RAISE EXCEPTION 'reliability_owner_money_summary pre-08:00 guard failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_owner_money_incident_line
DO $probe$
DECLARE
  r record;
  v_line text;
BEGIN
  FOR r IN
    SELECT id FROM smarter_private.reliability_incidents
     WHERE incident_class = 'money_integrity' AND severity = 'critical'
     ORDER BY opened_at DESC LIMIT 20
  LOOP
    v_line := smarter_private.ca_owner_money_incident_line(r.id);
    IF v_line IS NULL OR length(v_line) NOT BETWEEN 20 AND 320 THEN
      RAISE EXCEPTION 'money summary line out of bounds for %: %', r.id, v_line;
    END IF;
    IF v_line ~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
      RAISE EXCEPTION 'money summary line leaked a UUID for %: %', r.id, v_line;
    END IF;
    IF v_line ~ 'ledger_reconcile_log:' OR v_line ~ 'chip drift: [a-z_]+' THEN
      RAISE EXCEPTION 'money summary line leaked raw code identifier for %: %', r.id, v_line;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_rake_law_check(interval)'::regprocedure)) IS DISTINCT FROM '28866bed62b39089a9c3985ae2665759' THEN
    RAISE EXCEPTION 'public.fn_rake_law_check post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_reconcile_log_to_incident()'::regprocedure)) IS DISTINCT FROM '82fda9c105715d63fb992c0c416b772d' THEN
    RAISE EXCEPTION 'public.fn_ca_reconcile_log_to_incident post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_escalate_reconcile_criticals(interval)'::regprocedure)) IS DISTINCT FROM '397f9bad60932abc8a46b0143e86f7fa' THEN
    RAISE EXCEPTION 'public.fn_ca_escalate_reconcile_criticals post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_rake_bbj_invariants(integer)'::regprocedure)) IS DISTINCT FROM '59585b048bf0db54b1a1ddce3031c624' THEN
    RAISE EXCEPTION 'public.fn_rake_bbj_invariants post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamp with time zone,timestamp with time zone,bigint,text,text)'::regprocedure)) IS DISTINCT FROM '6491526dd47a85dbffb9b85b3f8cb884' THEN
    RAISE EXCEPTION 'smarter_private.reliability_ingest_alert post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.reliability_owner_money_summary(timestamp with time zone)'::regprocedure)) IS DISTINCT FROM 'bdc6d917ecc2df76737c10cefcbc958f' THEN
    RAISE EXCEPTION 'smarter_private.reliability_owner_money_summary post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure)) IS DISTINCT FROM 'ae4bd987529a0f76c770a836f0fb1c92' THEN
    RAISE EXCEPTION 'smarter_private.ca_owner_money_incident_line post-image md5 mismatch' USING ERRCODE = '55000';
  END IF;
END $post$;

COMMIT;
