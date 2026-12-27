-- Migration: 20261227183500_zero_spawn_deadlock_bounded_mirrors_sweep_idle.sql
--
-- Wave 1 permanent root-cause fixes (2026-12-27):
--   1. public.fn_ca_retire_welcome_certification_club(uuid, text):
--      Eliminates the last remaining production deadlock (5/24h, AB-BA between
--      fn_ca_retire_welcome_certification_club locking public.clubs via board
--      prep before locking tournament_schedule_spawns, and concurrent UPDATE
--      tournament_schedule_spawns locking spawns before fn_guard_retired_club_mutation
--      locks public.clubs FOR KEY SHARE). Locks tournament_schedule_spawns
--      (ORDER BY id FOR UPDATE) before board_leases/board_origins/board_games.
--   2. smarter_private.reconcile_stale_operational_alert_mirrors(integer):
--      Eliminates 10s statement timeouts in ca-ops-telemetry-retention (3x/12h)
--      by bounding the v_twins named CTE join to
--      r.last_received_at >= open_names.min_received_at - interval '1 hour',
--      driving an index range scan on
--      idx_operational_alert_events_source_alert_last_received.
--   3. public.ca_promo_profit_sweep_state.last_checked_at +
--      public.sp_ca_promo_profit_hourly_sweep(integer):
--      Stamps last_checked_at on confirmed-idle accounts (without mutating
--      last_swept_at) and skips non-obvious_stale accounts checked within the
--      last 10 minutes, rotating fairly by COALESCE(last_checked_at, last_swept_at)
--      so the 10-minute sweep finishes in <1s instead of burning its full 15s budget.
--
-- @replaces-md5: public.fn_ca_retire_welcome_certification_club(uuid,text)=9a3f6754df76bbc68df5640ca495d19c
-- @replaces-md5: smarter_private.reconcile_stale_operational_alert_mirrors(integer)=ff9b4dad08d10779f72d2d64d5cbfea1
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=43b9ae0c43a7c9c872fd12c1df17c3cb
--
-- @probe-exempt: public.sp_ca_promo_profit_hourly_sweep PROCEDURE executes per-member COMMIT inside its loop and cannot run inside a migration BEGIN/COMMIT transaction block; verified by isolated PostgreSQL proofs in tests/dec27-zero-deadlock-sweep-retention-and-lock-hierarchy.law.test.ts
--
-- @live-proof: SELECT pg_get_functiondef('public.fn_ca_retire_welcome_certification_club(uuid,text)'::regprocedure) LIKE '%CANONICAL_WELCOME_SPAWN_LOCK_ORDER_20261227%' AND pg_get_functiondef('smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure) LIKE '%BOUNDED_EXPLICIT_TWINS_WINDOW_20261227%' AND pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure) LIKE '%IDLE_CHECK_STAMP_20261227%' AS all_three_installed

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_retire text;
  v_mirror text;
  v_sweep  text;
BEGIN
  IF to_regprocedure('public.fn_ca_retire_welcome_certification_club(uuid,text)') IS NOT NULL THEN
    v_retire := pg_get_functiondef('public.fn_ca_retire_welcome_certification_club(uuid,text)'::regprocedure);
    IF md5(v_retire) <> '9a3f6754df76bbc68df5640ca495d19c' THEN
      RAISE EXCEPTION 'PREIMAGE_MISMATCH fn_ca_retire_welcome_certification_club: got %', md5(v_retire);
    END IF;
  END IF;

  IF to_regprocedure('smarter_private.reconcile_stale_operational_alert_mirrors(integer)') IS NOT NULL THEN
    v_mirror := pg_get_functiondef('smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure);
    IF md5(v_mirror) <> 'ff9b4dad08d10779f72d2d64d5cbfea1' THEN
      RAISE EXCEPTION 'PREIMAGE_MISMATCH reconcile_stale_operational_alert_mirrors: got %', md5(v_mirror);
    END IF;
  END IF;

  IF to_regprocedure('public.sp_ca_promo_profit_hourly_sweep(integer)') IS NOT NULL THEN
    v_sweep := pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure);
    IF strpos(v_sweep, 'BUDGETED_LOOP_SIGNATURE_20261227') = 0 THEN
      RAISE EXCEPTION 'PREIMAGE_MISMATCH sp_ca_promo_profit_hourly_sweep: missing BUDGETED_LOOP_SIGNATURE_20261227 (md5=%)', md5(v_sweep);
    END IF;
  END IF;
END
$pre$;

-- ---------------------------------------------------------------------------
-- 1. public.fn_ca_retire_welcome_certification_club: canonical spawn-first lock order
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_retire_welcome_certification_club(
  p_club_id uuid,
  p_reason text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_post_reset boolean;
  v_leases jsonb; v_origins jsonb; v_board jsonb; v_schedule jsonb;
  v_prepared jsonb; v_retired jsonb; v_child numeric:=0;
BEGIN
  SELECT EXISTS(SELECT 1 FROM public.club_welcome_reset_receipts r
    WHERE r.club_id=p_club_id AND COALESCE((r.result->>'ok')::boolean,false))
    INTO v_post_reset;
  IF v_post_reset THEN
    v_prepared:=public.fn_ca_prepare_post_reset_welcome_certification_fixture(p_club_id);
    IF NOT COALESCE((v_prepared->>'prepared')::boolean,false) THEN
      RAISE EXCEPTION 'POST_RESET_CERTIFICATION_PREPARATION_REFUSED: %',
        COALESCE(v_prepared->>'reason','unknown') USING ERRCODE='55000';
    END IF;
  ELSE
    -- CANONICAL_WELCOME_SPAWN_LOCK_ORDER_20261227:
    -- Lock tournament_schedule_spawns (ORDER BY id) before board_leases/board_origins/board_games
    -- lock public.clubs, matching concurrent UPDATE tournament_schedule_spawns ->
    -- fn_guard_retired_club_mutation() -> public.clubs FOR KEY SHARE.
    PERFORM 1
      FROM public.tournament_schedule_spawns s
     WHERE s.schedule_id IN (
       SELECT i.entity_id
         FROM public.club_welcome_package_items i
        WHERE i.club_id = p_club_id
          AND i.entity_kind = 'tournament_schedule'
          AND i.retired_at IS NULL
     )
     ORDER BY s.id
     FOR UPDATE;
    v_leases:=public.fn_ca_prepare_unused_welcome_certification_board_leases(p_club_id);
    v_origins:=public.fn_ca_prepare_unused_welcome_certification_board_origins(p_club_id);
    v_board:=public.fn_ca_prepare_unused_welcome_certification_board_games(p_club_id);
    v_schedule:=public.fn_ca_prepare_unused_welcome_certification_schedule_spawns(p_club_id);
    v_prepared:=public.fn_ca_prepare_unused_welcome_certification_fixture(p_club_id);
    v_child:=COALESCE((v_prepared->>'child_chips_retired')::numeric,0);
  END IF;
  v_retired:=public.fn_ca_retire_certification_club(p_club_id,p_reason);
  IF COALESCE((v_prepared->>'prepared')::boolean,false)
     AND NOT COALESCE((v_retired->>'success')::boolean,false) THEN
    RAISE EXCEPTION 'WELCOME_CERTIFICATION_RETIREMENT_REFUSED: %',
      COALESCE(v_retired->>'error','unknown') USING ERRCODE='55000';
  END IF;
  IF COALESCE((v_retired->>'success')::boolean,false)
     AND NOT COALESCE((v_retired->>'already_gone')::boolean,false) THEN
    v_retired:=jsonb_set(v_retired,'{chips_retired}',
      to_jsonb(round(COALESCE((v_retired->>'chips_retired')::numeric,0)+v_child,2)),true);
    v_retired:=v_retired||jsonb_build_object('child_chips_retired',v_child,
      'cleanup_state',CASE WHEN v_post_reset THEN 'post_reset' ELSE 'pristine' END,
      'board_tournament_leases_removed',COALESCE((v_leases->>'tournament_leases_removed')::integer,0),
      'board_origins_removed',COALESCE((v_origins->>'origins_removed')::integer,0),
      'board_tournaments_removed',COALESCE((v_board->>'tournaments_removed')::integer,0),
      'board_tables_removed',COALESCE((v_board->>'tables_removed')::integer,0),
      'schedule_tournaments_removed',COALESCE((v_schedule->>'tournaments_removed')::integer,0),
      'schedule_tables_removed',COALESCE((v_schedule->>'tables_removed')::integer,0));
  END IF;
  RETURN v_retired;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_retire_welcome_certification_club(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_retire_welcome_certification_club(uuid, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. smarter_private.reconcile_stale_operational_alert_mirrors: bounded twins join
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(
  p_batch_limit integer DEFAULT 500
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_lim integer := GREATEST(1, LEAST(COALESCE(p_batch_limit, 500), 2000));
  v_fin integer := 0;
  v_drift integer := 0;
  v_am integer := 0;
  v_eng integer := 0;
  v_twins integer := 0;
  v_streams integer := 0;
BEGIN
  -- BOUNDED_EXPLICIT_TWINS_WINDOW_20261227:
  -- Bound resolved twin lookup by idx_operational_alert_events_source_alert_last_received.
  IF to_regclass('public.operational_alert_events') IS NULL THEN RETURN jsonb_build_object('total_resolved', 0);
  END IF;
  BEGIN
    PERFORM pg_catalog.set_config('session_replication_role', 'replica', true);
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_catalog.set_config('synchronous_commit', 'off', true);
  PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '1', true);
  BEGIN
    IF to_regclass('public.financial_alerts') IS NOT NULL THEN UPDATE public.operational_alert_events o SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false) WHERE o.id IN ( SELECT o2.id
           FROM public.operational_alert_events o2 JOIN public.financial_alerts fa ON fa.resolved = true AND fa.id = CASE
             WHEN split_part(o2.event_key, ':', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN split_part(o2.event_key, ':', 1)::uuid END WHERE o2.status = 'firing' AND o2.source IN ('financial-alerts-backfill', 'financial-alerts-updates')
          LIMIT v_lim FOR UPDATE OF o2 SKIP LOCKED );
      GET DIAGNOSTICS v_fin = ROW_COUNT;
    END IF;
    IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN UPDATE public.operational_alert_events o SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false) WHERE o.id IN ( SELECT o2.id
           FROM public.operational_alert_events o2 CROSS JOIN LATERAL ( VALUES (split_part(o2.event_key, ':', 1)),
               (o2.payload->>'incident_id'), (o2.payload#>>'{original_event,incident_id}'), (CASE WHEN o2.source =
                 'owner-operational-notifications' THEN o2.payload#>>'{original_notification,data,incident_id}' END) ) k(incident_id)
           JOIN public.ca_drift_incidents di ON di.id::text = k.incident_id
            AND (di.status = 'resolved' OR di.resolved_at IS NOT NULL) AND COALESCE(di.closure_basis, '') <> 'aged_out_unverified'
          WHERE o2.status = 'firing' AND o2.source IN ( 'drift-incidents-backfill', 'drift-incidents-updates', 'drift-incident-events-backfill',
              'owner-operational-notifications' ) LIMIT v_lim FOR UPDATE OF o2 SKIP LOCKED );
      GET DIAGNOSTICS v_drift = ROW_COUNT;
    END IF;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.source = 'alertmanager' AND f2.status = 'firing' AND EXISTS (
            SELECT 1 FROM public.operational_alert_events r WHERE r.source = 'alertmanager' AND r.status = 'resolved'
               AND r.alertname = f2.alertname AND (r.payload -> 'alert') ->> 'fingerprint' = (f2.payload -> 'alert') ->> 'fingerprint'
               AND COALESCE((f2.payload -> 'alert') ->> 'fingerprint', '') <> '' AND r.received_at >= f2.received_at AND (
                 (f2.payload -> 'alert') ->> 'startsAt' IS NULL OR (r.payload -> 'alert') ->> 'startsAt' IS NULL
                 OR (f2.payload -> 'alert') ->> 'startsAt' <= (r.payload -> 'alert') ->> 'startsAt' ) AND r.id <> f2.id ) LIMIT v_lim
        FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_am = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
          AND f2.status = 'firing' AND EXISTS ( SELECT 1 FROM public.operational_alert_events r
             WHERE r.source IN ('engine-alerts-backfill', 'engine-alerts-updates') AND r.status = 'resolved' AND r.alertname = f2.alertname
               AND r.id <> f2.id AND (
                 (split_part(f2.event_key, ':', 1) <> '' AND split_part(r.event_key, ':', 1) = split_part(f2.event_key, ':', 1)) OR (
                   NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') IS NOT NULL
                   AND NULLIF(btrim(r.payload #>> '{original_event,labels,engine_alert_episode_id}'), '')
                       = NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') ) OR (
                   NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '') IS NOT NULL
                   AND NULLIF(btrim(r.payload #>> '{original_event,fingerprint}'), '')
                       = NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '')
                   AND COALESCE(r.last_received_at, r.received_at) >= f2.received_at ) ) ) LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_eng = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( WITH named AS MATERIALIZED ( SELECT r.source, r.alertname, r.payload ->> 'resolves' AS event_key,
              r.payload -> 'resolves_event_ids' AS ids FROM ( SELECT p.source, p.alertname, min(p.received_at) AS min_received_at
                FROM public.operational_alert_events p WHERE p.status = 'firing' GROUP BY p.source, p.alertname ) open_names
              JOIN public.operational_alert_events r
                ON r.source = open_names.source
               AND r.alertname = open_names.alertname
               AND r.last_received_at >= open_names.min_received_at - interval '1 hour'
             WHERE r.status = 'resolved' AND (r.payload ? 'resolves' OR r.payload ? 'resolves_event_ids') )
        SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.status = 'firing' AND ( EXISTS ( SELECT 1
              FROM public.operational_alert_events r WHERE r.source = f2.source AND r.event_key = f2.event_key || ':resolved'
               AND r.alertname = f2.alertname AND r.status = 'resolved' )
          OR (f2.source, f2.alertname, f2.event_key) IN ( SELECT n.source, n.alertname, n.event_key FROM named n
               WHERE n.event_key IS NOT NULL )
          OR (f2.source, f2.alertname, f2.id::text) IN ( SELECT n.source, n.alertname, e.id FROM named n CROSS JOIN LATERAL
               jsonb_array_elements_text( CASE WHEN jsonb_typeof(n.ids) = 'array' THEN n.ids ELSE '[]'::jsonb END ) e(id) ) )
        LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_twins = ROW_COUNT;
    UPDATE public.operational_alert_events f SET status = 'resolved', payload = f.payload || jsonb_build_object('root_cause_verified', false)
     WHERE f.id IN ( SELECT f2.id FROM public.operational_alert_events f2 WHERE f2.status = 'firing' AND f2.source IN (
            'club-arena.post-deploy-e2e', 'club-arena.deploy-monitoring', 'workers.deploy-error-poll', 'worldhub.deploy-monitor',
            'engine-crash-alarm', 'workers.scraper-watchdog', 'horse-exposure-watch', 'host-heartbeat' ) AND EXISTS ( SELECT 1
              FROM public.operational_alert_events r WHERE r.source = f2.source AND r.alertname = f2.alertname AND r.status = 'resolved'
               AND r.id <> f2.id AND COALESCE(r.last_received_at, r.received_at) >= f2.received_at ) LIMIT v_lim FOR UPDATE OF f2 SKIP LOCKED );
    GET DIAGNOSTICS v_streams = ROW_COUNT;
    PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
  EXCEPTION WHEN OTHERS THEN PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
    RAISE;
  END;
  RETURN jsonb_build_object( 'financial_resolved', v_fin, 'drift_resolved', v_drift, 'alertmanager_resolved', v_am,
    'engine_alerts_resolved', v_eng, 'explicit_twins_resolved', v_twins, 'single_stream_resolved', v_streams,
    'total_resolved', v_fin + v_drift + v_am + v_eng + v_twins + v_streams );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. public.ca_promo_profit_sweep_state.last_checked_at + sp_ca_promo_profit_hourly_sweep
-- ---------------------------------------------------------------------------
ALTER TABLE public.ca_promo_profit_sweep_state
  ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;

CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(
  IN p_budget_seconds integer DEFAULT 15
)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  -- SWEEP_CLOCK_20261225: set at the first player, so a slow list never uses up his turn.
  -- BUDGETED_LOOP_SIGNATURE_20261227: signature & fee activity checks run inside the budget loop.
  -- IDLE_CHECK_STAMP_20261227: stamp last_checked_at on idle skip so confirmed-idle accounts rest 10m.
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
     WHERE (
       k.club_id IS NULL
       OR k.valid_until <= clock_timestamp()
       OR k.computed_at <= clock_timestamp() - interval '6 hours'
       OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
       OR s.last_swept_at IS NULL
       OR s.last_checked_at IS NULL
       OR s.last_checked_at <= clock_timestamp() - interval '10 minutes'
     )
     ORDER BY
       COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC,
       (
         k.club_id IS NULL
         OR k.valid_until <= clock_timestamp()
         OR k.computed_at <= clock_timestamp() - interval '6 hours'
         OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
       ) DESC,
       COALESCE(s.last_checked_at, s.last_swept_at) NULLS FIRST,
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
      UPDATE public.ca_promo_profit_sweep_state
         SET last_checked_at = clock_timestamp()
       WHERE club_id = r.club_id AND user_id = r.user_id;
      COMMIT;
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
        (club_id, user_id, last_swept_at, last_checked_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(), clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at   = EXCLUDED.last_swept_at,
            last_checked_at = EXCLUDED.last_checked_at,
            last_ms         = EXCLUDED.last_ms,
            last_error      = EXCLUDED.last_error;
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
               SET last_swept_at = clock_timestamp(),
                   last_checked_at = clock_timestamp()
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

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Post-image verification + probes
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v_retire text := md5(pg_get_functiondef('public.fn_ca_retire_welcome_certification_club(uuid,text)'::regprocedure));
  v_mirror text := md5(pg_get_functiondef('smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure));
BEGIN
  IF v_retire <> '1013e060cdf70904619733682a6bffbb' THEN
    RAISE EXCEPTION 'POSTIMAGE_MISMATCH fn_ca_retire_welcome_certification_club: got %', v_retire;
  END IF;
  IF v_mirror <> 'a1758e9c03999b38e19dcc0f77853e72' THEN
    RAISE EXCEPTION 'POSTIMAGE_MISMATCH reconcile_stale_operational_alert_mirrors: got %', v_mirror;
  END IF;
END
$post$;

-- @probe-for: public.fn_ca_retire_welcome_certification_club
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  IF to_regclass('public.club_welcome_reset_receipts') IS NOT NULL
     AND to_regclass('public.tournament_schedule_spawns') IS NOT NULL
     AND to_regclass('public.club_welcome_package_items') IS NOT NULL
     AND to_regprocedure('public.fn_ca_retire_certification_club(uuid,text)') IS NOT NULL THEN
    v_res := public.fn_ca_retire_welcome_certification_club(
      '00000000-0000-0000-0000-000000000000'::uuid,
      'migration_probe'
    );
    IF v_res IS NULL THEN
      RAISE EXCEPTION 'PROBE_FAILED fn_ca_retire_welcome_certification_club returned NULL';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: smarter_private.reconcile_stale_operational_alert_mirrors
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  IF to_regclass('public.operational_alert_events') IS NOT NULL THEN
    v_res := smarter_private.reconcile_stale_operational_alert_mirrors(1);
    IF v_res IS NULL OR NOT (v_res ? 'total_resolved') THEN
      RAISE EXCEPTION 'PROBE_FAILED reconcile_stale_operational_alert_mirrors returned %', v_res;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
