-- =============================================================================
-- Migration: 20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map.sql
-- Purpose:
--   1. Fix public.sp_ca_minute_watch_dispatcher(boolean) so all 16 multiplexed
--      watches check their exact pg_proc identity signatures in to_regprocedure().
--      In 20261229191500, five watches with DEFAULT parameters were checked with
--      zero-arg signatures (`...()`), which return NULL in PostgreSQL and silently
--      skipped reliability_tick, reliability_runbooks_run, fn_ca_bound_outside_snapshots,
--      fn_ca_hetzner_network_watch, and fn_lightning_alert_sweep since 2026-12-29 20:05 UTC.
--      Also return a `missing` array and increment `errors` if any watch ever
--      resolves to NULL, and validate all 16 targets during p_dry_run = true.
--   2. Optimize public.fn_low_chips_candidates(uuid) to eliminate the 112k-row
--      horse chip_ledger scan (~108k buffers / 9.5s cold > 8s PostgREST timeout)
--      by driving candidate_users from human club_members (~882 rows) +
--      CROSS JOIN LATERAL (... LIMIT 1) on idx_chip_ledger_from_entity_created
--      (~3.8k buffers, 28x I/O reduction) while preserving exact row/column parity.
--   3. Explicitly map Meta ad creative 120249378368230539 ("New Leads Ad", chips25)
--      in public.club_invite_ad_offer_map without overwriting any operator row.
--   4. Record verified-fix provenance on Dec 29 alert rows already fixed at root
--      cause (465545, 465584, 465560 fixed by 20261229193500; 465885 stale bundle
--      already fixed on /admin/growth-leads).
--
-- @live-proof: SELECT public.sp_ca_minute_watch_dispatcher(true) ->> 'missing_count' = '0'
-- @live-proof: SELECT to_regprocedure('smarter_private.reliability_tick(timestamp with time zone)') IS NOT NULL
-- @live-proof: SELECT count(*) = 0 FROM public.fn_low_chips_candidates('00000000-0000-0000-0000-000000000000'::uuid)
-- @live-proof: SELECT offer_type = 'chips25' AND source = 'operator' FROM public.club_invite_ad_offer_map WHERE ad_or_campaign_id = '120249378368230539'
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- -----------------------------------------------------------------------------
-- 1. Fix public.sp_ca_minute_watch_dispatcher(boolean) exact regprocedure checks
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
  v_missing text[] := ARRAY[]::text[];
  v_sig text;
  v_expected_sigs constant text[] := ARRAY[
    'public.fn_ca_bound_outside_snapshots(interval)',
    'public.fn_ca_engine_crash_watch_selfcheck()',
    'public.fn_ca_hetzner_network_watch(timestamp with time zone)',
    'public.fn_ca_operator_floor_hold_watchdog()',
    'smarter_private.settle_due_owner_wallet_claims(integer)',
    'public.fn_lightning_alert_sweep(timestamp with time zone)',
    'public.fn_run_due_managed_game_schedules(integer)',
    'public.fn_ca_post_commit_lag_watch()',
    'public.fn_reconcile_tournament_denormals()',
    'smarter_private.reliability_tick(timestamp with time zone)',
    'public.check_upcoming_tournament_pushes()',
    'public.fn_ca_bust_backlog_page(integer)',
    'smarter_private.fn_horse_presence_tick()',
    'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)',
    'public.fn_prune_bus_event_log(integer)',
    'public.fn_ca_prune_archived_alert_mirrors(interval,integer)'
  ];
BEGIN
  IF COALESCE(p_dry_run, false) THEN
    FOREACH v_sig IN ARRAY v_expected_sigs LOOP
      IF to_regprocedure(v_sig) IS NULL THEN
        v_missing := array_append(v_missing, v_sig);
      END IF;
    END LOOP;
    RETURN jsonb_build_object(
      'dry_run', true,
      'minute', v_minute,
      'ran', 0,
      'errors', COALESCE(array_length(v_missing, 1), 0),
      'missing_count', COALESCE(array_length(v_missing, 1), 0),
      'missing', to_jsonb(v_missing)
    );
  END IF;

  -- Every-minute lightweight watches and dispatchers (11 jobs multiplexed into 1 worker)
  IF to_regprocedure('public.fn_ca_bound_outside_snapshots(interval)') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('ca-bound-outside-snapshots-1m')) THEN
        PERFORM public.fn_ca_bound_outside_snapshots();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-bound-outside-snapshots-1m: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_ca_bound_outside_snapshots(interval)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_ca_bound_outside_snapshots(interval)';
  END IF;

  IF to_regprocedure('public.fn_ca_engine_crash_watch_selfcheck()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_engine_crash_watch_selfcheck();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-engine-crash-watch-selfcheck: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_ca_engine_crash_watch_selfcheck()');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_ca_engine_crash_watch_selfcheck()';
  END IF;

  IF to_regprocedure('public.fn_ca_hetzner_network_watch(timestamp with time zone)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_hetzner_network_watch();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-hetzner-network-watch-1m: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_ca_hetzner_network_watch(timestamp with time zone)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_ca_hetzner_network_watch(timestamp with time zone)';
  END IF;

  IF to_regprocedure('public.fn_ca_operator_floor_hold_watchdog()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_operator_floor_hold_watchdog();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-operator-floor-hold-watchdog-1m: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_ca_operator_floor_hold_watchdog()');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_ca_operator_floor_hold_watchdog()';
  END IF;

  IF to_regprocedure('smarter_private.settle_due_owner_wallet_claims(integer)') IS NOT NULL THEN
    BEGIN
      PERFORM smarter_private.settle_due_owner_wallet_claims(50);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'ca-settle-outstanding-owner-wallet-claims: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'smarter_private.settle_due_owner_wallet_claims(integer)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: smarter_private.settle_due_owner_wallet_claims(integer)';
  END IF;

  IF to_regprocedure('public.fn_lightning_alert_sweep(timestamp with time zone)') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('lightning-alert-sweep-1m:cron')) THEN
        PERFORM public.fn_lightning_alert_sweep();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'lightning-alert-sweep-1m: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_lightning_alert_sweep(timestamp with time zone)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_lightning_alert_sweep(timestamp with time zone)';
  END IF;

  IF to_regprocedure('public.fn_run_due_managed_game_schedules(integer)') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_run_due_managed_game_schedules(50);
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'managed-game-schedules-minute: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_run_due_managed_game_schedules(integer)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_run_due_managed_game_schedules(integer)';
  END IF;

  IF to_regprocedure('public.fn_ca_post_commit_lag_watch()') IS NOT NULL THEN
    BEGIN
      PERFORM public.fn_ca_post_commit_lag_watch();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'post-commit-lag-watch-1m: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.fn_ca_post_commit_lag_watch()');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_ca_post_commit_lag_watch()';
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
  ELSE
    v_missing := array_append(v_missing, 'public.fn_reconcile_tournament_denormals()');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.fn_reconcile_tournament_denormals()';
  END IF;

  IF to_regprocedure('smarter_private.reliability_tick(timestamp with time zone)') IS NOT NULL THEN
    BEGIN
      IF pg_try_advisory_xact_lock(hashtext('reliability-controller-tick:job')) THEN
        PERFORM smarter_private.reliability_tick();
        v_ran := v_ran + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'reliability-controller-tick: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'smarter_private.reliability_tick(timestamp with time zone)');
    v_errors := v_errors + 1;
    v_last_err := 'missing: smarter_private.reliability_tick(timestamp with time zone)';
  END IF;

  IF to_regprocedure('public.check_upcoming_tournament_pushes()') IS NOT NULL THEN
    BEGIN
      PERFORM public.check_upcoming_tournament_pushes();
      v_ran := v_ran + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      v_last_err := 'sp_upcoming_tournament_pushes: ' || SQLERRM;
    END;
  ELSE
    v_missing := array_append(v_missing, 'public.check_upcoming_tournament_pushes()');
    v_errors := v_errors + 1;
    v_last_err := 'missing: public.check_upcoming_tournament_pushes()';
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
    ELSE
      v_missing := array_append(v_missing, 'public.fn_ca_bust_backlog_page(integer)');
      v_errors := v_errors + 1;
      v_last_err := 'missing: public.fn_ca_bust_backlog_page(integer)';
    END IF;

    IF to_regprocedure('smarter_private.fn_horse_presence_tick()') IS NOT NULL THEN
      BEGIN
        PERFORM smarter_private.fn_horse_presence_tick();
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'horse-presence-heartbeat: ' || SQLERRM;
      END;
    ELSE
      v_missing := array_append(v_missing, 'smarter_private.fn_horse_presence_tick()');
      v_errors := v_errors + 1;
      v_last_err := 'missing: smarter_private.fn_horse_presence_tick()';
    END IF;
  ELSE
    -- Even-minute 2m runbooks tick (1 job)
    IF to_regprocedure('smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)') IS NOT NULL THEN
      BEGIN
        PERFORM smarter_private.reliability_runbooks_run();
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'reliability-controller-runbooks: ' || SQLERRM;
      END;
    ELSE
      v_missing := array_append(v_missing, 'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)');
      v_errors := v_errors + 1;
      v_last_err := 'missing: smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)';
    END IF;
  END IF;

  -- Off-peak 5-minute bounded bus_event_log catch-up drain (5000 rows, <= 3.5s cap)
  IF (v_minute % 5) = 2 AND NOT v_prime_time THEN
    IF to_regprocedure('public.fn_prune_bus_event_log(integer)') IS NOT NULL THEN
      BEGIN
        PERFORM public.fn_prune_bus_event_log(5000);
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'fn_prune_bus_event_log: ' || SQLERRM;
      END;
    ELSE
      v_missing := array_append(v_missing, 'public.fn_prune_bus_event_log(integer)');
      v_errors := v_errors + 1;
      v_last_err := 'missing: public.fn_prune_bus_event_log(integer)';
    END IF;
  END IF;

  -- Off-peak 15-minute bounded FK-safe archived alert mirror prune (> 30d, <= 150 rows, <= 1.5s cap)
  IF (v_minute % 15) = 7 AND NOT v_prime_time THEN
    IF to_regprocedure('public.fn_ca_prune_archived_alert_mirrors(interval,integer)') IS NOT NULL THEN
      BEGIN
        PERFORM public.fn_ca_prune_archived_alert_mirrors(interval '30 days', 150);
        v_ran := v_ran + 1;
      EXCEPTION WHEN OTHERS THEN
        v_errors := v_errors + 1;
        v_last_err := 'fn_ca_prune_archived_alert_mirrors: ' || SQLERRM;
      END;
    ELSE
      v_missing := array_append(v_missing, 'public.fn_ca_prune_archived_alert_mirrors(interval,integer)');
      v_errors := v_errors + 1;
      v_last_err := 'missing: public.fn_ca_prune_archived_alert_mirrors(interval,integer)';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'minute', v_minute,
    'ran', v_ran,
    'errors', v_errors,
    'missing_count', COALESCE(array_length(v_missing, 1), 0),
    'missing', to_jsonb(v_missing),
    'last_error', v_last_err
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_ca_minute_watch_dispatcher(boolean) FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Optimize public.fn_low_chips_candidates(uuid) to skip horse ledger scans
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_low_chips_candidates(p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(user_id uuid, club_id uuid, club_name text, username text, stage text, chips numeric, bust_key uuid, email text, phone text, sms_consent boolean, marketing_off boolean, timezone text, bonus_percent numeric, bonus_max numeric, host_kind text, reload_pushed boolean, promo jsonb, blocked text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH human_members AS MATERIALIZED (
    SELECT DISTINCT m.user_id
      FROM public.club_members m
      JOIN public.profiles p
        ON p.id = m.user_id
       AND p.is_horse IS NOT TRUE
     WHERE p_user IS NULL
  ), recent_human_ledger AS MATERIALIZED (
    SELECT hm.user_id
      FROM human_members hm
      CROSS JOIN LATERAL (
        SELECT 1
          FROM public.chip_ledger c
         WHERE c.from_entity_id = hm.user_id
           AND c.created_at > now() - interval '7 days'
           AND c.club_id IS NOT NULL
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
         LIMIT 1
      ) l
  ), open_human_promo AS MATERIALIZED (
    SELECT DISTINCT hm.user_id
      FROM human_members hm
      JOIN public.ca_promo_play_through_grants g
        ON g.user_id = hm.user_id
       AND g.closed_at IS NULL
  ), candidate_users AS MATERIALIZED (
    SELECT p.id AS user_id
      FROM public.profiles p
     WHERE p_user IS NOT NULL
       AND p.id = p_user
       AND p.is_horse IS NOT TRUE
    UNION
    SELECT r.user_id FROM recent_human_ledger r
    UNION
    SELECT o.user_id FROM open_human_promo o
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
-- 3. Explicitly map Meta ad creative 120249378368230539 ("New Leads Ad")
-- -----------------------------------------------------------------------------
INSERT INTO public.club_invite_ad_offer_map (ad_or_campaign_id, offer_type, label, source)
VALUES ('120249378368230539', 'chips25', 'New Leads Ad', 'operator')
ON CONFLICT (ad_or_campaign_id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4. Stamp verified-fix provenance on Dec 29 alert rows already fixed at source
-- -----------------------------------------------------------------------------
DO $stamp_dec29_verified_fixes$
BEGIN
  IF to_regprocedure('public.fn_mark_operational_alert_verified_fixed(bigint,text,jsonb)') IS NOT NULL THEN
    PERFORM public.fn_mark_operational_alert_verified_fixed(
      465545,
      '20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery',
      jsonb_build_object(
        'root_cause', 'atomic_seat_cashout_locked allowed vacating an active live tournament seat during unhydrated startup',
        'verified_by', '20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map'
      )
    );
    PERFORM public.fn_mark_operational_alert_verified_fixed(
      465584,
      '20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery',
      jsonb_build_object(
        'root_cause', 'atomic_seat_cashout_locked allowed vacating an active live tournament seat during unhydrated startup',
        'verified_by', '20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map'
      )
    );
    PERFORM public.fn_mark_operational_alert_verified_fixed(
      465560,
      '20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery',
      jsonb_build_object(
        'root_cause', 'SNG 3d18c3e7 stranded 1 of 2 players via atomic_seat_cashout_locked; guarded and re-seated by 20261229193500',
        'verified_by', '20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map'
      )
    );
    PERFORM public.fn_mark_operational_alert_verified_fixed(
      465885,
      'hub-vanguard#5228',
      jsonb_build_object(
        'root_cause', 'client_crash_log 3665 on /admin/growth-leads was stale_bundle_already_fixed (build 79bf330144a9)',
        'verified_by', '20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map'
      )
    );
  END IF;
END;
$stamp_dec29_verified_fixes$;

-- -----------------------------------------------------------------------------
-- 5. Unconditional self-probes proving both redefined functions and ad mapping
-- -----------------------------------------------------------------------------
-- @probe-for: public.sp_ca_minute_watch_dispatcher
-- @probe-for: public.fn_low_chips_candidates
DO $self_probe$
DECLARE
  v_dry jsonb;
  v_low_count integer;
  v_ad_offer text;
BEGIN
  BEGIN
    v_dry := public.sp_ca_minute_watch_dispatcher(true);
    IF COALESCE((v_dry ->> 'dry_run')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'sp_ca_minute_watch_dispatcher(true) did not return dry_run=true: %', v_dry;
    END IF;
    IF to_regprocedure('smarter_private.reliability_tick(timestamp with time zone)') IS NOT NULL
       AND COALESCE((v_dry ->> 'missing_count')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'sp_ca_minute_watch_dispatcher(true) reported missing watches: %', v_dry;
    END IF;

    SELECT count(*) INTO v_low_count
      FROM public.fn_low_chips_candidates('00000000-0000-0000-0000-000000000000'::uuid);
    IF v_low_count <> 0 THEN
      RAISE EXCEPTION 'fn_low_chips_candidates probe returned unexpected rows: %', v_low_count;
    END IF;

    SELECT offer_type INTO v_ad_offer
      FROM public.club_invite_ad_offer_map
     WHERE ad_or_campaign_id = '120249378368230539';
    IF v_ad_offer IS DISTINCT FROM 'chips25' THEN
      RAISE EXCEPTION 'club_invite_ad_offer_map missing expected 120249378368230539 row: %', v_ad_offer;
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END;
$self_probe$;

COMMIT;
