-- EVERY PROMO UNLOCK IS COUNTED AGAIN FROM THE RAW FEES.
--
-- An unlock is refused when its fees were already spent, but the figure it is
-- checked against comes from the same code that asks for the unlock. If that code
-- ever counts a fee twice again, as it did until 2026-12-24, the receipt agrees
-- with the mistake and nobody hears about it. Dan approved a second count that
-- night ("recalculate every unlock from the raw fees and alert you").
--
-- A receipt could not be checked afterwards because it never said from when its
-- fees were counted. It now does, whoever writes it. The hourly promo audit then
-- adds up the same period straight from the fee tables, sharing no code with the
-- unlock, and raises one critical incident per account that comes up short.
--
-- Measured on production 2026-12-25 00:00 Chicago with this same reading: 426
-- accounts with unlocks, none short, the median difference 0.00.
--
-- The audit's two leak alerts now also name the alert team they go to, as every
-- other sender does.
--
-- It moves no chips and locks no member, promo or wallet row.
-- LOCKS: ca_promo_unlock_receipts alone, for one nullable-column change, one
-- index on about 1,300 rows and one trigger.
--
-- @replaces-md5: public.fn_ca_promo_run_scheduled_leak_audit(integer)=b8b9e6fbd12509cf2a1074bd01eca161
-- @live-proof: position('UNLOCK_RECOUNT_20261225' in pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ca_promo_unlock_receipts
  ADD COLUMN IF NOT EXISTS pool_from timestamptz,
  ADD COLUMN IF NOT EXISTS recounted_at timestamptz,
  ADD COLUMN IF NOT EXISTS recounted_fees numeric;
COMMENT ON COLUMN public.ca_promo_unlock_receipts.pool_from IS
  'From when the fees behind this unlock were counted. Empty on unlocks before 2026-12-25, which were counted again by hand that night.';
COMMENT ON COLUMN public.ca_promo_unlock_receipts.recounted_fees IS
  'What fn_ca_promo_recount_unlocks found in the raw fee tables for that period.';
-- @nullable: ca_promo_unlock_receipts.pool_from
CREATE INDEX IF NOT EXISTS ca_promo_unlock_receipts_to_recount
  ON public.ca_promo_unlock_receipts (unlocked_at)
  WHERE recounted_at IS NULL AND pool_from IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_says_since_when()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Never the writer's own word for it.
  SELECT COALESCE(public.fn_ca_promo_pool_start(g.club_id, g.user_id), g.granted_at) INTO NEW.pool_from
    FROM public.ca_promo_play_through_grants g WHERE g.id = NEW.grant_id;
  NEW.recounted_at := NULL;
  NEW.recounted_fees := NULL;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS ca_promo_unlock_says_since_when ON public.ca_promo_unlock_receipts;
CREATE TRIGGER ca_promo_unlock_says_since_when BEFORE INSERT ON public.ca_promo_unlock_receipts
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_unlock_says_since_when();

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
                                         WHERE c.charge_ledger_id = f.source_charge_ledger_id)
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
    IF v_short > 0.01 THEN
      v_bad := v_bad + 1;
      PERFORM public.fn_ca_raise_drift_incident(
        p_source => 'promo_job:unlock_recount', p_classification => 'ledger_imbalance', p_severity => 'critical',
        p_dedupe_key => 'promo-unlock-recount:' || r.club_id || ':' || r.user_id,
        p_discrepancy => round(v_short, 2), p_expected => round(v_fees, 2),
        p_actual => round(GREATEST(v_spent, r.claimed), 2),
        p_layer => 'promo', p_entity_type => 'player', p_entity_id => r.user_id, p_club_id => r.club_id,
        p_suspected_cause => 'Promo chips were unlocked for more fees than the raw fee tables hold.',
        p_metadata => jsonb_build_object('user_id', r.user_id, 'club_id', r.club_id, 'pool_from', r.pool_from,
          'last_unlock', r.last_at, 'raw_fees', v_fees, 'fees_spent', v_spent, 'fees_claimed', r.claimed));
    END IF;
    UPDATE public.ca_promo_unlock_receipts u
       SET recounted_at = clock_timestamp(), recounted_fees = v_fees
      FROM public.ca_promo_play_through_grants g
     WHERE g.id = u.grant_id AND g.club_id = r.club_id AND g.user_id = r.user_id
       AND u.pool_from = r.pool_from AND u.recounted_at IS NULL AND u.unlocked_at <= r.last_at;
    v_checked := v_checked + 1;
  END LOOP;
  RETURN jsonb_build_object('checked', v_checked, 'short', v_bad);
END;
$function$;
COMMENT ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) IS
  'Counts the fees behind every promo unlock a second time, straight from the raw fee tables, and raises a critical incident for an account that comes up short. Runs in the hourly promo audit.';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(p_lookback_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  -- PROMO_LEAK_ALERT_AUTORESOLVE_20261222
  v_hours       integer := GREATEST(1, LEAST(COALESCE(p_lookback_hours, 2), 168));
  v_since       timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_report      jsonb;
  v_count       integer := 0;
  v_total       numeric := 0;
  v_sample      jsonb := '[]'::jsonb;
  v_run_id      uuid;
  v_status      text;
  v_owner_id    uuid;
  v_recount     jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-scheduled-leak-audit', 0)) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'already_running');
  END IF;

  -- UNLOCK_RECOUNT_20261225: every unlock is counted again from the raw fees.
  BEGIN
    v_recount := public.fn_ca_promo_recount_unlocks(200);
  EXCEPTION WHEN OTHERS THEN
    v_recount := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('unlock_recount', SQLSTATE, SQLERRM);
  END;

  v_report := public.fn_ca_promo_untracked_leak_check(v_since);
  v_count := COALESCE((v_report ->> 'leak_count')::integer, 0);
  v_sample := COALESCE(v_report -> 'leaks', '[]'::jsonb);

  SELECT COALESCE(SUM(COALESCE((elem ->> 'amount')::numeric, 0)), 0)::numeric
    INTO v_total
    FROM jsonb_array_elements(v_sample) elem;

  v_status := CASE WHEN v_count > 0 THEN 'alert' ELSE 'ok' END;

  INSERT INTO public.ca_promo_leak_audit_runs (
    window_since, leak_count, total_leak_amount, status, sample
  ) VALUES (
    v_since, v_count, v_total, v_status, v_sample
  )
  RETURNING id INTO v_run_id;

  IF v_count > 0 THEN
    IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL THEN
      PERFORM public.fn_record_operational_alert(
        'promo-leak-watch',
        'promo_untracked_leak:active',
        'PromoUntrackedLeakDetected',
        'firing',
        'critical',
        jsonb_build_object(
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
          'audit_run_id', v_run_id,
          'leak_count', v_count,
          'total_leak_amount', round(v_total, 2),
          'window_since', v_since
        )
      );
    END IF;

    -- Emit a single deduplicated financial_incident alert to affected club/union owners.
    FOR v_owner_id IN
      SELECT DISTINCT u.owner_id
        FROM (
          SELECT c.owner_id
            FROM public.clubs c
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
          UNION
          SELECT un.owner_id
            FROM public.unions un
            JOIN public.clubs c ON c.union_id = un.id
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
        ) u
        JOIN public.profiles p ON p.id = u.owner_id
       WHERE u.owner_id IS NOT NULL
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.user_id = v_owner_id
           AND n.type = 'financial_incident'
           AND n.data ->> 'incident_kind' = 'promo_untracked_leak'
           AND n.created_at >= clock_timestamp() - interval '1 hour'
      ) THEN
        INSERT INTO public.notifications (
          user_id, type, title, message, link, action_url, data
        ) VALUES (
          v_owner_id,
          'financial_incident',
          'Untracked Promo Credit Detected',
          format(
            'Promo Leak Watchdog Detected %s Untracked Credit(s) Totaling %s Chips In The Last %s Hours.',
            v_count,
            trim(to_char(round(v_total, 2), 'FM999,999,990.00')),
            v_hours
          ),
          '/hub/club-arena',
          '/hub/club-arena',
          jsonb_build_object(
            'incident_kind', 'promo_untracked_leak',
            'audit_run_id', v_run_id,
            'leak_count', v_count,
            'total_leak_amount', round(v_total, 2),
            'window_since', v_since
          )
        );
      END IF;
    END LOOP;
  ELSE
    IF to_regclass('public.operational_alert_events') IS NOT NULL THEN
      IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public.operational_alert_events e
            WHERE e.source = 'promo-leak-watch'
              AND e.status = 'firing'
         ) THEN
        PERFORM public.fn_record_operational_alert(
          'promo-leak-watch',
          'promo_untracked_leak:active:resolved',
          'PromoUntrackedLeakDetected',
          'resolved',
          'info',
          jsonb_build_object(
            'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
            'resolves', 'promo_untracked_leak:active',
            'audit_run_id', v_run_id,
            'resolved_at', clock_timestamp(),
            'resolution', 'scheduled promo leak audit clean'
          )
        );
      END IF;

      UPDATE public.operational_alert_events e
         SET status = 'resolved',
             payload = e.payload || jsonb_build_object(
               'resolved_at', clock_timestamp(),
               'resolution', 'scheduled promo leak audit clean',
               'audit_run_id', v_run_id
             )
       WHERE e.source IN ('owner-operational-notifications', 'owner-operational-push')
         AND e.status = 'firing'
         AND (
           e.payload ->> 'incident_kind' = 'promo_untracked_leak'
           OR e.payload -> 'data' ->> 'incident_kind' = 'promo_untracked_leak'
         );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'status', v_status,
    'leak_count', v_count,
    'total_leak_amount', round(v_total, 2),
    'window_since', v_since,
    'unlock_recount', v_recount
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_says_since_when() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_recount_unlocks
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_recount_unlocks(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_unlock_says_since_when is a trigger; tests/promo-unlock-rules.law.test.ts fires it on every unlock
-- @probe-exempt: public.fn_ca_promo_run_scheduled_leak_audit is the hourly audit and may raise an incident; its one new call is probed above

COMMIT;
