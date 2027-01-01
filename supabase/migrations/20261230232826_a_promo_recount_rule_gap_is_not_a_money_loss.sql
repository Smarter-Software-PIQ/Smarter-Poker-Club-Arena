-- 20261230232826_a_promo_recount_rule_gap_is_not_a_money_loss.sql
--
-- A PROMO RECOUNT THAT ONLY DISAGREES WITH A RULE IS NOT A MONEY LOSS.
--
-- WHAT WAS WRONG. On 2026-12-30 the promo unlock recount filed six criticals,
-- 73.36 chips, as ledger imbalances. All six were false: its own rule was one
-- change behind the unlock code (20261230055000, repaired by 20261230064342).
-- The recount had no way to tell its rule being behind from chips unlocked on
-- fees nobody paid. The burn-in gate then showed them with the real criticals.
--
-- WHAT THIS CHANGES.
--  1. The recount still counts by itself from the raw tables, and that count
--     alone decides something is wrong. Only then does it compare each charge
--     with the unlock code's reading. If every fee is on a raw record, once, it
--     files a warning (promo_job:unlock_recount_rule, reporting mismatch) that
--     names the charges. Anything else, or a comparison that cannot be made, is
--     the same critical as before.
--  2. The gate reports how many criticals in its window are proven false by the
--     installed correction of the check that raised them. It still fails on them.
--
-- MEASURED on production 2026-12-30, read only: the comparison, given the rule of
-- that morning, finds exactly 7.44, 11.20, 3.84, 18.72, 17.44 and 14.72 on 9, 6,
-- 9, 9, 11 and 9 charges, with nothing unlocked on a fee without a record.
--
-- No balance, grant, receipt amount, job or table is changed.
--
-- @replaces-md5: public.fn_ca_promo_recount_unlocks(integer)=db5e0802f0f8280bd9c73842fdc1d3de
-- @replaces-md5: public.fn_ca_midway_burnin_gate(integer)=c9830fe7e0502ee455c2c332cfde47fa
-- @live-proof: position('promo_job:unlock_recount_rule' in pg_get_functiondef('public.fn_ca_promo_recount_unlocks(integer)'::regprocedure)) > 0 AND position('c_proven_false' in pg_get_functiondef('public.fn_ca_midway_burnin_gate(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_recount_unlocks(p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_fees numeric;
  v_spent numeric;
  v_short numeric;
  v_checked integer := 0;
  v_bad integer := 0;
  v_incident uuid;
  v_payer numeric;
  v_unproven numeric;
  v_gap numeric;
  v_charges jsonb;
  v_error text;
  v_rule_only boolean;
  v_disagreed integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  FOR r IN
    SELECT g.club_id, g.user_id, u.pool_from, max(u.unlocked_at) AS last_at, max(u.pool_fees) AS claimed
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE u.recounted_at IS NULL AND u.pool_from IS NOT NULL
     GROUP BY g.club_id, g.user_id, u.pool_from
     ORDER BY min(u.unlocked_at)
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 200), 500))
  LOOP
    -- The raw fee tables, before any refund, so a refund made after an unlock is
    -- not called a wrong unlock. A hand's clock may trail its posting by a moment.
    SELECT COALESCE((SELECT sum(a.rake_amount) FROM public.rake_attributions a
                      WHERE a.player_id = r.user_id AND a.club_id = r.club_id
                        AND a.created_at >= r.pool_from - interval '2 seconds'
                        AND a.created_at <= r.last_at + interval '1 minute'), 0)
         + COALESCE((SELECT sum(f.rake_credit) FROM public.accounting_tournament_fee_sources f
                      WHERE f.club_id = r.club_id AND f.player_id = r.user_id
                        AND f.charged_at >= r.pool_from - interval '2 seconds' AND f.charged_at <= r.last_at
                        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts c
                                         WHERE c.charge_ledger_id = f.source_charge_ledger_id AND c.gross_fee > 0)
                        AND EXISTS (SELECT 1 FROM public.tournaments t
                                     WHERE t.id = f.tournament_id AND t.started_at IS NOT NULL)), 0)
         + COALESCE((SELECT sum(c.gross_fee) FROM public.ca_promo_event_fee_consumption_receipts c
                      WHERE c.club_id = r.club_id AND c.player_id = r.user_id
                        AND c.earned_at >= r.pool_from - interval '2 seconds' AND c.earned_at <= r.last_at
                        AND EXISTS (SELECT 1 FROM public.tournament_refund_entitlements e
                                      JOIN public.tournaments t ON t.id = e.tournament_id
                                     WHERE e.id = c.entitlement_id AND t.started_at IS NOT NULL)), 0)
      INTO v_fees;
    SELECT COALESCE(sum(u.fees_spent), 0) INTO v_spent
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_unlock_receipts u ON u.grant_id = g.id
     WHERE g.club_id = r.club_id AND g.user_id = r.user_id
       AND u.unlocked_at >= r.pool_from AND u.unlocked_at <= r.last_at;

    v_short := GREATEST(v_spent, r.claimed) - v_fees;
    v_rule_only := false;
    IF v_short > 0.01 THEN
      /* A RULE THAT DISAGREES IS NOT CHIPS THAT ARE MISSING (2026-12-30).
         The count above stays the audit's own and decides that something is
         wrong. Only then is it compared, charge by charge, with what the unlock
         code itself read. Four things must all hold before the difference is
         called this check's own rule; if any fails or cannot be read, it is
         filed as a shortage exactly as before:
           the unlock spent no more than it claimed;
           the unlock code's own reading still adds up to the claim;
           every fee in that reading is on a raw record, once per charge, for
             no more than the record holds, in an event that started;
           the named charges account for the whole difference. */
      v_payer := NULL; v_unproven := NULL; v_gap := NULL; v_charges := NULL; v_error := NULL;
      BEGIN
        WITH paid AS MATERIALIZED (
          SELECT e.earned_at AS at, sum(e.fee_credit) AS credit
            FROM public.fn_ca_promo_fee_events(r.club_id, r.user_id, r.pool_from, r.last_at) e
           GROUP BY e.earned_at
        ), sources AS (
          -- One charge has one source; a second one never adds evidence.
          SELECT DISTINCT ON (f.source_charge_ledger_id) f.*
            FROM public.accounting_tournament_fee_sources f
           WHERE f.club_id = r.club_id AND f.player_id = r.user_id
             AND f.charged_at >= r.pool_from - interval '1 day' AND f.charged_at <= r.last_at
           ORDER BY f.source_charge_ledger_id, f.rake_credit DESC
        ), receipts AS (
          SELECT c.* FROM public.ca_promo_event_fee_consumption_receipts c
           WHERE c.club_id = r.club_id AND c.player_id = r.user_id
             AND c.earned_at >= r.pool_from - interval '1 day' AND c.earned_at <= r.last_at
        ), charges AS MATERIALIZED (
          SELECT 'cash_hand' AS kind, a.hand_id AS ref, k.at AS at_a, k.at AS at_b, a.rake_amount AS evidence,
                 CASE WHEN a.created_at >= r.pool_from - interval '2 seconds'
                       AND a.created_at <= r.last_at + interval '1 minute' THEN a.rake_amount ELSE 0 END AS counted
            FROM public.rake_attributions a
            LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id = a.hand_id
            LEFT JOIN LATERAL (SELECT o.committed_at FROM public.hand_atomic_commits o
                                WHERE h.hand_id IS NULL AND o.hand_id = a.hand_id LIMIT 1) o ON true
           CROSS JOIN LATERAL (SELECT COALESCE(h.accepted_at,
                                CASE WHEN isfinite(o.committed_at) THEN o.committed_at END, a.created_at) AS at) k
           WHERE a.player_id = r.user_id AND a.club_id = r.club_id
             AND a.created_at >= r.pool_from - interval '1 day' AND a.created_at <= r.last_at + interval '1 day'
          UNION ALL
          -- A tournament charge is one fee, whichever of its two records carries it.
          SELECT 'tournament_charge', COALESCE(f.source_charge_ledger_id, c.charge_ledger_id),
                 COALESCE(f.charged_at, c.earned_at), COALESCE(c.earned_at, f.charged_at),
                 GREATEST(COALESCE(f.rake_credit, 0), COALESCE(c.gross_fee, 0)),
                 CASE WHEN f.charged_at >= r.pool_from - interval '2 seconds' AND f.charged_at <= r.last_at
                       AND NOT COALESCE(c.gross_fee > 0, false) THEN f.rake_credit ELSE 0 END
                 + CASE WHEN c.earned_at >= r.pool_from - interval '2 seconds' AND c.earned_at <= r.last_at
                        THEN c.gross_fee ELSE 0 END
            FROM sources f
            FULL JOIN receipts c ON c.charge_ledger_id = f.source_charge_ledger_id
            LEFT JOIN public.tournament_refund_entitlements e ON e.id = c.entitlement_id
            JOIN public.tournaments t ON t.id = COALESCE(f.tournament_id, e.tournament_id) AND t.started_at IS NOT NULL
        ), judged AS MATERIALIZED (
          SELECT g.*, COALESCE(a.credit, 0)
                 + CASE WHEN g.at_b <> g.at_a THEN COALESCE(b.credit, 0) ELSE 0 END AS credited
            FROM (SELECT at_a, at_b, sum(evidence) AS evidence, sum(counted) AS counted,
                         jsonb_agg(jsonb_build_object('kind', kind, 'id', ref, 'fee', evidence)) AS charges
                    FROM charges GROUP BY at_a, at_b) g
            LEFT JOIN paid a ON a.at = g.at_a
            LEFT JOIN paid b ON b.at = g.at_b
        )
        SELECT (SELECT COALESCE(sum(p.credit), 0) FROM paid p),
               (SELECT COALESCE(sum(GREATEST(0, j.credited - j.evidence)), 0) FROM judged j)
                 + (SELECT COALESCE(sum(abs(p.credit)), 0) FROM paid p
                     WHERE NOT EXISTS (SELECT 1 FROM judged j WHERE p.at IN (j.at_a, j.at_b))),
               (SELECT COALESCE(sum(j.credited - j.counted), 0) FROM judged j),
               (SELECT jsonb_agg(jsonb_build_object('at', j.at_a, 'unlock_credited', j.credited,
                         'audit_counted', j.counted, 'charges', j.charges) ORDER BY j.at_a)
                  FROM judged j WHERE j.credited <> j.counted)
          INTO v_payer, v_unproven, v_gap, v_charges;
        v_rule_only := COALESCE(v_spent <= r.claimed + 0.01
          AND v_payer >= r.claimed - 0.01
          AND v_unproven <= 0.01
          AND abs(v_gap - (v_payer - v_fees)) <= 0.01
          AND v_charges IS NOT NULL, false);
      EXCEPTION WHEN OTHERS THEN
        v_rule_only := false;
        v_error := left(SQLERRM, 200);
      END;
    END IF;
    IF v_rule_only THEN
      v_disagreed := v_disagreed + 1;
      v_incident := public.fn_ca_raise_drift_incident(
        p_source => 'promo_job:unlock_recount_rule', p_classification => 'reporting_mismatch', p_severity => 'warning',
        p_dedupe_key => 'promo-unlock-recount-rule:' || r.club_id || ':' || r.user_id,
        p_discrepancy => round(v_short, 2), p_expected => round(v_fees, 2), p_actual => round(r.claimed, 2),
        p_layer => 'reporting', p_entity_type => 'player', p_entity_id => r.user_id,
        p_suspected_cause => 'The promo recount and the unlock code count a fee differently. Every fee behind this unlock is on a raw record, so no chips are missing. The recount rule needs correcting.',
        p_metadata => jsonb_build_object('user_id', r.user_id, 'player_club', r.club_id, 'pool_from', r.pool_from,
          'last_unlock', r.last_at, 'raw_fees', v_fees, 'fees_spent', v_spent, 'fees_claimed', r.claimed,
          'unlock_reading', v_payer, 'fees_without_a_record', v_unproven, 'charges_counted_differently', v_charges));
      IF v_incident IS NULL THEN
        RAISE EXCEPTION 'promo_unlock_disagreement_not_filed: % differs by %', r.user_id, round(v_short, 2);
      END IF;
    ELSIF v_short > 0.01 THEN
      v_bad := v_bad + 1;
      -- The club goes in under its own name: with p_club_id set, the store keeps
      -- only the union's clubs, and a shortfall is heard whatever the club.
      v_incident := public.fn_ca_raise_drift_incident(
        p_source => 'promo_job:unlock_recount', p_classification => 'ledger_imbalance', p_severity => 'critical',
        p_dedupe_key => 'promo-unlock-recount:' || r.club_id || ':' || r.user_id,
        p_discrepancy => round(v_short, 2), p_expected => round(v_fees, 2),
        p_actual => round(GREATEST(v_spent, r.claimed), 2),
        p_layer => 'ledger', p_entity_type => 'player', p_entity_id => r.user_id,
        p_suspected_cause => 'Promo chips were unlocked for more fees than the raw fee tables hold.',
        p_metadata => jsonb_build_object('user_id', r.user_id, 'player_club', r.club_id, 'pool_from', r.pool_from,
          'last_unlock', r.last_at, 'raw_fees', v_fees, 'fees_spent', v_spent, 'fees_claimed', r.claimed,
          'unlock_reading', v_payer, 'fees_without_a_record', v_unproven, 'comparison_error', v_error));
      IF v_incident IS NULL THEN
        -- The store answers NULL when it could not file. Never mark that counted:
        -- the audit reports the failed step and the next hour counts it again.
        RAISE EXCEPTION 'promo_unlock_shortfall_not_filed: % short by %', r.user_id, round(v_short, 2);
      END IF;
    END IF;
    UPDATE public.ca_promo_unlock_receipts u
       SET recounted_at = clock_timestamp(), recounted_fees = v_fees
      FROM public.ca_promo_play_through_grants g
     WHERE g.id = u.grant_id AND g.club_id = r.club_id AND g.user_id = r.user_id
       AND u.pool_from = r.pool_from AND u.recounted_at IS NULL AND u.unlocked_at <= r.last_at;
    v_checked := v_checked + 1;
  END LOOP;
  RETURN jsonb_build_object('checked', v_checked, 'short', v_bad)
    || CASE WHEN v_disagreed > 0 THEN jsonb_build_object('rule_disagreements', v_disagreed) ELSE '{}'::jsonb END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_midway_burnin_gate(p_hours integer DEFAULT 24)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET work_mem TO '64MB'
AS $function$
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(p_hours, 1));
  c_open_criticals integer; c_new_criticals integer; c_unresolved_unknown integer;
  c_proven_false integer;
  c_suspense_rows integer; c_suspense_chips numeric;
  c_write_failures integer; c_mint_incidents integer;
  c_failed_settlements integer; c_stuck_settlements integer;
  v_chain record; c_guards_missing integer; c_rpc_drift integer;
  v_supply record; v_checks jsonb; v_pass boolean;
  v_settled_by timestamptz; v_open_before bigint;
  v_horizon timestamptz; v_before timestamptz; v_prev jsonb; v_proof jsonb;
  v_open uuid[] := '{}';
BEGIN
  SELECT count(*) FILTER (WHERE status <> 'resolved' AND severity = 'critical'),
         count(*) FILTER (WHERE severity = 'critical' AND detected_at > v_since),
         count(*) FILTER (WHERE status <> 'resolved' AND classification = 'unknown' AND severity <> 'info')
    INTO c_open_criticals, c_new_criticals, c_unresolved_unknown
    FROM public.ca_drift_incidents;

  /* PROVEN FALSE ALARMS ARE SHOWN APART, AND STILL FAIL THE GATE (2026-12-30).
     The recorded fields alone do not prove an alarm false: incident
     ledger_invariant.refused of 2026-11-09 has the same three and was a real
     defect. So an alarm is counted false only when the check that raised it is
     named here with the money code it reads, and the installed migration on
     record corrected that check and left that money code alone, nothing needed
     repair, and the closure was a re-measurement. Everything else is a
     critical. This number is for the reader; the pass rule below ignores it. */
  SELECT count(*) INTO c_proven_false
    FROM public.ca_drift_incidents i
    JOIN (VALUES ('promo_job:unlock_recount', 'fn_ca_promo_recount_unlocks', 'fn_ca_promo_fee_events'))
         AS k(source, check_fn, money_fn) ON k.source = i.source
   WHERE i.severity = 'critical' AND i.detected_at > v_since
     AND i.status = 'resolved'
     AND i.closure_basis = 'verified_remeasured'
     AND i.auto_repair_status = 'not_applicable'
     AND NULLIF(btrim(i.root_cause), '') IS NOT NULL
     AND EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m
                  WHERE m.version = substring(i.correction_ref from '^migration ([0-9]{14})')
                    AND strpos(array_to_string(m.statements, E'\n'), 'FUNCTION public.' || k.check_fn || '(') > 0
                    AND strpos(array_to_string(m.statements, E'\n'), 'FUNCTION public.' || k.money_fn || '(') = 0);

  SELECT count(*), COALESCE(sum(CASE WHEN to_type = 'settlement_suspense' THEN amount ELSE -amount END),0) INTO c_suspense_rows, c_suspense_chips
    FROM public.chip_ledger
   WHERE (from_type='settlement_suspense' OR to_type='settlement_suspense')
     AND created_at > GREATEST(v_since, '2026-08-31 19:01:00+00'::timestamptz);

  SELECT count(*) INTO c_write_failures FROM public.ca_ledger_write_failures WHERE occurred_at > v_since;

  SELECT count(*) INTO c_mint_incidents FROM public.ca_drift_incidents
   WHERE dedupe_key LIKE 'tourney-cashout-blocked:%' AND detected_at > v_since AND status <> 'resolved';

  /* THE GATE COUNTS SETTLEMENTS WITHOUT READING THE TABLE (2026-10-11).
     The FILTER below reads the heap of every row updated in the window
     (about 1.2 million in 24 h, 47 s; the cron timed out 8 of 24 runs). Both
     counts only ever count NON-final rows. One statement, so one snapshot:
     rows updated in (since, now - 10 min] minus the 'final' rows in the same
     range, two index-only scans (idx_ca_settlements_updated_at and the partial
     idx_ca_settlements_final_updated_at). When that is 0, no row old enough
     to be stuck is non-final, so stuck is exactly 0 and failed is exactly the
     failed rows updated in the last 10 minutes. Otherwise the original exact
     query runs. */
  /* THE GATE READS ONLY THE NEW HOUR (2026-10-12). The two counts above
     were index-only in name only: the pages of the last day are rarely
     all-visible (pruned pages are refilled) and each settlement transition
     leaves a dead entry in idx_ca_settlements_updated_at, so one hour cost
     278,829 heap fetches and the cron crept back to 74 s of its 120 s.
     'final' is terminal and every other transition stamps updated_at :=
     now(), so the non-final rows of a range read with no writer still open
     inside it can only shrink. Each run stores them as a proof (from,
     before, open ids) in its ca_gate_runs row; the next run re-reads the
     open ids by primary key and only the rows dated since. The proof ends at
     the horizon: 10 minutes ago, or the start of the oldest open client
     transaction if earlier. fn_ca_burnin_gate_tick reads pg_stat_activity
     before this snapshot and the reading is held for the transaction, so
     nothing can commit between the two. No usable proof means the whole
     window is read once. Failed and stuck keep their exact meaning. */
  v_settled_by := now() - interval '10 minutes';
  v_horizon := LEAST(v_settled_by,
                     COALESCE((SELECT min(a.xact_start)
                                 FROM pg_catalog.pg_stat_activity a
                                WHERE a.backend_type = 'client backend'
                                  AND a.pid <> pg_backend_pid()
                                  AND a.xact_start IS NOT NULL),
                              'infinity'::timestamptz));
  SELECT r.result->'checks'->'no_failed_or_stuck_settlements'->'proof'
    INTO v_prev
    FROM public.ca_gate_runs r
   ORDER BY r.run_at DESC
   LIMIT 1;
  v_before := (v_prev->>'before')::timestamptz;
  IF v_prev IS NULL OR jsonb_typeof(v_prev->'open') IS DISTINCT FROM 'array'
     OR (v_prev->>'from')::timestamptz IS NULL
     OR (v_prev->>'from')::timestamptz > v_since
     OR v_before IS NULL OR v_before <= v_since OR v_before > now() THEN
    v_before := v_since;
    v_open := '{}';
  ELSE
    SELECT COALESCE(array_agg(s.id), '{}') INTO v_open
      FROM public.ca_settlements s
     WHERE s.id IN (SELECT o.v::uuid FROM jsonb_array_elements_text(v_prev->'open') AS o(v))
       AND s.state <> 'final'
       AND s.updated_at > v_since AND s.updated_at < v_before;
  END IF;

  IF v_horizon > v_before THEN
    SELECT (SELECT count(*) FROM public.ca_settlements
             WHERE updated_at >= v_before AND updated_at > v_since AND updated_at < v_horizon)
         - (SELECT count(*) FROM public.ca_settlements
             WHERE state = 'final'
               AND updated_at >= v_before AND updated_at > v_since AND updated_at < v_horizon)
      INTO v_open_before;
    IF v_open_before <> 0 THEN
      SELECT v_open || COALESCE(array_agg(s.id), '{}') INTO v_open
        FROM public.ca_settlements s
       WHERE s.updated_at >= v_before AND s.updated_at > v_since AND s.updated_at < v_horizon
         AND s.state <> 'final';
    END IF;
    v_before := v_horizon;
  END IF;

  SELECT count(*) FILTER (WHERE s.state = 'failed'),
         count(*) FILTER (WHERE s.state NOT IN ('final','failed') AND s.updated_at < now() - interval '10 minutes')
    INTO c_failed_settlements, c_stuck_settlements
    FROM public.ca_settlements s
   WHERE s.id = ANY (v_open) AND s.updated_at > v_since AND s.updated_at < v_before;
  SELECT c_failed_settlements + count(*) FILTER (WHERE s.state = 'failed'),
         c_stuck_settlements + count(*) FILTER (WHERE s.state NOT IN ('final','failed') AND s.updated_at < now() - interval '10 minutes')
    INTO c_failed_settlements, c_stuck_settlements
    FROM public.ca_settlements s
   WHERE s.updated_at >= v_before AND s.updated_at > v_since;

  IF cardinality(v_open) <= 1000 THEN
    v_proof := jsonb_build_object('from', v_since, 'before', v_before, 'open', to_jsonb(v_open));
  END IF;

  SELECT * INTO v_chain FROM public.fn_ca_verify_ledger_chain(50000);

  SELECT count(*) INTO c_guards_missing FROM (
    SELECT g.id FROM public.ca_guard_inventory g WHERE g.active
    EXCEPT SELECT g2.id FROM public.ca_guard_inventory g2 WHERE g2.active AND (
      (g2.kind='trigger'     AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname=g2.object_a AND NOT t.tgisinternal)) OR
      (g2.kind='cron'        AND EXISTS (SELECT 1 FROM cron.job j WHERE j.jobname=g2.object_a AND j.active)) OR
      (g2.kind='function'    AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=g2.object_a)) OR
      (g2.kind NOT IN ('trigger','cron','function'))
    )) miss;

  SELECT count(*) INTO c_rpc_drift FROM public.fn_ca_money_rpc_drift();

  SELECT s.unexplained, s.taken_at INTO v_supply
    FROM public.ca_supply_snapshots s ORDER BY s.taken_at DESC LIMIT 1;

  v_checks := jsonb_build_object(
    'no_open_critical_incidents',        jsonb_build_object('pass', c_open_criticals = 0, 'value', c_open_criticals),
    'no_new_criticals_in_window',        jsonb_build_object('pass', c_new_criticals = 0, 'value', c_new_criticals, 'proven_false', c_proven_false),
    'no_unresolved_unknowns',            jsonb_build_object('pass', c_unresolved_unknown = 0, 'value', c_unresolved_unknown),
    'zero_suspense_flow',                jsonb_build_object('pass', round(c_suspense_chips,2) = 0, 'rows', c_suspense_rows, 'chips', round(c_suspense_chips,2)),
    'zero_ledger_write_failures',        jsonb_build_object('pass', c_write_failures = 0, 'value', c_write_failures),
    'zero_blocked_tournament_mints',     jsonb_build_object('pass', c_mint_incidents = 0, 'value', c_mint_incidents),
    'no_failed_or_stuck_settlements',    jsonb_build_object('pass', c_failed_settlements = 0 AND c_stuck_settlements = 0, 'failed', c_failed_settlements, 'stuck', c_stuck_settlements, 'proof', v_proof),
    'ledger_chain_clean',                jsonb_build_object('pass', COALESCE(v_chain.checked > 0 AND v_chain.breaks = 0, false), 'checked', COALESCE(v_chain.checked,0), 'breaks', COALESCE(v_chain.breaks,0)),
    'all_structural_guards_present',     jsonb_build_object('pass', c_guards_missing = 0, 'missing', c_guards_missing),
    'no_unregistered_money_rpcs',        jsonb_build_object('pass', c_rpc_drift = 0, 'value', c_rpc_drift),
    'last_supply_snapshot_explained',    jsonb_build_object('pass', COALESCE(v_supply.taken_at BETWEEN now() - interval '2 hours' AND now() AND abs(v_supply.unexplained) <= 100, false), 'unexplained', round(v_supply.unexplained,2), 'taken_at', v_supply.taken_at),
    'play_chip_conservation_clean',      (SELECT jsonb_build_object(
         'pass', COALESCE(bool_and(COALESCE((fa.context->>'minted_games')::int,0) = 0
                              AND COALESCE((fa.context->>'destroyed_games')::int,0) = 0), true),
         'alerts_in_window', count(*))
       FROM public.financial_alerts fa
      WHERE fa.source IN ('fn_tournament_chip_conservation_check', 'fn_spin_chip_conservation_check')
        AND fa.created_at > v_since)
  );

  SELECT count(*) = 12 AND bool_and(COALESCE((v->'pass')::boolean,false)) INTO v_pass FROM jsonb_each(v_checks) AS e(k, v);

  RETURN jsonb_build_object(
    'gate', CASE WHEN v_pass THEN 'PASS - hardened accounting proven for this window' ELSE 'FAIL - do not restart Midway/Shark/JAQK yet' END,
    'pass', v_pass, 'window_hours', p_hours, 'since', v_since, 'checked_at', now(),
    'checks', v_checks);
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_midway_burnin_gate(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_burnin_gate(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_recount_unlocks
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_recount_unlocks(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_midway_burnin_gate Production chain and settlement verification exceeds the installation time budget. tests/unit/financialIntegrityEvidence.pg.test.ts executes it.
DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_midway_burnin_gate', 'migration 20261230232826_a_promo_recount_rule_gap_is_not_a_money_loss');
END $declare$;
COMMIT;
