-- 20261227033500_f06_lock_order_promo_sweep_summary_and_due_at.sql
--
-- ============================================================================
-- FOUR ROOT-CAUSE FIXES FROM DEC 26 PRODUCTION INCIDENTS
-- (post-commit F06 deadlock, Prime Time promo sweep 34s CPU spike,
--  money-summary alert misattribution, and O21 late-window due-at false pages)
-- ============================================================================
--
-- 1. public.fn_ca_hand_post_commit_with_f06_receipt (AB-BA deadlock, 25/24h):
--    PR #14173 fused fn_ca_process_hand_post_commit_obligations (locks
--    hand_atomic_commits FOR UPDATE) before fn_f06_finish_hand ->
--    fn_ca_f06_share_table_lane (locks tables FOR UPDATE -> table_seats FOR
--    UPDATE). fn_ca_commit_hand_submission locks tables -> table_seats ->
--    hand_atomic_commits. Concurrent commit replay + post-commit deadlocked
--    25 times in 24h (including 4x during 2026-12-27 02:43-02:47 UTC).
--    Fix: acquire fn_ca_f06_share_table_lane BEFORE post-commit obligations
--    (inside an exception-guarded block so a stale lease never rolls back
--    durable post-commit obligations).
--
-- 2. public.sp_ca_promo_profit_hourly_sweep (34.3s Prime Time cursor stall):
--    During 2026-12-27 02:44:01-02:44:42 UTC (Prime Time, 6s budget), the
--    FOR-loop cursor query scanned 99,973 grants + 68,233 gates and evaluated
--    fn_ca_promo_fee_state_signature + 3 fee-table EXISTS subplans for every
--    member BEFORE entering the loop (34.33s in auto_explain), bypassing the
--    6s Prime Time budget and coinciding with 53 lagging tables (max 44.1s).
--    Fix: build the candidate list cheaply (no per-member signature or fee
--    probes in the cursor) and evaluate signature/activity inside the
--    budget-bounded loop.
--
-- 3. smarter_private.ca_merged_migration_install_due_at (O21 late-window page):
--    With O21 150-minute deferral, open dispatch windows are 15-20 minutes.
--    Migrations merged at Dec 26 04:15:33-04:17:52 Central had only 12-14 min
--    before the 04:30-07:10 deferral opened, yet due_at returned merge + 60m
--    (05:17 Central), paging CRITICAL for 7 migrations inside the deferral.
--    Fix: when p_clock + 15 minutes falls inside a three-hourly deferral
--    window, start the 60-minute clock when that deferral clears.
--
-- 4. smarter_private.ca_owner_money_incident_line (wrong alert matched):
--    The summary matched public.financial_alerts by (source, nearest timestamp)
--    only, ignoring latest_evidence->>'financial_alert_id', table_id, and
--    severity. On Dec 26 20:46 Central, PLO4 Lightning critical was printed as
--    Prime Time Free Buy Table 15 warning, and NLH Lightning critical was
--    printed as PLO4 Lightning.
--    Fix: look up financial_alerts by exact id from latest_evidence first,
--    falling back to source + table_id + severity + nearest timestamp.
--
-- @replaces-md5: public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid)=8144148fc0e6f4ffd1dc2bd87e109574
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=c4ace9fd251e2c3a32a94a60c76e4ad4
-- @replaces-md5: smarter_private.ca_merged_migration_install_due_at(timestamp with time zone)=17920da7f29a611c51962c06b120c44a
-- @replaces-md5: smarter_private.ca_owner_money_incident_line(uuid)=dd8719737f1b876df00db746e01344b1
-- @probe-exempt: public.sp_ca_promo_profit_hourly_sweep PROCEDURE executes per-member COMMIT inside its loop and cannot run inside a migration BEGIN/COMMIT transaction block; verified by isolated PostgreSQL proofs
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid)'::regprocedure), 'CANONICAL_F06_POST_COMMIT_LOCK_ORDER_20261227') > 0 AND strpos(pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure), 'BUDGETED_LOOP_SIGNATURE_20261227') > 0 AND strpos(pg_get_functiondef('smarter_private.ca_merged_migration_install_due_at(timestamp with time zone)'::regprocedure), 'interval ''15 minutes''') > 0 AND smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:17:52+00') = '2026-12-26 14:10:00+00' AND smarter_private.ca_merged_migration_install_due_at('2026-11-22 21:35:11+00') = '2026-11-22 23:10:00+00' AND smarter_private.ca_merged_migration_install_due_at('2026-11-19 05:30:00+00') = '2026-11-19 11:15:00+00' AND strpos(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure), 'EXACT_FINANCIAL_ALERT_ID_20261227') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.sp_ca_promo_profit_hourly_sweep(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.ca_merged_migration_install_due_at(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.ca_owner_money_incident_line(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE
  v_f06 text := pg_get_functiondef('public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid)'::regprocedure);
  v_swp text := pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure);
  v_due text := pg_get_functiondef('smarter_private.ca_merged_migration_install_due_at(timestamp with time zone)'::regprocedure);
  v_sum text := pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure);
BEGIN
  IF strpos(v_f06, 'CANONICAL_F06_POST_COMMIT_LOCK_ORDER_20261227') = 0
     AND md5(v_f06) IS DISTINCT FROM '8144148fc0e6f4ffd1dc2bd87e109574' THEN
    RAISE EXCEPTION 'PREIMAGE_DRIFT_20261227: fn_ca_hand_post_commit_with_f06_receipt md5=%', md5(v_f06);
  END IF;
  IF strpos(v_swp, 'BUDGETED_LOOP_SIGNATURE_20261227') = 0
     AND strpos(v_swp, 'SWEEP_CLOCK_20261225') = 0 THEN
    RAISE EXCEPTION 'PREIMAGE_DRIFT_20261227: sp_ca_promo_profit_hourly_sweep missing SWEEP_CLOCK_20261225';
  END IF;
  IF strpos(v_due, 'interval ''15 minutes''') = 0
     AND md5(v_due) IS DISTINCT FROM '17920da7f29a611c51962c06b120c44a' THEN
    RAISE EXCEPTION 'PREIMAGE_DRIFT_20261227: ca_merged_migration_install_due_at md5=%', md5(v_due);
  END IF;
  IF strpos(v_sum, 'EXACT_FINANCIAL_ALERT_ID_20261227') = 0
     AND md5(v_sum) IS DISTINCT FROM 'dd8719737f1b876df00db746e01344b1' THEN
    RAISE EXCEPTION 'PREIMAGE_DRIFT_20261227: ca_owner_money_incident_line md5=%', md5(v_sum);
  END IF;
END
$pre$;

-- ----------------------------------------------------------------------------
-- FIX 1: public.fn_ca_hand_post_commit_with_f06_receipt
-- Acquire fn_ca_f06_share_table_lane (tables -> table_seats) BEFORE
-- fn_ca_process_hand_post_commit_obligations (hand_atomic_commits), matching
-- fn_ca_commit_hand_submission's canonical lock order.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(
  p_hand_id uuid,
  p_tournament_id uuid DEFAULT NULL::uuid,
  p_lease_generation uuid DEFAULT NULL::uuid,
  p_permit_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'extensions', 'smarter_private', 'pg_temp'
AS $function$
DECLARE
  -- CANONICAL_F06_POST_COMMIT_LOCK_ORDER_20261227
  v_obligations jsonb;
  v_f06_receipt jsonb;
  v_f06_sqlstate text;
  v_f06_message text;
  v_table_id uuid;
  v_prelock_failed boolean := false;
BEGIN
  IF p_tournament_id IS NOT NULL
     AND p_lease_generation IS NOT NULL
     AND p_permit_id IS NOT NULL THEN
    SELECT h.table_id INTO v_table_id
      FROM smarter_private.f06_hand_permits h
     WHERE h.permit_id = p_permit_id;
    IF v_table_id IS NULL THEN
      SELECT c.table_id INTO v_table_id
        FROM public.hand_atomic_commits c
       WHERE c.hand_id = p_hand_id;
    END IF;
    IF v_table_id IS NOT NULL THEN
      BEGIN
        PERFORM public.fn_ca_f06_share_table_lane(
          p_tournament_id,
          p_lease_generation,
          v_table_id
        );
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS
          v_f06_sqlstate = RETURNED_SQLSTATE,
          v_f06_message = MESSAGE_TEXT;
        v_prelock_failed := true;
      END;
    END IF;
  END IF;

  v_obligations := public.fn_ca_process_hand_post_commit_obligations(p_hand_id);
  IF COALESCE((v_obligations->>'ok')::boolean, false) IS NOT TRUE
     OR p_tournament_id IS NULL
     OR p_lease_generation IS NULL
     OR p_permit_id IS NULL THEN
    RETURN v_obligations;
  END IF;

  IF v_prelock_failed THEN
    RETURN v_obligations || jsonb_build_object(
      'f06_error', jsonb_build_object(
        'code', v_f06_sqlstate,
        'message', v_f06_message
      )
    );
  END IF;

  BEGIN
    v_f06_receipt := public.fn_f06_finish_hand(
      p_tournament_id,
      p_lease_generation,
      p_permit_id,
      'accepted',
      p_hand_id
    );
    RETURN v_obligations || jsonb_build_object('f06_receipt', v_f06_receipt);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      v_f06_sqlstate = RETURNED_SQLSTATE,
      v_f06_message = MESSAGE_TEXT;
    RETURN v_obligations || jsonb_build_object(
      'f06_error', jsonb_build_object(
        'code', v_f06_sqlstate,
        'message', v_f06_message
      )
    );
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- FIX 2: public.sp_ca_promo_profit_hourly_sweep
-- Build the candidate list without per-member fn_ca_promo_fee_state_signature
-- or fee-table EXISTS probes; evaluate signature and recent-fee activity inside
-- the budget-bounded loop so Prime Time stays within its 6s budget.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(IN p_budget_seconds integer DEFAULT 15)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  -- SWEEP_CLOCK_20261225: set at the first player, so a slow list never uses up his turn.
  -- BUDGETED_LOOP_SIGNATURE_20261227: signature & fee activity checks run inside the budget loop.
  r             record;
  t_start       timestamptz;
  t0            timestamptz;
  v_err         text;
  v_due         boolean;
  v_act_mutated boolean;
  v_needs_sweep boolean;
  v_sig_stale   boolean;
  v_paid        jsonb;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

  IF (clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30' THEN
    v_budget := LEAST(v_budget, 6);
  END IF;

  FOR r IN
    SELECT a.club_id,
           a.user_id,
           s.last_swept_at,
           s.last_error,
           k.club_id IS NULL AS cache_missing,
           k.computed_at AS cache_computed_at,
           k.valid_until AS cache_valid_until,
           k.signature AS cache_signature,
           (
             k.club_id IS NULL
             OR k.valid_until <= clock_timestamp()
             OR k.computed_at <= clock_timestamp() - interval '6 hours'
             OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
           ) AS obvious_stale
      FROM (
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o
                            WHERE o.grant_id = g.id)
        UNION
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE g.closed_at IS NULL
      ) a
      LEFT JOIN public.profiles p
        ON p.id = a.user_id
      LEFT JOIN public.ca_promo_profit_sweep_state s
        ON s.club_id = a.club_id AND s.user_id = a.user_id
      LEFT JOIN public.ca_promo_fee_state_cache k
        ON k.club_id = a.club_id AND k.user_id = a.user_id
     ORDER BY
       COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC,
       (
         k.club_id IS NULL
         OR k.valid_until <= clock_timestamp()
         OR k.computed_at <= clock_timestamp() - interval '6 hours'
         OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
       ) DESC,
       s.last_swept_at NULLS FIRST,
       a.club_id,
       a.user_id
  LOOP
    t_start := COALESCE(t_start, clock_timestamp());
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();

    v_needs_sweep := false;
    IF r.last_swept_at IS NULL THEN
      v_needs_sweep := true;
    ELSIF r.obvious_stale THEN
      v_needs_sweep := (r.last_error IS NULL OR r.last_swept_at <= clock_timestamp() - interval '5 minutes');
    ELSE
      v_sig_stale := false;
      IF r.last_error IS NULL OR r.last_swept_at <= clock_timestamp() - interval '5 minutes' THEN
        v_sig_stale := r.cache_signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(r.club_id, r.user_id);
      END IF;
      IF v_sig_stale THEN
        v_needs_sweep := true;
      ELSIF r.last_swept_at <= clock_timestamp() - interval '1 hour' THEN
        v_needs_sweep := (
          EXISTS (
            SELECT 1 FROM public.rake_attributions ra
             WHERE ra.player_id = r.user_id AND ra.club_id = r.club_id
               AND ra.created_at >= LEAST(r.cache_computed_at, r.last_swept_at) - interval '2 minutes'
          )
          OR EXISTS (
            SELECT 1 FROM public.accounting_tournament_fee_sources fs
             WHERE fs.club_id = r.club_id AND fs.player_id = r.user_id
               AND fs.charged_at >= LEAST(r.cache_computed_at, r.last_swept_at) - interval '2 minutes'
          )
          OR EXISTS (
            SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts cr
             WHERE cr.club_id = r.club_id AND cr.player_id = r.user_id
               AND cr.earned_at >= LEAST(r.cache_computed_at, r.last_swept_at) - interval '2 minutes'
          )
        );
      END IF;
    END IF;

    IF NOT v_needs_sweep THEN
      CONTINUE;
    END IF;

    t0 := clock_timestamp();
    v_err := NULL;
    v_due := false;
    v_act_mutated := false;

    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        v_due := public.fn_ca_promo_unlock_is_due(r.club_id, r.user_id, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    COMMIT;

    IF v_err IS NULL AND v_due THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          -- The member first, then his promos: the order every other path takes.
          PERFORM 1 FROM public.club_members m
            WHERE m.club_id = r.club_id AND m.user_id = r.user_id FOR NO KEY UPDATE NOWAIT;
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          v_paid := public.fn_ca_promo_unlock_paid(r.club_id, r.user_id, true);
          v_act_mutated := (v_paid ->> 'closed')::integer > 0
                           OR (v_paid ->> 'winnings')::integer > 0;
        ELSE
          v_err := 'busy';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_err := CASE WHEN SQLSTATE = '55P03' THEN 'busy' ELSE left(SQLERRM, 500) END;
      END;
    END IF;

    IF v_err IS DISTINCT FROM 'busy' THEN
      INSERT INTO public.ca_promo_profit_sweep_state AS st
        (club_id, user_id, last_swept_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at = EXCLUDED.last_swept_at,
            last_ms       = EXCLUDED.last_ms,
            last_error    = EXCLUDED.last_error;
    END IF;
    COMMIT;

    -- POST-ACT CACHE SYNC (20261122205903)
    IF v_act_mutated AND v_err IS NULL AND NOT public.fn_platform_frozen() THEN
      IF EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id
           AND w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
      ) THEN
        BEGIN
          IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
            UPDATE public.ca_promo_profit_sweep_state
               SET last_swept_at = clock_timestamp()
             WHERE club_id = r.club_id AND user_id = r.user_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        COMMIT;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_unlock(v_key);
END
$procedure$;

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- FIX 3: smarter_private.ca_merged_migration_install_due_at
-- When a migration merges with 15 minutes or less before an O21 three-hourly
-- deferral opens (such as 04:15:33-04:17:52 Central before the 04:30-07:10
-- deferral), start its 60-minute page clock when that deferral clears.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.ca_merged_migration_install_due_at(p_clock timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE
           WHEN p_clock IS NULL THEN NULL
           WHEN smarter_private.ca_release_schema_freeze_holds(r.released_at) THEN
             (((r.released_at AT TIME ZONE 'America/Chicago')::date
               + CASE WHEN (r.released_at AT TIME ZONE 'America/Chicago')::time >= time '23:45' THEN 1 ELSE 0 END)
              + time '04:15') AT TIME ZONE 'America/Chicago'
           ELSE r.released_at
         END + interval '60 minutes'
    FROM (
      SELECT COALESCE(
               smarter_private.ca_three_hourly_deferral_clears_at(p_clock),
               smarter_private.ca_three_hourly_deferral_clears_at(p_clock + interval '15 minutes'),
               p_clock
             ) AS released_at
    ) r
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_merged_migration_install_due_at(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- FIX 4: smarter_private.ca_owner_money_incident_line
-- Match public.financial_alerts by exact latest_evidence->>'financial_alert_id'
-- first, then fall back to (source, table_id, severity, nearest timestamp).
-- ----------------------------------------------------------------------------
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
  v_message text;
  v_facts jsonb := '{}'::jsonb;
  v_alert_id uuid;
  v_hint_table_id uuid;
  v_table_id uuid;
  v_event_id uuid;
  v_user_id uuid;
  v_club_id uuid;
  v_table text;
  v_event text;
  v_player text;
  v_club text;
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
      WHEN i.latest_evidence->>'financial_alert_id' ~ ('^' || c_uuid || '$')
      THEN (i.latest_evidence->>'financial_alert_id')::uuid
    END;
    v_hint_table_id := CASE
      WHEN i.latest_evidence->'labels'->>'table_id' ~ ('^' || c_uuid || '$')
      THEN (i.latest_evidence->'labels'->>'table_id')::uuid
    END;
    -- The exact record that raised it: look up by financial_alert_id first,
    -- falling back to source + table_id + severity + nearest timestamp.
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
    v_facts := coalesce(i.latest_evidence->'labels', '{}'::jsonb) || coalesce(v_facts, '{}'::jsonb);
    v_table_id := CASE WHEN v_facts->>'table_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'table_id')::uuid END;
    v_event_id := CASE WHEN v_facts->>'tournament_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'tournament_id')::uuid END;
    v_user_id := CASE WHEN v_facts->>'user_id' ~ ('^' || c_uuid || '$') THEN (v_facts->>'user_id')::uuid END;
    SELECT t.name, t.club_id, coalesce(v_event_id, t.tournament_id) INTO v_table, v_club_id, v_event_id
      FROM (SELECT v_table_id AS id) k LEFT JOIN public.tables t ON t.id = k.id;
    SELECT e.name, coalesce(e.club_id, v_club_id) INTO v_event, v_club_id
      FROM (SELECT v_event_id AS id) k LEFT JOIN public.tournaments e ON e.id = k.id;
    SELECT c.name INTO v_club FROM public.clubs c WHERE c.id = v_club_id;
    SELECT coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), '')) INTO v_player
      FROM public.profiles p WHERE p.id = v_user_id;

    v_what := CASE v_name
      WHEN 'ServerTableEngine.authoritative_hand_semantic_refusal' THEN 'A hand could not be saved, so none of its chips moved'
      WHEN 'ServerTableEngine.authoritative_hand_unreachable' THEN 'A hand could not be confirmed as saved after repeated tries'
      WHEN 'postHandTasks.hand_history_failed' THEN 'A finished hand could not write its hand history'
      WHEN 'union_accounting_scheduler' THEN 'A weekly accounting run did not finish in time'
      WHEN 'StripeVipPaymentUnconfirmed' THEN 'A VIP card payment could not be confirmed'
      ELSE NULL END;
    IF v_what IS NULL THEN
      v_what := coalesce(nullif(btrim(v_message), ''), nullif(btrim(i.latest_evidence->>'summary'), ''),
                         regexp_replace(i.title, ' \(money integrity\)$', ''));
      v_what := replace(v_what, coalesce(v_table_id::text, '-'), coalesce(v_table, v_table_id::text, '-'));
      v_what := replace(v_what, coalesce(v_event_id::text, '-'), coalesce(v_event, v_event_id::text, '-'));
      v_what := replace(v_what, coalesce(v_user_id::text, '-'), coalesce(v_player, v_user_id::text, '-'));
      v_what := regexp_replace(regexp_replace(v_what, '\s*' || c_uuid, '', 'g'), '\s{2,}', ' ', 'g');
    END IF;
    v_where := concat_ws(', ',
      CASE WHEN v_table IS NOT NULL AND strpos(v_what, v_table) = 0 THEN 'table ' || v_table END,
      CASE WHEN v_event IS NOT NULL AND strpos(v_what, v_event) = 0 THEN 'tournament ' || v_event END,
      CASE WHEN v_club IS NOT NULL THEN v_club END,
      CASE WHEN v_facts->>'hand_number' ~ '^[0-9]+$' AND strpos(v_what, v_facts->>'hand_number') = 0 THEN 'hand ' || (v_facts->>'hand_number') END,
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

-- Self-assertions on the due-at helper (fail closed if any boundary is wrong)
DO $assert$
BEGIN
  IF smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:17:52+00') <> '2026-12-26 14:10:00+00'   -- Dec 26 04:17:52 CST (<15m before 04:30 O21) -> 07:10 + 60m
     OR smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:15:33+00') <> '2026-12-26 14:10:00+00' -- Dec 26 04:15:33 CST (<15m before 04:30 O21) -> 07:10 + 60m
     OR smarter_private.ca_merged_migration_install_due_at('2026-12-26 13:10:00+00') <> '2026-12-26 14:10:00+00' -- 07:10:00 CST (20m window) -> 07:10 + 60m
     OR smarter_private.ca_merged_migration_install_due_at('2026-12-26 13:20:00+00') <> '2026-12-26 17:10:00+00' -- 07:20:00 CST (10m before 07:30 O21) -> 10:10 + 60m
     OR smarter_private.ca_merged_migration_install_due_at('2026-11-22 21:35:11+00') <> '2026-11-22 23:10:00+00' -- 15:35 CST -> 16:10 + 60m
     OR smarter_private.ca_merged_migration_install_due_at('2026-11-19 05:30:00+00') <> '2026-11-19 11:15:00+00' -- 23:30 CST -> 04:15 + 60m
     OR smarter_private.ca_merged_migration_install_due_at(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'INSTALL_DUE_AT_20261227_ASSERTION_FAILED';
  END IF;
END
$assert$;

-- @probe-for: public.fn_ca_hand_post_commit_with_f06_receipt
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_hand_post_commit_with_f06_receipt(
    gen_random_uuid(),
    NULL,
    NULL,
    NULL
  );
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'F06_POST_COMMIT_PROBE_UNEXPECTED: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_merged_migration_install_due_at
DO $probe$
BEGIN
  PERFORM smarter_private.ca_merged_migration_install_due_at('2026-12-26 10:17:52+00'::timestamptz);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_owner_money_incident_line
DO $probe$
BEGIN
  PERFORM smarter_private.ca_owner_money_incident_line(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Post-image MD5 assertions (required for every pinned function)
DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid)'::regprocedure))
     IS DISTINCT FROM '3484371ae46bbe4904d4d5e2ccde62b3' THEN
    RAISE EXCEPTION 'POSTIMAGE_DRIFT_20261227: fn_ca_hand_post_commit_with_f06_receipt';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.ca_merged_migration_install_due_at(timestamp with time zone)'::regprocedure))
     IS DISTINCT FROM '82d2e4c13820a4235b853d41d007531b' THEN
    RAISE EXCEPTION 'POSTIMAGE_DRIFT_20261227: ca_merged_migration_install_due_at';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.ca_owner_money_incident_line(uuid)'::regprocedure))
     IS DISTINCT FROM '44fd94f7ea4c3616174486be1367ac96' THEN
    RAISE EXCEPTION 'POSTIMAGE_DRIFT_20261227: ca_owner_money_incident_line';
  END IF;
END
$post$;

COMMIT;
