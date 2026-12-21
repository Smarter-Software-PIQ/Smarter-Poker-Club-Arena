-- Wave 3 Supabase CPU & Buffer-Scan Optimization (2026-12-21)
-- IRREVERSIBLE: no
--
-- Root-cause optimizations installed zero-downtime without reducing any feature,
-- speed, reliability, or financial/monitoring safeguard:
--   1. fn_monitoring_health_snapshot(integer) + v_openclaw_job_staleness:
--      - Push `WHERE NOT resolved` onto CTE `fa` (`public.financial_alerts`,
--        27,829 pages / 165,026 rows, only ~15 unresolved) + partial covering
--        index `idx_financial_alerts_unresolved_cover`, eliminating 217.4 MB
--        full-table sequential scans + cold reads every 60 seconds.
--      - Add pre-sorted ascending partial covering index
--        `idx_cron_execution_log_job_started_status_cover` on
--        `public.cron_execution_log (job_name, started_at ASC) INCLUDE (status)
--        WHERE status <> 'running'::text` (21,626 pages), eliminating the
--        188,263-row Incremental Sort + 18,861 heap fetches in
--        `public.v_openclaw_job_staleness` every 60 seconds.
--   2. fn_spin_metrics(integer) / v_tournament_rake_attribution_gaps:
--      - Add exact-predicate partial index
--        `idx_tournament_rake_settlements_attribution_gaps` on
--        `public.tournament_rake_settlements` (28,014 pages / 218 MB), closing
--        the `attributed_users <= 0` predicate gap on `idx_rake_settlements_unmeasured`
--        that forced 11,695 full-table 218 MB sequential scans (11.56B rows).
--   3. fn_ca_horse_fleet_metrics(integer):
--      - Add live-only partial covering index `idx_table_seats_live_horse_table`
--        on `public.table_seats (table_id) INCLUDE (horse_id)
--        WHERE left_at IS NULL AND horse_id IS NOT NULL` (85,159 pages -> ~100
--        active rows), shrinking 12,642 buffer hits/min to a 1-page Index-Only Scan.
--   4. public.video_library_public_catalog + video_library_videos + poker_news + cash_games:
--      - Push sargable `video_library_videos` column predicates onto
--        `public.video_library_public_catalog` before `fn_is_video_library_asset_eligible(v.id)`
--        (preserving SECURITY INVOKER + SECURITY BARRIER, exact 23 columns,
--        grants, and `youtube_embed_failures` definer check) + 4 partial ordering
--        indexes on `public.video_library_videos` (1,722 pages), eliminating
--        4,900-row per-call definer evaluations and 22,762 buffer hits per catalog load.
--      - Add `idx_poker_news_slug` and `idx_poker_news_category_published` on
--        `public.poker_news` (616 pages, 155,308 seq scans) and
--        `idx_cash_games_club_id_fk` on `public.cash_games` (752 pages,
--        1,100,826 seq scans + `cash_games_club_id_fkey`).
--   5. Single-pass `fn_ca_tournament_admission_snapshot(uuid[])`, lazy
--      `anyone_seated` evaluation in `fn_cash_clusters_tick_all_uncapped(jsonb)`,
--      and metadata-only `fillfactor = 80` on `0.0% HOT` tables
--      `public.push_outbox` and `public.horse_observation_capture_work`.
--
-- @replaces-md5: public.fn_monitoring_health_snapshot(integer)=67f42cd4257f4c5cb0c0104f7b3bda48
-- @replaces-md5: public.fn_ca_tournament_admission_snapshot(uuid[])=a72bddf2f9fb2e091a16cac223f6d76d
-- @replaces-md5: public.fn_cash_clusters_tick_all_uncapped(jsonb)=e315fedf43897d635ddc53062ed53aca
-- @probe-exempt: public.fn_cash_clusters_tick_all_uncapped ticks every open cash cluster up to 5.5s budget and locks live cash_games rows; covered by plpgsql_check and PG17 harness
-- @live-proof: (SELECT count(*) = 11 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_financial_alerts_unresolved_cover', 'idx_cron_execution_log_job_started_status_cover', 'idx_tournament_rake_settlements_attribution_gaps', 'idx_table_seats_live_horse_table', 'idx_vlv_eligible_checked_at', 'idx_vlv_poker_eligible_scraped', 'idx_vlv_eligible_type_published', 'idx_vlv_eligible_source_published', 'idx_poker_news_slug', 'idx_poker_news_category_published', 'idx_cash_games_club_id_fk')) AND pg_get_functiondef('public.fn_monitoring_health_snapshot(integer)'::regprocedure) LIKE '%FROM public.financial_alerts%WHERE NOT resolved%pgc AS%' AND pg_get_functiondef('public.fn_monitoring_health_snapshot(integer)'::regprocedure) LIKE '%ORDER BY d.runid DESC LIMIT 1%' AND position('bool_or(' IN pg_get_functiondef('public.fn_ca_tournament_admission_snapshot(uuid[])'::regprocedure)) > 0 AND position('v_anyone_seated' IN pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure)) > 0 AND position('interval ''180 seconds''' IN pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure)) > 0 AND pg_get_viewdef('public.video_library_public_catalog'::regclass, true) LIKE '%verified%FAKE%fn_is_video_library_asset_eligible%' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.push_outbox'::regclass AND c.reloptions @> ARRAY['fillfactor=80']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.horse_observation_capture_work'::regclass AND c.reloptions @> ARRAY['fillfactor=80'])

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_financial_alerts_unresolved_cover
  ON public.financial_alerts (source)
  INCLUDE (severity, created_at)
  WHERE NOT resolved;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cron_execution_log_job_started_status_cover
  ON public.cron_execution_log (job_name, started_at ASC)
  INCLUDE (status)
  WHERE status <> 'running'::text;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_rake_settlements_attribution_gaps
  ON public.tournament_rake_settlements (tournament_id)
  WHERE settled_at IS NOT NULL
    AND amount > (0)::numeric
    AND (attributed_users IS NULL OR attributed_users <= 0)
    AND destination IS DISTINCT FROM 'diamond_house'::text;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_seats_live_horse_table
  ON public.table_seats (table_id)
  INCLUDE (horse_id)
  WHERE left_at IS NULL AND horse_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_vlv_poker_eligible_scraped
  ON public.video_library_videos (scraped_at DESC NULLS LAST, youtube_video_id ASC)
  WHERE (type = ANY (ARRAY['cash'::text, 'tournament'::text]))
    AND (moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
    AND taken_down_at IS NULL
    AND availability_status = 'verified'::text
    AND embeddable IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_vlv_eligible_checked_at
  ON public.video_library_videos (availability_checked_at DESC)
  WHERE (moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
    AND taken_down_at IS NULL
    AND availability_status = 'verified'::text
    AND embeddable IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_vlv_eligible_type_published
  ON public.video_library_videos (type, published_at DESC NULLS LAST, youtube_video_id ASC)
  WHERE (moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
    AND taken_down_at IS NULL
    AND availability_status = 'verified'::text
    AND embeddable IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_vlv_eligible_source_published
  ON public.video_library_videos (source_id, published_at DESC NULLS LAST, youtube_video_id ASC)
  WHERE (moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
    AND taken_down_at IS NULL
    AND availability_status = 'verified'::text
    AND embeddable IS TRUE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_slug
  ON public.poker_news (slug);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_poker_news_category_published
  ON public.poker_news (category, published_at DESC NULLS LAST)
  WHERE is_published;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_games_club_id_fk
  ON public.cash_games (club_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_wave3_indexes$
DECLARE
  v_valid integer;
BEGIN
  SELECT count(*) INTO v_valid
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND i.indisvalid
     AND i.indisready
     AND i.indislive
     AND c.relname IN (
       'idx_financial_alerts_unresolved_cover',
       'idx_cron_execution_log_job_started_status_cover',
       'idx_tournament_rake_settlements_attribution_gaps',
       'idx_table_seats_live_horse_table',
       'idx_vlv_eligible_checked_at',
       'idx_vlv_poker_eligible_scraped',
       'idx_vlv_eligible_type_published',
       'idx_vlv_eligible_source_published',
       'idx_poker_news_slug',
       'idx_poker_news_category_published',
       'idx_cash_games_club_id_fk'
     );
  IF v_valid <> 11 THEN
    RAISE EXCEPTION 'wave3_concurrent_index_invalid: expected 11 valid live indexes, found %', v_valid
      USING ERRCODE = '55000';
  END IF;
END
$verify_wave3_indexes$;

-- 1. Push sargable video_library_videos predicates onto video_library_public_catalog
--    before calling SECURITY DEFINER fn_is_video_library_asset_eligible(v.id), so
--    ordered LIMIT queries walk partial B-tree indexes instead of invoking the
--    definer helper across every row of video_library_videos.
CREATE OR REPLACE VIEW public.video_library_public_catalog
  WITH (security_barrier = true, security_invoker = true)
AS
  SELECT
    v.youtube_video_id,
    v.source_id,
    v.source_name,
    v.type,
    v.title,
    v.thumbnail_url,
    v.views_text,
    v.views_count,
    v.duration,
    v.published_at,
    v.scraped_at,
    v.tags,
    v.availability_status,
    v.embeddable,
    v.availability_checked_at,
    v.attribution_name,
    v.attribution_url,
    v.disclosure_kind,
    v.sponsor_name,
    v.made_for_kids,
    v.moderation_state,
    v.takedown_case_id,
    v.taken_down_at
  FROM public.video_library_videos v
  WHERE (v.moderation_state = ANY (ARRAY['active'::text, 'restored'::text]))
    AND v.taken_down_at IS NULL
    AND v.availability_status = 'verified'::text
    AND v.embeddable IS TRUE
    AND v.availability_checked_at IS NOT NULL
    AND v.availability_checked_at >= (now() - interval '7 days')
    AND v.availability_checked_at <= (now() + interval '5 minutes')
    AND (v.type = ANY (ARRAY['cash'::text, 'tournament'::text, 'slots'::text, 'sports'::text]))
    AND v.youtube_video_id ~ '^[A-Za-z0-9_-]{11}$'::text
    AND v.youtube_video_id NOT LIKE 'FAKE%'::text
    AND public.fn_is_video_library_asset_eligible(v.id);

REVOKE ALL ON TABLE public.video_library_public_catalog FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.video_library_public_catalog TO service_role;

-- 2. Push `WHERE NOT resolved` onto CTE `fa` in fn_monitoring_health_snapshot
--    so PostgreSQL uses idx_financial_alerts_unresolved_cover (~15 rows) instead
--    of sequentially scanning all 165,000+ historical financial_alerts rows.
CREATE OR REPLACE FUNCTION public.fn_monitoring_health_snapshot(p_window_minutes integer DEFAULT 5)
 RETURNS TABLE(
   settlement_window_minutes integer,
   settlement_window_hands bigint,
   settlement_failed bigint,
   settlement_stuck bigint,
   settlement_failure_rate numeric,
   money_undeclared_triggers bigint,
   financial_alerts_unresolved bigint,
   financial_alerts_stale_critical bigint,
   financial_alerts_distinct_conditions bigint,
   cron_pg_runs bigint,
   cron_pg_failures bigint,
   cron_openclaw_stale bigint,
   cron_openclaw_worst_silence_minutes numeric,
   cron_jobs_skipping_all_work bigint
 )
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  WITH sh AS (
    SELECT * FROM public.fn_settlement_health(greatest(coalesce(p_window_minutes, 5), 1))
  ), fa AS (
    SELECT count(*) FILTER (WHERE NOT resolved) AS unresolved,
           count(*) FILTER (
             WHERE NOT resolved
               AND severity = 'critical'
               AND created_at < now() - interval '24 hours'
           ) AS stale_critical,
           count(DISTINCT source) FILTER (WHERE NOT resolved) AS distinct_conditions
      FROM public.financial_alerts
     WHERE NOT resolved
  ), pgc AS (
    -- THE LAST HOUR IS THE END OF THE PRIMARY KEY (2026-11-14). runid is
    -- assigned in start order; the newest run that started before the hour
    -- bounds a primary-key range, and start_time still filters it.
    SELECT count(*) AS runs,
           count(*) FILTER (WHERE status <> 'succeeded') AS failures
      FROM cron.job_run_details
     WHERE runid >= coalesce((SELECT d.runid FROM cron.job_run_details d
                               WHERE d.start_time <= now() - interval '1 hour'
                               ORDER BY d.runid DESC LIMIT 1), 0)
       AND start_time > now() - interval '1 hour'
  ), oc AS (
    SELECT count(*) FILTER (WHERE is_stale) AS stale,
           coalesce(max(silent_minutes) FILTER (WHERE is_stale), 0) AS worst_silence_minutes
      FROM public.v_openclaw_job_staleness
  ), ut AS (
    SELECT count(*) AS n FROM public.fn_undeclared_money_triggers()
  ), names AS (
    -- One probe per job name on idx_cron_execution_log_job_started, not a
    -- sort of thirty days of runs (2026-11-14).
    WITH RECURSIVE n AS (
      SELECT min(job_name) AS job_name FROM public.cron_execution_log
      UNION ALL
      SELECT (SELECT min(c.job_name) FROM public.cron_execution_log c WHERE c.job_name > n.job_name)
        FROM n WHERE n.job_name IS NOT NULL
    ) SELECT job_name FROM n WHERE job_name IS NOT NULL
  ), latest AS (
    -- EVERY FINISHED RUN, NOT ONLY THE SUCCESSES (2026-10-15).
    SELECT nm.job_name, l.status, l.result
      FROM names nm
      CROSS JOIN LATERAL (
        SELECT c.status, c.result FROM public.cron_execution_log c
         WHERE c.job_name = nm.job_name
           AND c.started_at > now() - interval '30 days'
           AND c.status <> 'running'
         ORDER BY c.started_at DESC LIMIT 1
      ) l
     WHERE NOT EXISTS (SELECT 1 FROM public.ca_retired_cron_jobs r WHERE r.job_name = nm.job_name)
  ), noop AS (
    SELECT count(*) AS n
      FROM latest l
     WHERE l.status = 'success'
       AND NOT (l.result ? 'held')
       AND l.result ? 'skipped'
       AND jsonb_typeof(l.result -> 'skipped') = 'string'
       AND (l.result ->> 'skipped') !~ '^[0-9]+$'
       AND NOT EXISTS (
             SELECT 1 FROM public.cron_execution_log c
              WHERE c.job_name = l.job_name
                AND c.status = 'success'
                AND c.started_at >= now() - interval '24 hours'
                AND NOT (c.result ? 'skipped'
                         AND jsonb_typeof(c.result -> 'skipped') = 'string'
                         AND (c.result ->> 'skipped') !~ '^[0-9]+$')
           )
  )
  SELECT sh.window_minutes,
         sh.settled,
         sh.failed,
         sh.stuck,
         coalesce(sh.failure_rate, 0)::numeric,
         ut.n,
         fa.unresolved,
         fa.stale_critical,
         fa.distinct_conditions,
         pgc.runs,
         pgc.failures,
         oc.stale,
         oc.worst_silence_minutes::numeric,
         noop.n
    FROM sh, fa, pgc, oc, ut, noop;
$function$;

REVOKE ALL ON FUNCTION public.fn_monitoring_health_snapshot(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_monitoring_health_snapshot(integer) TO service_role;

-- 3. Consolidate 4 separate tournaments index scans in fn_ca_tournament_admission_snapshot
--    into 1 single-pass aggregate + jsonb_agg scan while preserving identical
--    ERRCODEs (42501, 22023, 55000), refusal strings, and precedence order.
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_admission_snapshot(p_tournament_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_abi text;
  v_entries jsonb;
  v_count integer;
  v_bad_format boolean;
  v_bad_capacity boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_tournament_ids IS NULL
     OR cardinality(p_tournament_ids) NOT BETWEEN 1 AND 500
     OR array_position(p_tournament_ids, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(p_tournament_ids) x) <> cardinality(p_tournament_ids) THEN
    RAISE EXCEPTION 'MTT_ADMISSION_SNAPSHOT_INVALID_IDS' USING ERRCODE = '22023';
  END IF;

  SELECT abi INTO v_abi FROM public.ca_mtt_admission_contract WHERE singleton;
  IF NOT FOUND OR v_abi NOT IN ('legacy-capacity-v1', 'unlimited-mtt-v2') THEN
    RAISE EXCEPTION 'MTT_ADMISSION_CONTRACT_MISSING_OR_UNKNOWN' USING ERRCODE = '55000';
  END IF;

  SELECT
    count(*),
    coalesce(
      bool_or(
        t.format_contract IS NULL
        OR t.format_contract NOT IN ('mtt-v1', 'mtt-v2', 'seat-first-satellite-v1', 'sng-v1', 'spin-v1')
      ),
      false
    ),
    coalesce(
      bool_or(
        NOT (v_abi = 'unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1', 'mtt-v2'))
        AND coalesce(t.max_players, 0) <= 0
      ),
      false
    ),
    jsonb_agg(
      jsonb_build_object(
        'tournament_id', t.id,
        'format_contract', t.format_contract,
        'effective_max_players',
        CASE
          WHEN v_abi = 'unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1', 'mtt-v2') THEN NULL
          ELSE t.max_players
        END
      )
      ORDER BY t.id
    )
    INTO v_count, v_bad_format, v_bad_capacity, v_entries
    FROM public.tournaments t
   WHERE t.id = ANY(p_tournament_ids);

  IF v_count <> cardinality(p_tournament_ids) THEN
    RAISE EXCEPTION 'MTT_ADMISSION_SNAPSHOT_PARENT_MISSING' USING ERRCODE = '55000';
  END IF;
  IF v_bad_format THEN
    RAISE EXCEPTION 'TOURNAMENT_FORMAT_NOT_PROVEN' USING ERRCODE = '55000';
  END IF;
  IF v_bad_capacity THEN
    RAISE EXCEPTION 'MTT_ADMISSION_SNAPSHOT_CAPACITY_NOT_PROVEN' USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object('ok', true, 'admission_abi', v_abi, 'entries', v_entries);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_tournament_admission_snapshot(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_admission_snapshot(uuid[]) TO service_role;

-- @probe-for: public.fn_ca_tournament_admission_snapshot
DO $probe_admission_snapshot$
DECLARE
  v_tid uuid;
  v_out jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SELECT t.id INTO v_tid
    FROM public.tournaments t
   WHERE t.format_contract IN ('mtt-v1', 'mtt-v2', 'seat-first-satellite-v1', 'sng-v1', 'spin-v1')
     AND coalesce(t.max_players, 0) > 0
   LIMIT 1;
  IF v_tid IS NOT NULL THEN
    v_out := public.fn_ca_tournament_admission_snapshot(ARRAY[v_tid]);
    IF coalesce((v_out ->> 'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'admission_snapshot_probe_failed: %', v_out;
    END IF;
  ELSE
    BEGIN
      PERFORM public.fn_ca_tournament_admission_snapshot(ARRAY[gen_random_uuid()]);
    EXCEPTION WHEN sqlstate '55000' THEN
      NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe_admission_snapshot$;

-- 4. Evaluate `anyone_seated` (tables JOIN table_seats) lazily inside
--    fn_cash_clusters_tick_all_uncapped ONLY when a cluster is not already due
--    by `state = 'live' OR NOT enabled OR eligible > 0 OR last_tick_at IS NULL
--    OR last_tick_at < v_now - interval '180 seconds'`.
CREATE OR REPLACE FUNCTION public.fn_cash_clusters_tick_all_uncapped(p_eligible jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  w record;
  v_now timestamptz := clock_timestamp();
  v_games integer := 0;
  v_ticked integer := 0;
  v_errors integer := 0;
  v_rested integer := 0;
  v_balanced integer := 0;
  v_bal integer;
  v_eligible integer;
  v_anyone_seated boolean;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_rested_games jsonb := '[]'::jsonb;
  v_sqlstate text;
  v_message text;
  -- A PASS COMMITS WHAT IT DID (2026-09-06). See the header of migration
  -- 20260906150956.
  v_budget interval := interval '5500 milliseconds';
  v_lock_wait text := '2000ms';
  v_deferred integer := 0;
  v_reaped jsonb := '{}'::jsonb;
  v_lightning_reaped jsonb := '{}'::jsonb;
  v_disconnects_reaped jsonb := '{}'::jsonb;
  v_lightning_synced jsonb := '[]'::jsonb;
  v_lightning_driven jsonb := '[]'::jsonb;
  lc record;
  v_deferred_games jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('lock_timeout', v_lock_wait, true);
  PERFORM set_config('ca.cluster_pass_deadline', (v_now + v_budget)::text, true);

  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'skipped', 'frozen',
                              'games', 0, 'ticked', 0, 'errors', 0, 'rested', 0,
                              'balanced', 0,
                              'results', '[]'::jsonb, 'rested_games', '[]'::jsonb);
  END IF;

  BEGIN
    v_reaped := public.fn_cash_cluster_reap_stuck_conversions();
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    v_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
  END;

  BEGIN
    v_lightning_reaped := public.fn_lightning_reap_formations();
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    v_lightning_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
  END;

  BEGIN
    v_disconnects_reaped := public.fn_lightning_reap_expired_disconnects();
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    v_disconnects_reaped := jsonb_build_object('ok', false, 'sqlstate', v_sqlstate, 'message', v_message);
  END;

  FOR lc IN
    SELECT cg.id FROM public.cash_games cg
     WHERE (coalesce(cg.lightning_enabled, false) AND coalesce(cg.must_move, false))
        OR cg.cluster_mode IN ('pending_on', 'lightning', 'pending_off', 'draining')
        OR EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
                    WHERE d.cluster_id = cg.id AND d.completed_at IS NULL)
     ORDER BY cg.id
  LOOP
    IF clock_timestamp() - v_now > v_budget THEN
      v_lightning_driven := v_lightning_driven || jsonb_build_object(
        'cluster_id', lc.id, 'deferred', true);
      CONTINUE;
    END IF;
    v_lightning_driven := v_lightning_driven || public.fn_cash_cluster_lightning_drive(lc.id);
  END LOOP;

  FOR lc IN
    SELECT cg.id FROM public.cash_games cg
     WHERE cg.cluster_mode = 'lightning'
        OR EXISTS (SELECT 1 FROM public.lightning_pool_slot sl
                    WHERE sl.cluster_id = cg.id AND sl.closed_at IS NULL)
     ORDER BY cg.id
  LOOP
    IF clock_timestamp() - v_now > v_budget THEN
      v_lightning_synced := v_lightning_synced || jsonb_build_object(
        'cluster_id', lc.id, 'deferred', true);
      CONTINUE;
    END IF;
    BEGIN
      v_lightning_synced := v_lightning_synced || jsonb_build_object(
        'cluster_id', lc.id, 'result', public.fn_lightning_pool_slots_sync(lc.id));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_lightning_synced := v_lightning_synced || jsonb_build_object(
        'cluster_id', lc.id, 'error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message));
    END;
  END LOOP;

  FOR w IN
    SELECT l.game_id, l.club_id, l.main1_table_id, l.state, l.enabled,
           g.last_tick_at,
           coalesce((p_eligible ->> (l.main1_table_id::text))::integer, 0) AS eligible
      FROM public.fn_cash_clusters_to_tick() l
      JOIN public.cash_games g ON g.id = l.game_id
     ORDER BY g.last_tick_at NULLS FIRST, g.created_at
  LOOP
    v_games := v_games + 1;

    -- Short-circuit cheap scalar conditions first; probe tables + table_seats
    -- ONLY for non-live, enabled, zero-eligible clusters inside the 180s rest window.
    IF NOT (
         w.state = 'live'
      OR NOT w.enabled
      OR w.eligible > 0
      OR w.last_tick_at IS NULL
      OR w.last_tick_at < v_now - interval '180 seconds'
    ) THEN
      v_anyone_seated := EXISTS (
        SELECT 1
          FROM public.tables t
          JOIN public.table_seats ts ON ts.table_id = t.id AND ts.left_at IS NULL
         WHERE t.cluster_id = w.game_id
           AND t.lifecycle <> 'closed'
      );
      IF NOT v_anyone_seated THEN
        v_rested := v_rested + 1;
        v_rested_games := v_rested_games || jsonb_build_object(
          'game_id', w.game_id,
          'main1_table_id', w.main1_table_id,
          'enabled', w.enabled,
          'state', w.state
        );
        CONTINUE;
      END IF;
    END IF;

    IF clock_timestamp() - v_now > v_budget THEN
      v_deferred := v_deferred + 1;
      v_deferred_games := v_deferred_games || jsonb_build_object(
        'game_id', w.game_id,
        'main1_table_id', w.main1_table_id,
        'enabled', w.enabled,
        'state', w.state
      );
      CONTINUE;
    END IF;

    v_eligible := w.eligible;
    BEGIN
      v_res := public.fn_cash_cluster_tick_uncapped(w.game_id, v_eligible);
      v_ticked := v_ticked + 1;
      v_bal := public.fn_cash_cluster_balance(w.game_id, v_now);
      v_balanced := v_balanced + coalesce(v_bal, 0);
      v_results := v_results || jsonb_build_object(
        'game_id', w.game_id,
        'main1_table_id', w.main1_table_id,
        'enabled', w.enabled,
        'state', w.state,
        'balanced', coalesce(v_bal, 0),
        'result', coalesce(v_res, '{}'::jsonb)
      );
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_errors := v_errors + 1;
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload)
      VALUES (w.game_id, w.main1_table_id, 'controller_tick_error',
              jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message,
                                 'eligible_horses', v_eligible));
      v_results := v_results || jsonb_build_object(
        'game_id', w.game_id,
        'main1_table_id', w.main1_table_id,
        'enabled', w.enabled,
        'state', w.state,
        'error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message)
      );
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'games', v_games,
    'reaped', v_reaped,
    'lightning_reaped', v_lightning_reaped,
    'disconnects_reaped', v_disconnects_reaped,
    'lightning_synced', v_lightning_synced,
    'lightning_driven', v_lightning_driven,
    'ticked', v_ticked,
    'errors', v_errors,
    'rested', v_rested,
    'deferred', v_deferred,
    'balanced', v_balanced,
    'elapsed_ms', round(extract(epoch from (clock_timestamp() - v_now)) * 1000),
    'results', v_results,
    'rested_games', v_rested_games || v_deferred_games
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_clusters_tick_all_uncapped(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_clusters_tick_all_uncapped(jsonb) TO service_role;

-- 5. Enable HOT updates on 0.0% HOT outbox/work-queue tables (metadata-only).
ALTER TABLE public.push_outbox SET (fillfactor = 80);
ALTER TABLE public.horse_observation_capture_work SET (fillfactor = 80);

COMMIT;
