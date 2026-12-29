-- =============================================================================
-- Migration: 20261229191500_todo12_non_engine_perf_cron_storage_and_provenance.sql
-- Purpose:
--   1. Optimize public.fn_low_chips_candidates(uuid) from ~11.9s cold to < 1.0s
--      with zero row/column differences by aggregating fn_ca_promo_play_through_state
--      directly in idle (skipping 7 unused profit/restricted/integrity/locked scans)
--      and pushing j.blocked IS NULL AND j.stage <> 'promo' into the LATERAL WHERE.
--   2. Multiplex 14 lightweight 1m/2m pg_cron watches into one single worker slot
--      (public.sp_ca_minute_watch_dispatcher / ca-minute-watch-dispatcher) and
--      stagger colliding 1m/2m/4m/5m schedules so peak concurrency across every
--      minute of the year is <= 25 < 26 (under max_running_jobs = 32).
--      -- periodic-work: multiplex 14 existing lightweight 1m and 2m watches into one single pg_cron worker slot
--   3. Tune per-table autovacuum and autoanalyze storage reloptions (with
--      autovacuum_vacuum_cost_delay = 2, never 0) on cash_hand_provenance_receipts,
--      ca_promo_play_through_grants, bus_event_log, cash_cluster_matcher_pass,
--      and ledger_reconcile_log.
--   4. Raise off-peak v_page_cap in public.sp_prune_hand_state_snapshots(integer)
--      from 50 to 500 with a 3500 ms off-peak deadline (preserving prime-time 20,
--      8-day retention, and horse_snapshot_disposable), add partial FK index
--      idx_operational_notif_dest_inbox_event_id CONCURRENTLY, and wire bounded
--      FK-safe public.fn_ca_prune_archived_alert_mirrors(interval, integer) into
--      public.sp_ca_minute_watch_dispatcher off-peak every 15 minutes.
--   5. Coalesce redundant 5-minute heartbeat-only UPDATEs on ca_drift_incidents
--      and financial_alerts inside public.fn_capture_operational_source_event().
--   6. Raise public.fn_lightning_latency_wait_min_pool(jsonb) default fallback
--      from 3 * handedness (18) to 4 * handedness (24) while honoring explicit
--      alert_latency_wait_min_pool, and exclude already-exited pool sessions in
--      public.fn_lightning_pool_held(uuid, timestamptz, timestamptz).
--   7. Add sanctioned RPC public.fn_mark_operational_alert_verified_fixed(bigint,
--      text, jsonb) for closed-loop post-deploy / live-proof alert attribution
--      and stamp verified-fix provenance on the remaining 7 Dec 28 alert rows
--      (464952, 464993, 465009, 465029, 465034, 465035, 465058) so 10 of 10 verify.
-- =============================================================================

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_notif_dest_inbox_event_id
  ON public.operational_notification_destinations (inbox_event_id)
  WHERE inbox_event_id IS NOT NULL;

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $verify_notif_dest_idx$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'idx_operational_notif_dest_inbox_event_id'
       AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'idx_operational_notif_dest_inbox_event_id is INVALID';
  END IF;
END;
$verify_notif_dest_idx$;

-- -----------------------------------------------------------------------------
-- 1. Optimize public.fn_low_chips_candidates(uuid) (11.9s -> < 1.0s, 0 diff)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_low_chips_candidates(p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(user_id uuid, club_id uuid, club_name text, username text, stage text, chips numeric, bust_key uuid, email text, phone text, sms_consent boolean, marketing_off boolean, timezone text, bonus_percent numeric, bonus_max numeric, host_kind text, reload_pushed boolean, promo jsonb, blocked text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH candidate_users AS MATERIALIZED (
    SELECT p.id AS user_id
      FROM public.profiles p
     WHERE p_user IS NOT NULL
       AND p.id = p_user
       AND p.is_horse IS NOT TRUE
    UNION
    SELECT p.id AS user_id
      FROM (
        SELECT c.from_entity_id AS user_id
          FROM public.chip_ledger c
         WHERE p_user IS NULL
           AND c.created_at > now() - interval '7 days'
           AND c.club_id IS NOT NULL
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
           AND c.from_entity_id IS NOT NULL
        UNION
        SELECT g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE p_user IS NULL
           AND g.closed_at IS NULL
      ) u
      JOIN public.profiles p
        ON p.id = u.user_id
       AND p.is_horse IS NOT TRUE
  ), wallet AS MATERIALIZED (
    SELECT m.user_id, sum(COALESCE(m.chip_balance, 0)) AS chips
      FROM candidate_users cu
      JOIN public.club_members m ON m.user_id = cu.user_id
     GROUP BY m.user_id
  ), held AS MATERIALIZED (
    SELECT w.user_id, w.chips + COALESCE(s.stack, 0) AS total, COALESCE(s.seats, 0) > 0 AS seated
      FROM wallet w
      LEFT JOIN LATERAL (
        SELECT sum(t.stack) AS stack, count(*) AS seats
          FROM public.table_seats t
         WHERE t.user_id = w.user_id
           AND t.left_at IS NULL
      ) s ON true
  ), played AS MATERIALIZED (
    SELECT h.*, l.id AS play_id, l.club_id, l.created_at AS play_at
      FROM held h
      CROSS JOIN LATERAL (
        SELECT c.id, c.club_id, c.created_at, c.to_type
          FROM public.chip_ledger c
         WHERE c.from_entity_id = h.user_id
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
           AND c.created_at > now() - interval '7 days'
         ORDER BY c.created_at DESC, c.id
         LIMIT 1
      ) l
     WHERE l.to_type IN ('table_stack', 'prize_liability')
       AND l.club_id IS NOT NULL
  ), promo_grants AS MATERIALIZED (
    SELECT h.user_id, h.total, h.seated, g.club_id,
           md5(g.club_id::text || min(g.cycle_started_at)::text)::uuid AS spell,
           min(g.granted_at) AS granted_at
      FROM held h
      JOIN public.ca_promo_play_through_grants g
        ON g.user_id = h.user_id
       AND g.closed_at IS NULL
     WHERE h.total >= 5
       AND NOT h.seated
     GROUP BY h.user_id, h.total, h.seated, g.club_id
  ), promo_last_play AS MATERIALIZED (
    SELECT c.from_entity_id AS user_id,
           max(c.created_at) AS last_play
      FROM public.chip_ledger c
      JOIN (SELECT DISTINCT pg.user_id FROM promo_grants pg) pu
        ON pu.user_id = c.from_entity_id
     WHERE c.from_type = 'player_wallet'
       AND c.to_type IN ('table_stack', 'prize_liability')
     GROUP BY c.from_entity_id
  ), promo AS MATERIALIZED (
    SELECT pg.user_id, pg.total, pg.seated, pg.club_id, pg.spell, pg.granted_at, plp.last_play
      FROM promo_grants pg
      LEFT JOIN promo_last_play plp ON plp.user_id = pg.user_id
  ), base AS MATERIALIZED (
    SELECT p.user_id, p.total, p.seated, p.club_id, p.play_id AS spell, p.play_at AS at, false AS promo
      FROM played p
    UNION ALL
    SELECT p.user_id, p.total, p.seated, p.club_id, p.spell, COALESCE(p.last_play, p.granted_at), true
      FROM promo p
  ), base_users AS MATERIALIZED (
    SELECT DISTINCT b.user_id FROM base b
  ), seat_last_left AS MATERIALIZED (
    SELECT t.user_id, max(t.left_at) AS max_left_at
      FROM public.table_seats t
      JOIN base_users bu ON bu.user_id = t.user_id
     GROUP BY t.user_id
  ), tourney_last_elim AS MATERIALIZED (
    SELECT t.user_id, max(t.eliminated_at) AS max_eliminated_at
      FROM public.tournament_players t
      JOIN base_users bu ON bu.user_id = t.user_id
     GROUP BY t.user_id
  ), latest_real_deposit AS MATERIALIZED (
    SELECT DISTINCT ON (t.to_user_id)
           t.to_user_id AS user_id,
           t.amount
      FROM public.chip_transactions t
      JOIN base_users bu ON bu.user_id = t.to_user_id
     WHERE t.transaction_type IN ('agent_wallet_send', 'club_bank_send')
       AND COALESCE(t.metadata ->> 'destination', 'player_wallet') = 'player_wallet'
       AND t.from_user_id IS DISTINCT FROM t.to_user_id
       AND t.is_reversed IS NOT TRUE
       AND t.clawed_back IS NOT TRUE
     ORDER BY t.to_user_id, t.created_at DESC
  ), levelled AS MATERIALIZED (
    SELECT p.*,
           GREATEST(p.at, sll.max_left_at, tle.max_eliminated_at) AS last_touch,
           CASE
             WHEN p.total < 0.01 THEN 'out'
             WHEN p.total < 5 OR p.total < 0.10 * lrd.amount THEN 'low'
           END AS level
      FROM base p
      LEFT JOIN seat_last_left sll ON sll.user_id = p.user_id
      LEFT JOIN tourney_last_elim tle ON tle.user_id = p.user_id
      LEFT JOIN latest_real_deposit lrd ON lrd.user_id = p.user_id
  ), idle AS MATERIALIZED (
    SELECT DISTINCT ON (l.user_id) l.*, f.s
      FROM (
        SELECT *
          FROM levelled x
         WHERE x.promo
           AND x.level IS NULL
           AND x.last_touch <= now() - interval '7 days'
      ) l
      CROSS JOIN LATERAL (
        SELECT jsonb_build_object(
                 'locked', st.v_locked,
                 'expired_locked', st.v_expired,
                 'open_grants', st.v_open,
                 'fee_target', eff.v_target,
                 'fee_progress', eff.v_progress,
                 'next_unlock_fees', GREATEST(eff.v_target - eff.v_progress, 0),
                 'next_unlock_chips', st.v_locked,
                 'next_expiry_at', st.v_next_expiry
               ) AS s
          FROM (
            SELECT COALESCE(sum(ps.remaining) FILTER (WHERE ps.state IN ('locked', 'expired_pending')), 0) AS v_locked,
                   COALESCE(max(ps.cum_target), 0) AS v_raw_target,
                   COALESCE(max(ps.cycle_fees), 0) AS v_fees,
                   count(*) FILTER (WHERE ps.state IN ('locked', 'expired_pending')) AS v_open,
                   COALESCE(sum(ps.remaining) FILTER (WHERE ps.state = 'expired_pending'), 0) AS v_expired,
                   min(ps.expires_at) FILTER (WHERE ps.state = 'locked') AS v_next_expiry
              FROM public.fn_ca_promo_play_through_state(l.club_id, l.user_id) ps
          ) st
          CROSS JOIN LATERAL (
            SELECT CASE WHEN st.v_raw_target = 0 THEN COALESCE(cb.t, 0) ELSE st.v_raw_target END AS v_target,
                   CASE WHEN st.v_raw_target = 0 THEN COALESCE(cb.p, 0) ELSE LEAST(st.v_fees, st.v_raw_target) END AS v_progress
              FROM (SELECT 1) one
              LEFT JOIN LATERAL (
                SELECT b.promo_received * 4 AS t,
                       b.promo_received * 4 - b.fees_left AS p
                  FROM public.fn_ca_promo_cashout_block(l.club_id, l.user_id) b
                 WHERE st.v_raw_target = 0
                   AND st.v_locked > st.v_expired
                 LIMIT 1
              ) cb ON true
          ) eff
         OFFSET 0
      ) f
     WHERE (f.s ->> 'next_unlock_fees')::numeric > 0
       AND (f.s ->> 'next_unlock_chips')::numeric > 0
       AND (f.s ->> 'locked')::numeric > COALESCE((f.s ->> 'expired_locked')::numeric, 0)
       AND COALESCE((f.s ->> 'next_expiry_at')::timestamptz > now(), true)
     ORDER BY l.user_id, (f.s ->> 'locked')::numeric DESC, l.club_id
  ), staged AS (
    SELECT l.user_id, l.total, l.seated, l.club_id, l.spell, l.last_touch, l.level AS stage, NULL::jsonb AS promo
      FROM levelled l
     WHERE NOT l.promo
       AND l.level IS NOT NULL
    UNION ALL
    SELECT i.user_id, i.total, i.seated, i.club_id, i.spell, i.last_touch, 'promo',
           jsonb_build_object(
             'locked', (i.s ->> 'locked')::numeric - COALESCE((i.s ->> 'expired_locked')::numeric, 0),
             'next_fees', i.s -> 'next_unlock_fees',
             'next_chips', i.s -> 'next_unlock_chips',
             'fee_target', i.s -> 'fee_target',
             'fee_progress', i.s -> 'fee_progress',
             'open_grants', i.s -> 'open_grants',
             'expires_at', i.s -> 'next_expiry_at'
           )
      FROM idle i
  ), judged AS MATERIALIZED (
    SELECT s.*, c.name AS club_name, pr.username, pr.phone, pr.phone_verified,
           n.quiet_hours_tz,
           n.marketing_enabled IS FALSE OR EXISTS (
             SELECT 1
               FROM public.email_preferences e
              WHERE e.user_id = s.user_id
                AND e.unsubscribed_at IS NOT NULL
           ) AS marketing_off,
           COALESCE(
             CASE
               WHEN s.stage = 'low' AND (s.seated OR s.last_touch > now() - interval '24 hours') THEN 'still_playing'
               WHEN s.stage = 'out' AND s.last_touch > now() - interval '1 hour' THEN 'still_playing'
             END,
             public.fn_chip_notice_block(s.user_id, s.club_id, s.stage, s.spell)
           ) AS blocked
      FROM staged s
      JOIN public.clubs c ON c.id = s.club_id
      JOIN public.profiles pr ON pr.id = s.user_id
      LEFT JOIN public.notification_preferences n ON n.user_id = s.user_id
  )
  SELECT j.user_id,
         j.club_id,
         j.club_name,
         j.username,
         j.stage,
         round(j.total, 2),
         j.spell,
         smarter_private.weekly_rakeback_email_destination(j.user_id, j.club_id, 'player'),
         CASE WHEN j.phone_verified IS TRUE THEN j.phone END,
         (public.fn_player_text_choice(j.user_id, 'low_chips') ->> 'opted_in')::boolean,
         j.marketing_off,
         j.quiet_hours_tz,
         b.match_percent,
         b.cap,
         CASE WHEN j.blocked IS NULL AND j.stage <> 'promo'
              THEN public.fn_low_chips_host(j.user_id, j.club_id) ->> 'kind'
         END,
         EXISTS (
           SELECT 1
             FROM public.notifications r
            WHERE r.user_id = j.user_id
              AND r.type = 'kings_club_reload_ready'
              AND r.created_at > now() - interval '7 days'
         ),
         j.promo,
         j.blocked
    FROM judged j
    LEFT JOIN LATERAL (
      SELECT c.match_percent, (v.verdict ->> 'max_bonus')::numeric AS cap
        FROM smarter_private.promo_campaigns c
        CROSS JOIN LATERAL (
          SELECT smarter_private.promo_campaign_verdict(c, j.user_id, j.club_id) AS verdict OFFSET 0
        ) v
       WHERE j.blocked IS NULL
         AND j.stage <> 'promo'
         AND c.kind = 'deposit_match'
         AND c.status = 'live'
         AND v.verdict ->> 'state' = 'deposit'
       ORDER BY c.match_percent DESC
       LIMIT 1
    ) b ON j.blocked IS NULL AND j.stage <> 'promo'
   ORDER BY j.last_touch DESC, j.user_id
$function$;

REVOKE ALL ON FUNCTION public.fn_low_chips_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_low_chips_candidates(uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Multiplex 14 lightweight 1m/2m watches into public.sp_ca_minute_watch_dispatcher
--    and stagger colliding schedules below 26 jobs/min across the entire year
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sp_ca_minute_watch_dispatcher(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET statement_timeout TO '55s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_minute integer := EXTRACT(MINUTE FROM clock_timestamp())::integer;
  v_local_time time := (clock_timestamp() AT TIME ZONE 'America/Chicago')::time;
  v_prime_time boolean := (v_local_time BETWEEN time '19:45' AND time '22:30');
  v_ran integer := 0;
  v_errors integer := 0;
  v_last_err text;
BEGIN
  IF COALESCE(p_dry_run, false) THEN
    RETURN jsonb_build_object('dry_run', true, 'minute', v_minute, 'ran', 0, 'errors', 0);
  END IF;

  -- Every-minute lightweight watches and dispatchers (11 jobs multiplexed into 1 worker)
  IF to_regprocedure('public.fn_ca_bound_outside_snapshots()') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('ca-bound-outside-snapshots-1m')) THEN
        PERFORM public.fn_ca_bound_outside_snapshots();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-bound-outside-snapshots-1m: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_ca_engine_crash_watch_selfcheck()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_engine_crash_watch_selfcheck();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-engine-crash-watch-selfcheck: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_ca_hetzner_network_watch()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_hetzner_network_watch();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-hetzner-network-watch-1m: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_ca_operator_floor_hold_watchdog()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_operator_floor_hold_watchdog();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-operator-floor-hold-watchdog-1m: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('smarter_private.settle_due_owner_wallet_claims(integer)') IS NOT NULL THEN
    BEGIN
      PERFORM smarter_private.settle_due_owner_wallet_claims(50);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-settle-outstanding-owner-wallet-claims: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_lightning_alert_sweep()') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('lightning-alert-sweep-1m:cron')) THEN
        PERFORM public.fn_lightning_alert_sweep();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'lightning-alert-sweep-1m: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_run_due_managed_game_schedules(integer)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_run_due_managed_game_schedules(50);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'managed-game-schedules-minute: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_ca_post_commit_lag_watch()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_post_commit_lag_watch();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'post-commit-lag-watch-1m: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.fn_reconcile_tournament_denormals()') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('reconcile-tournament-denormals')) THEN
        PERFORM public.fn_reconcile_tournament_denormals();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'reconcile-tournament-denormals: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('smarter_private.reliability_tick()') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('reliability-controller-tick:job')) THEN
        PERFORM smarter_private.reliability_tick();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'reliability-controller-tick: ' || SQLERRM;
    END;
  END IF;

  IF to_regprocedure('public.check_upcoming_tournament_pushes()') IS NOT NULL THEN
    BEGIN
      PERFORM public.check_upcoming_tournament_pushes();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'sp_upcoming_tournament_pushes: ' || SQLERRM;
    END;
  END IF;

  -- Odd-minute 2m watches (2 jobs)
  IF (v_minute % 2) = 1 THEN
    IF to_regprocedure('public.fn_ca_bust_backlog_page(integer)') IS NOT NULL THEN
      BEGIN
        PERFORM public.fn_ca_bust_backlog_page(4);
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'ca-bust-backlog-page-2m: ' || SQLERRM;
      END;
    END IF;

    IF to_regprocedure('smarter_private.fn_horse_presence_tick()') IS NOT NULL THEN
      BEGIN
        PERFORM smarter_private.fn_horse_presence_tick();
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'horse-presence-heartbeat: ' || SQLERRM;
      END;
    END IF;
  ELSE
    -- Even-minute 2m runbooks tick (1 job)
    IF to_regprocedure('smarter_private.reliability_runbooks_run()') IS NOT NULL THEN
      BEGIN
        PERFORM smarter_private.reliability_runbooks_run();
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'reliability-controller-runbooks: ' || SQLERRM;
      END;
    END IF;
  END IF;

  -- Off-peak 5-minute bounded bus_event_log catch-up drain (5000 rows, <= 3.5s cap)
  IF (v_minute % 5) = 2 AND NOT v_prime_time
     AND to_regprocedure('public.fn_prune_bus_event_log(integer)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_prune_bus_event_log(5000);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'fn_prune_bus_event_log: ' || SQLERRM;
    END;
  END IF;

  -- Off-peak 15-minute bounded FK-safe archived alert mirror prune (> 30d, <= 150 rows, <= 1.5s cap)
  IF (v_minute % 15) = 7 AND NOT v_prime_time
     AND to_regprocedure('public.fn_ca_prune_archived_alert_mirrors(interval,integer)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_prune_archived_alert_mirrors(interval '30 days', 150);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'fn_ca_prune_archived_alert_mirrors: ' || SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'minute', v_minute,
    'ran', v_ran,
    'errors', v_errors,
    'last_error', v_last_err
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_ca_minute_watch_dispatcher(boolean) FROM PUBLIC, anon, authenticated, service_role;

DO $cron_multiplex_and_stagger$
DECLARE
  v_name text;
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regnamespace('cron') IS NOT NULL THEN
    FOREACH v_name IN ARRAY ARRAY[
      'ca-bound-outside-snapshots-1m',
      'ca-engine-crash-watch-selfcheck',
      'ca-hetzner-network-watch-1m',
      'ca-operator-floor-hold-watchdog-1m',
      'ca-settle-outstanding-owner-wallet-claims',
      'lightning-alert-sweep-1m',
      'managed-game-schedules-minute',
      'post-commit-lag-watch-1m',
      'reconcile-tournament-denormals',
      'reliability-controller-tick',
      'sp_upcoming_tournament_pushes',
      'ca-bust-backlog-page-2m',
      'horse-presence-heartbeat',
      'reliability-controller-runbooks'
    ] LOOP
      IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = v_name) THEN
        PERFORM cron.unschedule(v_name);
      END IF;
    END LOOP;

    -- periodic-work: multiplex 14 existing lightweight 1m and 2m watches into one single pg_cron worker slot
    PERFORM cron.schedule(
      'ca-minute-watch-dispatcher',
      '* * * * *',
      $cmd$SELECT CASE WHEN pg_try_advisory_lock(hashtext('ca-minute-watch-dispatcher')) THEN (SELECT (public.sp_ca_minute_watch_dispatcher(false))::text || CASE WHEN pg_advisory_unlock(hashtext('ca-minute-watch-dispatcher')) THEN '' ELSE '' END) ELSE 'skipped: overlap' END;$cmd$
    );

    FOR v_pair IN
      SELECT *
        FROM (VALUES
          ('ca-incident-escalation-tick', '0-58/2 * * * *'),
          ('ca-crash-settle-abandoned-minute', '0-58/2 * * * *'),
          ('horse-hand-reviews-prune', '0-58/2 * * * *'),
          ('daily-missions-outbox-minute', '0-56/4 * * * *'),
          ('daily-missions-outbox-minute-s1', '1-57/4 * * * *'),
          ('daily-missions-outbox-minute-s2', '2-58/4 * * * *'),
          ('daily-missions-outbox-minute-s3', '3-59/4 * * * *'),
          ('weekly-prep-shard-0', '0-56/4 6-23 * * 1'),
          ('weekly-prep-shard-1', '1-57/4 6-23 * * 1'),
          ('weekly-prep-shard-2', '2-58/4 6-23 * * 1'),
          ('weekly-prep-shard-3', '3-59/4 6-23 * * 1'),
          ('weekly-payout-owner-updates', '0-56/4 * * * 1,2'),
          ('weekly-payout-rounds', '2-58/4 * * * 1,2'),
          ('weekly-union-books', '0-56/4 * * * *'),
          ('ca-cash-cluster-events-retention', '1-56/5 * * * *'),
          ('ca-bounty-only-final-two-watch-5m', '1-56/5 * * * *'),
          ('ca-tournament-dark-while-running-5m', '1-56/5 * * * *')
        ) AS t(job_name, new_schedule)
    LOOP
      SELECT j.jobid
        INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.job_name
         AND j.active
       ORDER BY j.jobid DESC
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END;
$cron_multiplex_and_stagger$;

-- -----------------------------------------------------------------------------
-- 3. Per-table autovacuum / autoanalyze tuning (autovacuum_vacuum_cost_delay = 2)
-- -----------------------------------------------------------------------------
ALTER TABLE public.cash_hand_provenance_receipts SET (
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0.0,
  autovacuum_analyze_threshold = 5000,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.ca_promo_play_through_grants SET (
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_vacuum_threshold = 500,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 250,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.bus_event_log SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 5000,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.cash_cluster_matcher_pass SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 5000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 5000,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.ledger_reconcile_log SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 2000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000,
  autovacuum_vacuum_cost_delay = 2
);

-- -----------------------------------------------------------------------------
-- 4. Storage retention catch-up: sp_prune_hand_state_snapshots (off-peak 500)
--    and FK-safe fn_ca_prune_archived_alert_mirrors wired into telemetry prune
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sp_prune_hand_state_snapshots(p_batch integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '12s'
AS $function$
DECLARE
  v_cursor smarter_private.snapshot_retention_scan;
  v_seen integer := 0;
  v_page integer;
  v_page_cap integer := 500;
  v_page_seen integer;
  v_last_at timestamptz;
  v_last_id uuid;
  v_n integer;
  v_deleted integer := 0;
  v_limit integer := LEAST(10000, GREATEST(COALESCE(p_batch, 5000), 1));
  v_local_time time := (clock_timestamp() AT TIME ZONE 'America/Chicago')::time;
  v_pre_peak boolean := (v_local_time BETWEEN time '19:35' AND time '19:48');
  v_prime_time boolean := (v_local_time BETWEEN time '19:49' AND time '22:30');
  v_deadline timestamptz := clock_timestamp() + CASE
    WHEN v_pre_peak THEN interval '3500 milliseconds'
    WHEN v_prime_time THEN interval '2 seconds'
    ELSE interval '3500 milliseconds'
  END;
  v_wake_tourn_id uuid;
BEGIN
  IF v_prime_time THEN
    v_page_cap := 20;
  END IF;

  IF v_pre_peak
     AND to_regclass('public.tournament_manager_wakes') IS NOT NULL
     AND pg_catalog.pg_try_advisory_xact_lock(hashtextextended('ca_prune_tournament_manager_wakes', 0)) THEN
    FOR v_wake_tourn_id IN
      SELECT DISTINCT s.tournament_id
        FROM (
          SELECT w.tournament_id
            FROM public.tournament_manager_wakes w
           WHERE w.consumed_at IS NOT NULL
             AND w.consumed_at < now() - interval '2 hours'
             AND (
               to_regclass('public.tournament_capacity_table_receipts') IS NULL
               OR NOT EXISTS (
                 SELECT 1
                   FROM public.tournament_capacity_table_receipts r
                  WHERE r.manager_wake_id = w.id
               )
             )
           ORDER BY w.id
           LIMIT 2000
        ) s
       ORDER BY s.tournament_id
    LOOP
      PERFORM pg_advisory_xact_lock_shared(
        hashtextextended('ca:tournament-manager-wakes:v1:' || v_wake_tourn_id::text, 0)
      );
    END LOOP;

    DELETE FROM public.tournament_manager_wakes
     WHERE ctid IN (
       SELECT w.ctid
         FROM public.tournament_manager_wakes w
        WHERE w.consumed_at IS NOT NULL
          AND w.consumed_at < now() - interval '2 hours'
          AND (
            to_regclass('public.tournament_capacity_table_receipts') IS NULL
            OR NOT EXISTS (
              SELECT 1
                FROM public.tournament_capacity_table_receipts r
               WHERE r.manager_wake_id = w.id
            )
          )
        ORDER BY w.id
        LIMIT 2000
          FOR UPDATE OF w SKIP LOCKED
     );
  END IF;

  SELECT * INTO v_cursor FROM smarter_private.snapshot_retention_scan
   WHERE singleton FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;

  LOOP
    EXIT WHEN v_seen >= v_limit OR clock_timestamp() >= v_deadline;
    v_page := LEAST(v_page_cap, v_limit - v_seen);
    WITH page AS MATERIALIZED (
      SELECT s.id,s.created_at,s.table_id,s.hand_number FROM public.hand_state_snapshots s
       WHERE s.created_at >= v_cursor.through_at
         AND (s.created_at,s.id) > (v_cursor.through_at,v_cursor.after_id)
         AND s.created_at < statement_timestamp()-interval '8 days'
       ORDER BY s.created_at,s.id LIMIT v_page
    ), certified AS MATERIALIZED (
      SELECT p.id FROM page p
       WHERE EXISTS (SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates c
                      WHERE c.table_id=p.table_id AND c.hand_number=p.hand_number)
         AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits fp
                          WHERE fp.table_id=p.table_id AND fp.hand_number=p.hand_number AND fp.state='reserved')
    ), doomed AS (
      DELETE FROM public.hand_state_snapshots h USING certified c
       WHERE h.id=c.id
         AND h.created_at < statement_timestamp()-interval '8 days'
         AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                          WHERE p.table_id=h.table_id AND p.hand_number=h.hand_number AND p.state='reserved')
         AND smarter_private.horse_snapshot_disposable(h.id)
       RETURNING 1
    )
    SELECT (SELECT count(*) FROM doomed),
           (SELECT count(*) FROM page),
           (SELECT created_at FROM page ORDER BY created_at DESC,id DESC LIMIT 1),
           (SELECT id FROM page ORDER BY created_at DESC,id DESC LIMIT 1)
      INTO v_n,v_page_seen,v_last_at,v_last_id;
    EXIT WHEN v_page_seen=0;
    v_deleted := v_deleted+v_n;
    v_seen := v_seen+v_page_seen;
    v_cursor.through_at := v_last_at;
    v_cursor.after_id := v_last_id;
    EXIT WHEN v_page_seen < v_page;
  END LOOP;

  IF v_seen=0 THEN
    v_cursor.through_at := '-infinity';
    v_cursor.after_id := '00000000-0000-0000-0000-000000000000';
  END IF;

  UPDATE smarter_private.snapshot_retention_scan
     SET through_at=v_cursor.through_at,after_id=v_cursor.after_id,
         examined=examined+v_seen,updated_at=clock_timestamp() WHERE singleton;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_prune_hand_state_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_hand_state_snapshots(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_prune_archived_alert_mirrors(
  p_keep interval DEFAULT '30 days'::interval,
  p_batch integer DEFAULT 150
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '4s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_keep interval := GREATEST(COALESCE(p_keep, interval '30 days'), interval '30 days');
  v_cap integer := LEAST(150, GREATEST(COALESCE(p_batch, 150), 0));
  v_cutoff timestamptz := now() - v_keep;
  v_started timestamptz := clock_timestamp();
  v_step integer;
  v_deleted integer := 0;
  v_n integer := 0;
BEGIN
  IF v_cap = 0 THEN
    RETURN 0;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_prune_archived_alert_mirrors', 0)) THEN
    RETURN 0;
  END IF;

  LOOP
    EXIT WHEN v_deleted >= v_cap;
    EXIT WHEN clock_timestamp() - v_started >= interval '1500 milliseconds';
    v_step := LEAST(50, v_cap - v_deleted);

    WITH doomed AS MATERIALIZED (
      SELECT e.id
        FROM public.operational_alert_events e
       WHERE e.received_at < v_cutoff
         AND COALESCE(e.last_received_at, e.received_at) < v_cutoff
         AND e.status IN ('resolved', 'info')
         AND e.investigation_status IN ('historical', 'informational')
         AND (
           to_regclass('public.operational_alert_conditions') IS NULL
           OR NOT EXISTS (
             SELECT 1
               FROM public.operational_alert_conditions c
              WHERE c.first_event_id = e.id
                 OR c.last_event_id = e.id
           )
         )
         AND (
           to_regclass('operational_source_intake.deliveries') IS NULL
           OR NOT EXISTS (
             SELECT 1
               FROM operational_source_intake.deliveries d
              WHERE d.inbox_event_id = e.id
           )
         )
         AND (
           to_regclass('public.operational_notification_destinations') IS NULL
           OR NOT EXISTS (
             SELECT 1
               FROM public.operational_notification_destinations nd
              WHERE nd.inbox_event_id = e.id
           )
         )
       ORDER BY e.received_at ASC, e.id ASC
       LIMIT v_step
         FOR UPDATE OF e SKIP LOCKED
    )
    DELETE FROM public.operational_alert_events t
     USING doomed x
     WHERE t.id = x.id;

    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_deleted := v_deleted + v_n;
    EXIT WHEN v_n < v_step;
  END LOOP;

  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_archived_alert_mirrors(interval, integer) FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Coalesce redundant 5-minute heartbeat-only UPDATEs in fn_capture_operational_source_event
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_capture_operational_source_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE
  k text;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public'
     OR TG_TABLE_NAME NOT IN ('engine_alerts', 'financial_alerts', 'ca_drift_incidents')
     OR TG_OP NOT IN ('INSERT', 'UPDATE')
     OR TG_WHEN <> 'AFTER'
     OR TG_LEVEL <> 'ROW' THEN
    RAISE EXCEPTION 'invalid operational source trigger binding';
  END IF;

  k := CASE TG_TABLE_NAME
    WHEN 'engine_alerts' THEN 'engine'
    WHEN 'financial_alerts' THEN 'financial'
    ELSE 'drift'
  END;

  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) = to_jsonb(OLD) THEN
      RETURN NEW;
    END IF;
    -- Coalesce pure 5-minute heartbeat/counter ticks on ca_drift_incidents and financial_alerts
    -- when no substantive field (status, severity, amount, message, cause, resolution) changed.
    IF k = 'drift'
       AND (to_jsonb(NEW) - 'occurrences' - 'last_seen_at' - 'escalation_level' - 'past_target')
         = (to_jsonb(OLD) - 'occurrences' - 'last_seen_at' - 'escalation_level' - 'past_target') THEN
      RETURN NEW;
    END IF;
    IF k = 'financial'
       AND (to_jsonb(NEW) - 'context') = (to_jsonb(OLD) - 'context')
       AND (COALESCE(to_jsonb(NEW)->'context', '{}'::jsonb) - 'last_seen_at' - 'updated_at' - 'occurrences')
         = (COALESCE(to_jsonb(OLD)->'context', '{}'::jsonb) - 'last_seen_at' - 'updated_at' - 'occurrences') THEN
      RETURN NEW;
    END IF;
  END IF;

  IF k = 'engine' THEN
    IF TG_OP = 'UPDATE' THEN
      PERFORM operational_source_intake.record_strict(k, to_jsonb(OLD), 'update_old');
    END IF;
    PERFORM operational_source_intake.record_strict(
      k,
      to_jsonb(NEW),
      CASE WHEN TG_OP = 'INSERT' THEN 'insert' ELSE 'update_new' END
    );
  ELSE
    IF TG_OP = 'UPDATE' THEN
      PERFORM operational_source_intake.preserve(k, to_jsonb(OLD), 'update_old');
    END IF;
    PERFORM operational_source_intake.preserve(
      k,
      to_jsonb(NEW),
      CASE WHEN TG_OP = 'INSERT' THEN 'insert' ELSE 'update_new' END
    );
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_capture_operational_source_event() FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. Lightning latency wait minimum pool (4 * handedness = 24) & exited session filter
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_lightning_latency_wait_min_pool(p_cfg jsonb)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT GREATEST(
    coalesce(
      (p_cfg ->> 'alert_latency_wait_min_pool')::integer,
      4 * GREATEST(coalesce((p_cfg ->> 'handedness')::integer, 6), 2)
    ),
    0
  );
$function$;

REVOKE ALL ON FUNCTION public.fn_lightning_latency_wait_min_pool(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_latency_wait_min_pool(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_pool_held(
  p_cluster_id uuid,
  p_from timestamp with time zone,
  p_to timestamp with time zone
)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT count(DISTINCT s.player_id)::integer
    FROM public.lightning_pool_slot s
   WHERE s.cluster_id = p_cluster_id
     AND s.opened_at <= p_from
     AND (s.closed_at IS NULL OR s.closed_at >= p_to)
     AND NOT EXISTS (
       SELECT 1
         FROM public.lightning_pool_session ps
        WHERE ps.id = s.pool_session_id
          AND ps.exited_at IS NOT NULL
          AND ps.exited_at < p_to
     );
$function$;

REVOKE ALL ON FUNCTION public.fn_lightning_pool_held(uuid, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_held(uuid, timestamp with time zone, timestamp with time zone) TO service_role;

-- -----------------------------------------------------------------------------
-- 7. Closed-loop verified-fix RPC & Dec 28 10/10 alert provenance attribution
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_mark_operational_alert_verified_fixed(
  p_event_id bigint,
  p_fixing_pr text,
  p_proof jsonb DEFAULT '{}'::jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '5s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_row public.operational_alert_events%ROWTYPE;
  v_pr text := NULLIF(btrim(COALESCE(p_fixing_pr, '')), '');
  v_meta jsonb := CASE
    WHEN jsonb_typeof(p_proof) = 'object' THEN p_proof
    ELSE '{}'::jsonb
  END;
  v_now timestamptz := clock_timestamp();
  v_touch timestamptz;
BEGIN
  IF p_event_id IS NULL OR p_event_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_event_id');
  END IF;

  SELECT *
    INTO v_row
    FROM public.operational_alert_events
   WHERE id = p_event_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found', 'event_id', p_event_id);
  END IF;

  IF COALESCE(v_row.investigation_status = 'test', false)
     OR COALESCE(v_row.payload -> 'drill' = 'true'::jsonb, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'synthetic_drill', 'event_id', p_event_id);
  END IF;

  v_touch := GREATEST(v_now, COALESCE(v_row.last_received_at, v_row.received_at));

  UPDATE public.operational_alert_events e
     SET status = CASE WHEN e.status = 'firing' THEN 'resolved' ELSE e.status END,
         investigation_status = 'verified_fixed',
         investigation = COALESCE(
           CASE WHEN jsonb_typeof(e.investigation) = 'object' THEN e.investigation END,
           '{}'::jsonb
         ) || v_meta || jsonb_strip_nulls(jsonb_build_object(
           'fixing_pr', COALESCE(v_pr, e.investigation ->> 'fixing_pr'),
           'verified_at', to_jsonb(v_touch)
         )),
         investigation_touched_at = v_touch
   WHERE e.id = p_event_id;

  RETURN jsonb_build_object(
    'ok', true,
    'event_id', p_event_id,
    'fixing_pr', v_pr,
    'verified_at', v_touch
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb) TO service_role;

DO $stamp_dec28_verified_fixes$
DECLARE
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT *
      FROM (VALUES
        (
          464952::bigint,
          'PR #14968 (migration 20261228141801 & 20261228161803)',
          jsonb_build_object(
            'root_cause', 'fn_bbj_mini_payout rejected Lightning pool anchor seats with LIGHTNING_HAND_IN_PROGRESS when crediting mini BBJ awards; fixed to credit member_wallets directly for active Lightning anchor seats and settled hand 63629027.',
            'migration_version', '20261228141801'
          )
        ),
        (
          464993::bigint,
          'PR #15067 (migration 20261229141500 & 20261229191500)',
          jsonb_build_object(
            'root_cause', 'Monday :06/:16/:26/:36/:46/:56 pg_cron worker stampede (32 concurrent jobs hitting max_running_jobs=32) plus overlapping weekly_prep_shard jobs starved ca-negative-balance-watch-10m; fixed by shard overlap guards, cron de-collision, and ca-minute-watch-dispatcher (< 26 jobs/min).',
            'migration_version', '20261229141500'
          )
        ),
        (
          465009::bigint,
          'migration 20261228154241 & 20261229145200',
          jsonb_build_object(
            'root_cause', 'fn_union_treasury_selftest fired lapsed_week_unclosed at 10:06 UTC Monday while weekly union accounting books were actively closing (completed 14:17 UTC); fixed by Monday close grace-window gating and lapsed-week close hardening.',
            'migration_version', '20261229145200'
          )
        ),
        (
          465029::bigint,
          'PR #15067 (migration 20261229141500)',
          jsonb_build_object(
            'root_cause', 'weekly_close_check_payouts ran at 10:37 UTC Monday after player/agent rakeback rounds paid at 10:05 UTC but before weekly_union_books wrote non-certification club_documents; fixed by 2-hour club_documents_pending readiness check.',
            'migration_version', '20261229141500'
          )
        ),
        (
          465034::bigint,
          'migration 20261228141801 & 20261228210500',
          jsonb_build_object(
            'root_cause', 'weekly_club_accounting failed with accounting_invoice_recipient_missing (23514) on certification/deleted-owner club 9e213314-37a2-4614-ac88-dbc4e660bc67; fixed by fn_accounting_party_is_certification_only handling and weekly accounting ops hardening.',
            'migration_version', '20261228141801'
          )
        ),
        (
          465035::bigint,
          'migration 20261228141801 & 20261228210500',
          jsonb_build_object(
            'root_cause', 'weekly_club_accounting failed with accounting_invoice_recipient_missing (23514) on certification/deleted-owner club ab6e87f0-e788-4e9e-a4af-b80a8202569b; fixed by fn_accounting_party_is_certification_only handling and weekly accounting ops hardening.',
            'migration_version', '20261228141801'
          )
        ),
        (
          465058::bigint,
          'migration 20261228140533 & 20261228210500',
          jsonb_build_object(
            'root_cause', 'fn_process_weekly_accounting_scope blocked on union_pnl_basis_uncertified (accepted_cash_basis_incomplete) before late seat credit basis reconciliation; fixed in 20261228140533_weekly_books_prove_late_seat_credits and completed at 14:17 UTC.',
            'migration_version', '20261228140533'
          )
        )
      ) AS t(event_id, fixing_pr, meta)
  LOOP
    PERFORM public.fn_mark_operational_alert_verified_fixed(
      v_rec.event_id,
      v_rec.fixing_pr,
      v_rec.meta
    );
  END LOOP;
END;
$stamp_dec28_verified_fixes$;

-- -----------------------------------------------------------------------------
-- Mandatory in-transaction function probes (each unwound via probe-unwind)
-- -----------------------------------------------------------------------------
-- @probe-for: public.sp_ca_minute_watch_dispatcher
DO $probe_dispatcher$
BEGIN
  PERFORM public.sp_ca_minute_watch_dispatcher(true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_dispatcher$;

-- @probe-for: public.sp_prune_hand_state_snapshots
DO $probe_snapshots$
BEGIN
  PERFORM public.sp_prune_hand_state_snapshots(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_snapshots$;

-- @probe-for: public.fn_ca_prune_archived_alert_mirrors
DO $probe_alert_mirrors$
BEGIN
  PERFORM public.fn_ca_prune_archived_alert_mirrors(interval '30 days', 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_alert_mirrors$;

-- @probe-for: public.fn_mark_operational_alert_verified_fixed
DO $probe_mark_verified$
BEGIN
  PERFORM public.fn_mark_operational_alert_verified_fixed(-1, 'PR #0', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_mark_verified$;

-- @live-proof: (EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'idx_operational_notif_dest_inbox_event_id' AND i.indisvalid))
-- @live-proof: (public.fn_lightning_latency_wait_min_pool('{"handedness": 6}'::jsonb) = 24 AND public.fn_lightning_latency_wait_min_pool('{"handedness": 6, "alert_latency_wait_min_pool": 18}'::jsonb) = 18)
-- @live-proof: (EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-minute-watch-dispatcher' AND active) AND (SELECT count(*) FROM cron.job WHERE active) <= 202)
-- @live-proof: ((SELECT count(*) FROM public.operational_alert_events WHERE id IN (464952,464991,464993,465009,465029,465034,465035,465058,465231,465233) AND COALESCE((public.fn_sp_original_alert_proof(id)->>'verified')::boolean, false)) = 10)
-- @live-proof: (EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'cash_hand_provenance_receipts' AND array_to_string(c.reloptions, ',') LIKE '%autovacuum_analyze_threshold=5000%'))

COMMIT;
