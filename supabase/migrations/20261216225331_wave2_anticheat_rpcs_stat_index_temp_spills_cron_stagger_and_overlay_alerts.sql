-- 20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-16 22:53:31 UTC.
--
-- Wave 2 systemic reliability, performance, and hardening migration:
--
-- 1. Anti-cheat SQL RPCs (eliminating 22:30Z HTTP 500 statement timeouts and
--    49-61s multi-page PostgREST JSONB scans):
--    - public.detect_chip_dump_v1(timestamptz, timestamptz, integer): aggregates
--      up to 50,000 hands inside Postgres in 1.26s / 0 temp spills (vs 60.7s +
--      HTTP 500 PostgREST timeouts), returning exact ChipDumpAccumulator metrics.
--    - public.detect_bot_timing_v1(timestamptz, timestamptz, integer): computes
--      per-hand sorted action deltas via LATERAL inside Postgres in 2.43s /
--      0 temp spills (vs 49.1s / 569 MB global sort).
--
-- 2. ca_roll_hand_stats_forward() 145 GB physical read & 234s spike fix:
--    - Concurrent covering index idx_ca_hand_player_stat_user_asset_time on
--      public.ca_hand_player_stat (user_id, asset, created_at DESC, hand_id)
--      (442 MB / 56k pages) converts the retention >1000 count and row_number
--      delete from repeated heap fetches into an Index-Only Scan.
--
-- 3. Temp-file disk spill elimination (15+ GB cumulative) & 9x ratchet speedup:
--    - public.fn_ca_completed_without_a_champion(): materializes COMPLETED
--      tournaments lacking a winner row (via idx_tournament_players_winner_tourn)
--      BEFORE checking EXISTS(tournament_players), plus SET work_mem = '128MB'
--      -> cuts 15,208 ms / 5.41M buffers / 155 MB temp spill to 1,732 ms /
--      869k buffers / 0 temp spill.
--    - Scoped work_mem tuning (zero body changes; watched guards declared via
--      fn_ca_declare_guard_redefinition AFTER ALTER FUNCTION):
--      * public.fn_ca_ratchet_watch()           -> work_mem = '128MB'
--      * public.fn_ca_supply_snapshot()         -> work_mem = '128MB' [WATCHED]
--      * public.fn_ca_burnin_gate_tick()        -> work_mem = '64MB'  [WATCHED]
--      * public.fn_ca_midway_burnin_gate(int)   -> work_mem = '64MB'  [WATCHED]
--
-- 4. Autovacuum hygiene on unconfigured high-dead-tuple horse tables
--    (SHARE UPDATE EXCLUSIVE only):
--    - public.horse_mind_pairs (1.08M rows, 84k dead tuples, reloptions=null)
--    - smarter_private.horse_dealt_hole_cards (9.04M rows, 193k dead tuples, reloptions=null)
--
-- 5. pg_cron :00/:05/:10 thundering-herd stagger (synchronized in
--    docs/attestation/cron-roster.tsv; cuts simultaneous */5 & */10 starts on
--    :00 from 11 down to 2, preserving union-weekly-rakeback-close &
--    host-heartbeat-check).
--
-- 6. Receipt-backed HorseOverlayGuard settled-tournament closure (Class 5B):
--    - Extends public.fn_resolve_settled_financial_alerts(boolean, integer) to
--      close HorseOverlayGuard.guarantee_tracking_short and
--      HorseOverlayGuard.guarantee_exceeds_horse_supply warnings ONLY when the
--      referenced tournament_id reached CANCELLED or COMPLETED with both a
--      tournament_terminal_settlements receipt and zero-balance closed escrow.
--      Active/registering warnings stay open.
--
-- @replaces-md5: public.fn_ca_completed_without_a_champion()=962fc139f74e4840902d5a4655ac8f26
-- @replaces-md5: public.fn_ca_ratchet_watch()=0f48d0aa037b21bbda4d6f5bf84899a7
-- @replaces-md5: public.fn_ca_supply_snapshot()=d8ba80b8041d7af85e45991e1c57be8d
-- @replaces-md5: public.fn_ca_burnin_gate_tick()=21d385370bcb5030e10344959eb0d491
-- @replaces-md5: public.fn_ca_midway_burnin_gate(integer)=f2f051f4bb41485d1a45ed8ba979bfd5
-- @replaces-md5: public.fn_resolve_settled_financial_alerts(boolean,integer)=9d9f6db8c66b9cf45017c0148e842b9e
-- @probe-exempt: public.fn_ca_ratchet_watch config-only ALTER FUNCTION SET work_mem='128MB' (zero body change, 30s timeout > 12s install budget; exact pre/post MD5 pinned).
-- @probe-exempt: public.fn_ca_supply_snapshot config-only ALTER FUNCTION SET work_mem='128MB' (zero body change, full-ledger snapshot > install probe scope; exact pre/post MD5 pinned and guard redefinition declared).
-- @probe-exempt: public.fn_ca_burnin_gate_tick config-only ALTER FUNCTION SET work_mem='64MB' (zero body change, writes ca_gate_runs; exact pre/post MD5 pinned and guard redefinition declared).
-- @probe-exempt: public.fn_ca_midway_burnin_gate config-only ALTER FUNCTION SET work_mem='64MB' (zero body change, full 24h burn-in gate; exact pre/post MD5 pinned and guard redefinition declared).
-- @live-proof: EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'idx_ca_hand_player_stat_user_asset_time' AND i.indisvalid AND i.indisready AND i.indislive)
-- @live-proof: md5(pg_get_functiondef('public.detect_chip_dump_v1(timestamptz,timestamptz,integer)'::regprocedure)) = '244472276ce1211cb1f4e8b47d980fcc' AND has_function_privilege('service_role','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_chip_dump_v1(timestamptz,timestamptz,integer)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.detect_bot_timing_v1(timestamptz,timestamptz,integer)'::regprocedure)) = '155f499fe1f046c0e009e0331a774b61' AND has_function_privilege('service_role','public.detect_bot_timing_v1(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.detect_bot_timing_v1(timestamptz,timestamptz,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.detect_bot_timing_v1(timestamptz,timestamptz,integer)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_completed_without_a_champion()'::regprocedure)) = '3ec6a93277821a6512044ba22591d046' AND (SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_ca_completed_without_a_champion()'::regprocedure) @> ARRAY['work_mem=128MB']
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_ratchet_watch()'::regprocedure)) = '06fc236d6c8351d42ec5673e3ab6ce8d' AND md5(pg_get_functiondef('public.fn_ca_supply_snapshot()'::regprocedure)) = '07deaa729d418426b1afaba74729ed3e' AND md5(pg_get_functiondef('public.fn_ca_burnin_gate_tick()'::regprocedure)) = 'fd94a5c9fcd0fe6bc859573e05284b4a' AND md5(pg_get_functiondef('public.fn_ca_midway_burnin_gate(integer)'::regprocedure)) = '07d300acabc5156ed66c585d8952c8ae'
-- @live-proof: md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) = 'd0409b50e822df6f5fbce9b6c5752713' AND position('overlay_guard_settled' in pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'horse_mind_pairs' AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_vacuum_threshold=500']) AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'smarter_private' AND c.relname = 'horse_dealt_hole_cards' AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_vacuum_threshold=2000'])
-- @live-proof: NOT EXISTS (SELECT 1 FROM cron.job WHERE active AND jobname IN ('ca-engine-cutover-watch-5m','ca-mint-velocity-5m','ca-tournament-finished-not-completed-5m','post-commit-stranded-watchdog-5m','weekly-payout-readiness-0330','ca-escrow-ttl-sweep-10m','ca-merged-migration-install-watch-10m','ca-quick-reconcile-5m','ca-tournament-conservation-10m') AND schedule IN ('*/5 * * * *','*/10 * * * *'))

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_hand_player_stat_user_asset_time
  ON public.ca_hand_player_stat (user_id, asset, created_at DESC, hand_id);

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

-- =============================================================================
-- 0. Verify concurrent covering index built cleanly and validly
-- =============================================================================
DO $verify_idx$
DECLARE
  v_ok boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'idx_ca_hand_player_stat_user_asset_time'
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
  ) INTO v_ok;

  IF NOT v_ok THEN
    RAISE EXCEPTION 'concurrent index idx_ca_hand_player_stat_user_asset_time missing or invalid'
      USING ERRCODE = '55000';
  END IF;
END $verify_idx$;

-- =============================================================================
-- 0B. Fail-closed pre-image MD5 verification for all 6 modified functions
-- =============================================================================
DO $preimage$
DECLARE
  v_rec record;
  v_got text;
BEGIN
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('public.fn_ca_completed_without_a_champion()',                 '962fc139f74e4840902d5a4655ac8f26'),
      ('public.fn_ca_ratchet_watch()',                                '0f48d0aa037b21bbda4d6f5bf84899a7'),
      ('public.fn_ca_supply_snapshot()',                              'd8ba80b8041d7af85e45991e1c57be8d'),
      ('public.fn_ca_burnin_gate_tick()',                             '21d385370bcb5030e10344959eb0d491'),
      ('public.fn_ca_midway_burnin_gate(integer)',                    'f2f051f4bb41485d1a45ed8ba979bfd5'),
      ('public.fn_resolve_settled_financial_alerts(boolean,integer)', '9d9f6db8c66b9cf45017c0148e842b9e')
    ) AS t(sig, expected_md5)
  LOOP
    SELECT md5(pg_get_functiondef(v_rec.sig::regprocedure)) INTO v_got;
    IF v_got IS DISTINCT FROM v_rec.expected_md5 THEN
      RAISE EXCEPTION 'preimage_md5_mismatch for %: expected %, got %',
        v_rec.sig, v_rec.expected_md5, v_got
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- =============================================================================
-- 1. Anti-cheat SQL RPCs: detect_chip_dump_v1 & detect_bot_timing_v1
-- =============================================================================
CREATE OR REPLACE FUNCTION public.detect_chip_dump_v1(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 50000
)
RETURNS TABLE(
  giver text,
  receiver text,
  hands_together integer,
  giver_losses_to_receiver integer,
  net_transfer numeric,
  giver_total_hands integer,
  giver_total_wins integer,
  hands_scanned integer
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '30s'
SET work_mem TO '64MB'
AS $function$
  WITH recent_hands AS MATERIALIZED (
    SELECT h.id, h.players, h.winners
      FROM public.hand_history h
     WHERE h.created_at >= p_since
       AND h.created_at < p_until
       AND h.ended_at IS NOT NULL
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_max_hands, 50000), 1), 100000)
  ),
  scanned AS MATERIALIZED (
    SELECT count(*)::int AS total_scanned FROM recent_hands
  ),
  hand_winners AS MATERIALIZED (
    SELECT rh.id,
           rh.players,
           COALESCE(w.winner_ids, ARRAY[]::text[]) AS winner_ids
      FROM recent_hands rh
      LEFT JOIN LATERAL (
        SELECT array_agg(DISTINCT COALESCE(e->>'user_id', e->>'userId', e->>'id'))
                 FILTER (WHERE COALESCE(e->>'user_id', e->>'userId', e->>'id') IS NOT NULL) AS winner_ids
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(rh.winners) = 'array' THEN rh.winners ELSE '[]'::jsonb END
               ) e
      ) w ON true
  ),
  user_totals AS MATERIALIZED (
    SELECT uid,
           count(*)::int AS total_hands,
           count(*) FILTER (WHERE uid = ANY(hw.winner_ids))::int AS total_wins
      FROM hand_winners hw
      CROSS JOIN LATERAL (
        SELECT COALESCE(p->>'user_id', p->>'userId', p->>'id') AS uid
          FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(hw.players) = 'array' THEN hw.players ELSE '[]'::jsonb END
               ) p
      ) u
     WHERE u.uid IS NOT NULL
     GROUP BY uid
  ),
  pairs AS (
    SELECT COALESCE(p->>'user_id', p->>'userId', p->>'id') AS giver,
           hw.winner_ids[1] AS receiver,
           count(*)::int AS hands_together,
           count(*)::int AS giver_losses_to_receiver,
           sum(
             CASE WHEN jsonb_typeof(p->'chips_invested') = 'number'
                  THEN (p->>'chips_invested')::numeric
                  ELSE 0::numeric END
           ) AS net_transfer
      FROM hand_winners hw
      CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(hw.players) = 'array' THEN hw.players ELSE '[]'::jsonb END
           ) p
     WHERE cardinality(hw.winner_ids) = 1
       AND COALESCE(p->>'user_id', p->>'userId', p->>'id') IS NOT NULL
       AND COALESCE(p->>'user_id', p->>'userId', p->>'id') <> hw.winner_ids[1]
       AND CASE WHEN jsonb_typeof(p->'chips_invested') = 'number'
                THEN (p->>'chips_invested')::numeric
                ELSE 0::numeric END > 0
     GROUP BY 1, 2
    HAVING count(*) >= 5
  )
  SELECT pr.giver,
         pr.receiver,
         pr.hands_together,
         pr.giver_losses_to_receiver,
         pr.net_transfer,
         COALESCE(ut.total_hands, 0)::int AS giver_total_hands,
         COALESCE(ut.total_wins, 0)::int AS giver_total_wins,
         sc.total_scanned AS hands_scanned
    FROM pairs pr
    CROSS JOIN scanned sc
    LEFT JOIN user_totals ut ON ut.uid = pr.giver
   ORDER BY pr.net_transfer DESC, pr.hands_together DESC;
$function$;

REVOKE ALL ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_chip_dump_v1(timestamptz, timestamptz, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.detect_bot_timing_v1(
  p_since timestamptz,
  p_until timestamptz DEFAULT now(),
  p_max_hands integer DEFAULT 20000
)
RETURNS TABLE(
  user_id text,
  sample_count integer,
  mean_ms numeric,
  std_ms numeric,
  hands_scanned integer
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '30s'
SET work_mem TO '64MB'
AS $function$
  WITH recent_hands AS MATERIALIZED (
    SELECT h.id, h.actions
      FROM public.hand_history h
     WHERE h.created_at >= p_since
       AND h.created_at < p_until
       AND h.actions IS NOT NULL
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT LEAST(GREATEST(COALESCE(p_max_hands, 20000), 1), 100000)
  ),
  scanned AS MATERIALIZED (
    SELECT count(*)::int AS total_scanned FROM recent_hands
  ),
  deltas AS (
    SELECT d.user_id, d.delta
      FROM recent_hands rh
      CROSS JOIN LATERAL (
        SELECT x.user_id,
               x.ts - lag(x.ts) OVER (PARTITION BY x.user_id ORDER BY x.ts) AS delta
          FROM (
            SELECT COALESCE(a->>'user_id', a->>'userId', a->>'id') AS user_id,
                   CASE
                     WHEN jsonb_typeof(a->'timestamp') = 'number' THEN (a->>'timestamp')::numeric
                     WHEN jsonb_typeof(a->'ts') = 'number' THEN (a->>'ts')::numeric
                     WHEN jsonb_typeof(a->'time') = 'number' THEN (a->>'time')::numeric
                     ELSE NULL
                   END AS ts
              FROM jsonb_array_elements(
                     CASE WHEN jsonb_typeof(rh.actions) = 'array' THEN rh.actions ELSE '[]'::jsonb END
                   ) a
          ) x
         WHERE x.user_id IS NOT NULL AND x.ts IS NOT NULL
      ) d
     WHERE d.delta > 0 AND d.delta <= 90000
  )
  SELECT dl.user_id,
         count(*)::int AS sample_count,
         round(avg(dl.delta), 2) AS mean_ms,
         round(COALESCE(stddev_pop(dl.delta), 0), 2) AS std_ms,
         sc.total_scanned AS hands_scanned
    FROM deltas dl
    CROSS JOIN scanned sc
   GROUP BY dl.user_id, sc.total_scanned
  HAVING count(*) >= 50
     AND COALESCE(stddev_pop(dl.delta), 999999) < 150
   ORDER BY std_ms ASC, sample_count DESC;
$function$;

REVOKE ALL ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detect_bot_timing_v1(timestamptz, timestamptz, integer)
  TO service_role;

-- =============================================================================
-- 2. Temp-spill elimination & 9x ratchet speedup:
--    fn_ca_completed_without_a_champion + scoped work_mem on 4 hourly watches
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_ca_completed_without_a_champion()
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET work_mem TO '128MB'
AS $function$
  WITH no_winner AS MATERIALIZED (
    SELECT t.id
      FROM public.tournaments t
     WHERE t.status = 'COMPLETED'
       AND NOT EXISTS (
             SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = t.id AND tp.status = 'winner'
           )
  )
  SELECT count(*)::int
    FROM no_winner nw
   WHERE EXISTS (
           SELECT 1 FROM public.tournament_players tp
            WHERE tp.tournament_id = nw.id
         );
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_completed_without_a_champion()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_completed_without_a_champion()
  TO service_role;

ALTER FUNCTION public.fn_ca_ratchet_watch() SET work_mem = '128MB';
ALTER FUNCTION public.fn_ca_supply_snapshot() SET work_mem = '128MB';
ALTER FUNCTION public.fn_ca_burnin_gate_tick() SET work_mem = '64MB';
ALTER FUNCTION public.fn_ca_midway_burnin_gate(integer) SET work_mem = '64MB';

-- Declare the 3 watched guard redefinitions AFTER ALTER FUNCTION so
-- fn_ca_declare_guard_redefinition records the exact new post-image hashes.
DO $declare_guards$
BEGIN
  IF to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)') IS NOT NULL THEN
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_supply_snapshot',
      'migration 20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts'
    );
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_burnin_gate_tick',
      'migration 20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts'
    );
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_midway_burnin_gate',
      'migration 20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts'
    );
  END IF;
END $declare_guards$;

-- =============================================================================
-- 3. Autovacuum hygiene on high-dead-tuple unconfigured horse tables
--    (SHARE UPDATE EXCLUSIVE only)
-- =============================================================================
ALTER TABLE public.horse_mind_pairs
  SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_vacuum_threshold = 500,
    autovacuum_analyze_scale_factor = 0.02
  );

ALTER TABLE smarter_private.horse_dealt_hole_cards
  SET (
    autovacuum_vacuum_scale_factor = 0.02,
    autovacuum_vacuum_threshold = 2000,
    autovacuum_analyze_scale_factor = 0.02
  );

-- =============================================================================
-- 4. pg_cron thundering-herd stagger off :00/:05/:10
--    (Synchronized in docs/attestation/cron-roster.tsv; leaves
--     union-weekly-rakeback-close and host-heartbeat-check unchanged)
-- =============================================================================
DO $stagger_crons$
DECLARE
  v_rec record;
  v_jobid bigint;
BEGIN
  IF to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NULL THEN
    RETURN;
  END IF;

  FOR v_rec IN
    SELECT * FROM (VALUES
      ('ca-engine-cutover-watch-5m',            '1-59/5 * * * *'),
      ('ca-mint-velocity-5m',                   '2-59/5 * * * *'),
      ('ca-tournament-finished-not-completed-5m','3-59/5 * * * *'),
      ('post-commit-stranded-watchdog-5m',      '4-59/5 * * * *'),
      ('weekly-payout-readiness-0330',          '1-59/5 * * * *'),
      ('ca-escrow-ttl-sweep-10m',               '1-59/10 * * * *'),
      ('ca-merged-migration-install-watch-10m', '4-59/10 * * * *'),
      ('ca-quick-reconcile-5m',                 '8-59/10 * * * *'),
      ('ca-tournament-conservation-10m',        '9-59/10 * * * *')
    ) AS t(jobname, new_schedule)
  LOOP
    SELECT j.jobid INTO v_jobid
      FROM cron.job j
     WHERE j.jobname = v_rec.jobname
     LIMIT 1;
    IF v_jobid IS NOT NULL THEN
      PERFORM cron.alter_job(v_jobid, schedule => v_rec.new_schedule);
    END IF;
  END LOOP;
END $stagger_crons$;

-- =============================================================================
-- 5. fn_resolve_settled_financial_alerts(boolean, integer):
--    Add Class 5B (overlay_guard_settled) for HorseOverlayGuard warnings
--    backed by CANCELLED or COMPLETED + terminal receipt + zero-balance escrow.
-- =============================================================================
DO $patch_resolve_overlay$
DECLARE
  v_src text;
  v_new text;
  v_a1 text; v_r1 text;
  v_a2 text; v_r2 text;
  v_a3 text; v_r3 text;
  v_a4 text; v_r4 text;
BEGIN
  SELECT pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)
    INTO v_src;

  v_a1 := $a1$  v_ops       integer := 0;
  v_ops_ids   uuid[] := '{}';$a1$;
  v_r1 := $r1$  v_ops       integer := 0;
  v_ops_ids   uuid[] := '{}';
  v_overlay     integer := 0;
  v_overlay_ids uuid[] := '{}';$r1$;
  IF (length(v_src) - length(replace(v_src, v_a1, ''))) / length(v_a1) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_overlay anchor 1 count <> 1';
  END IF;
  v_new := replace(v_src, v_a1, v_r1);

  v_a2 := $a2$  -- CLASS 6: a proven finish refusal whose tournament has since finished. The$a2$;
  v_r2 := $r2$  -- CLASS 5B: pre-registration HorseOverlayGuard warnings whose tournament has
  -- since reached CANCELLED or COMPLETED with both its terminal settlement
  -- receipt and zero-balance closed escrow. Active/registering tournaments
  -- stay open.
  SELECT COALESCE(array_agg(id), '{}') INTO v_overlay_ids FROM (
    SELECT a.id
      FROM public.financial_alerts a, public.tournaments t
     WHERE a.resolved IS NOT TRUE
       AND a.severity = 'warning'
       AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                        'HorseOverlayGuard.guarantee_exceeds_horse_supply')
       AND t.id = CASE WHEN (a.context->>'tournament_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                       THEN (a.context->>'tournament_id')::uuid END
       AND (
             t.status = 'CANCELLED'
          OR (t.status = 'COMPLETED'
              AND EXISTS (SELECT 1 FROM public.tournament_terminal_settlements s
                           WHERE s.tournament_id = t.id)
              AND EXISTS (SELECT 1 FROM public.tournament_escrow e
                           WHERE e.tournament_id = t.id
                             AND e.terminal_closed_at IS NOT NULL
                             AND COALESCE(e.prize_balance, 0) = 0
                             AND COALESCE(e.bounty_balance, 0) = 0))
           )
     ORDER BY a.created_at, a.id
     LIMIT p_limit
  ) s;
  v_overlay := COALESCE(array_length(v_overlay_ids, 1), 0);

  IF p_apply THEN
    WITH overlay_changed AS (
      UPDATE public.financial_alerts a
         SET resolved = true, resolved_at = now(),
             resolution = CASE
               WHEN t.status = 'CANCELLED'
                 THEN 'verified: tournament ' || t.id::text || ' CANCELLED'
                   || COALESCE(' at ' || t.ended_at::text, '') || '; pre-registration overlay warning ended.'
               ELSE 'verified: tournament ' || t.id::text || ' COMPLETED'
                   || COALESCE(' at ' || t.ended_at::text, '')
                   || ' with terminal settlement receipt and zero-balance closed escrow; pre-registration overlay warning ended.'
             END,
             context = COALESCE(a.context, '{}'::jsonb) || jsonb_build_object(
               'resolved_by_fn', 'fn_resolve_settled_financial_alerts',
               'resolved_on', now(),
               'resolution_class', 'overlay_guard_settled',
               'tournament_status_at_resolution', t.status)
        FROM public.tournaments t
       WHERE a.id = ANY(v_overlay_ids)
         AND a.resolved IS NOT TRUE
         AND a.severity = 'warning'
         AND a.source IN ('HorseOverlayGuard.guarantee_tracking_short',
                          'HorseOverlayGuard.guarantee_exceeds_horse_supply')
         AND t.id = CASE WHEN (a.context->>'tournament_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                         THEN (a.context->>'tournament_id')::uuid END
         AND (
               t.status = 'CANCELLED'
            OR (t.status = 'COMPLETED'
                AND EXISTS (SELECT 1 FROM public.tournament_terminal_settlements s
                             WHERE s.tournament_id = t.id)
                AND EXISTS (SELECT 1 FROM public.tournament_escrow e
                             WHERE e.tournament_id = t.id
                               AND e.terminal_closed_at IS NOT NULL
                               AND COALESCE(e.prize_balance, 0) = 0
                               AND COALESCE(e.bounty_balance, 0) = 0))
             )
      RETURNING a.id
    )
    SELECT COALESCE(array_agg(id), '{}') INTO v_overlay_ids FROM overlay_changed;
    v_overlay := COALESCE(array_length(v_overlay_ids, 1), 0);
  END IF;

  -- CLASS 6: a proven finish refusal whose tournament has since finished. The$r2$;
  IF (length(v_new) - length(replace(v_new, v_a2, ''))) / length(v_a2) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_overlay anchor 2 count <> 1';
  END IF;
  v_new := replace(v_new, v_a2, v_r2);

  v_a3 := $a3$    'tournament_condition_ended', v_ops,$a3$;
  v_r3 := $r3$    'tournament_condition_ended', v_ops,
    'overlay_guard_settled', v_overlay,$r3$;
  IF (length(v_new) - length(replace(v_new, v_a3, ''))) / length(v_a3) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_overlay anchor 3 count <> 1';
  END IF;
  v_new := replace(v_new, v_a3, v_r3);

  v_a4 := $a4$    'total', v_paid + v_overpaid + v_settled + v_released + v_disposed + v_ops + v_fin + v_unk + v_drift + v_receipted + v_operational,$a4$;
  v_r4 := $r4$    'total', v_paid + v_overpaid + v_settled + v_released + v_disposed + v_ops + v_overlay + v_fin + v_unk + v_drift + v_receipted + v_operational,$r4$;
  IF (length(v_new) - length(replace(v_new, v_a4, ''))) / length(v_a4) <> 1 THEN
    RAISE EXCEPTION 'patch_resolve_overlay anchor 4 count <> 1';
  END IF;
  v_new := replace(v_new, v_a4, v_r4);

  IF position('exact_original_disposed_zero_chip' in v_new) = 0
     OR position('disposed_hand_remeasurement_v1' in v_new) = 0
     OR position('Tournament.satellite_qualifiers_refused_repeatedly' in v_new) = 0
     OR position('tournament.real_time_payout_refused' in v_new) = 0
     OR position('tournament_satellite_settlements' in v_new) = 0 THEN
    RAISE EXCEPTION 'patch_resolve_overlay lost Class 4B or Class 5 satellite/payout resolution branch';
  END IF;

  EXECUTE v_new;
END $patch_resolve_overlay$;

REVOKE ALL ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  TO service_role;

-- =============================================================================
-- 6. Post-image MD5 verification for all 8 functions
-- =============================================================================
DO $postimage$
DECLARE
  v_rec record;
  v_got text;
BEGIN
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('public.detect_chip_dump_v1(timestamp with time zone,timestamp with time zone,integer)', '244472276ce1211cb1f4e8b47d980fcc'),
      ('public.detect_bot_timing_v1(timestamp with time zone,timestamp with time zone,integer)', '155f499fe1f046c0e009e0331a774b61'),
      ('public.fn_ca_completed_without_a_champion()',                                          '3ec6a93277821a6512044ba22591d046'),
      ('public.fn_ca_ratchet_watch()',                                                         '06fc236d6c8351d42ec5673e3ab6ce8d'),
      ('public.fn_ca_supply_snapshot()',                                                       '07deaa729d418426b1afaba74729ed3e'),
      ('public.fn_ca_burnin_gate_tick()',                                                      'fd94a5c9fcd0fe6bc859573e05284b4a'),
      ('public.fn_ca_midway_burnin_gate(integer)',                                             '07d300acabc5156ed66c585d8952c8ae'),
      ('public.fn_resolve_settled_financial_alerts(boolean,integer)',                          'd0409b50e822df6f5fbce9b6c5752713')
    ) AS t(sig, expected_md5)
  LOOP
    SELECT md5(pg_get_functiondef(v_rec.sig::regprocedure)) INTO v_got;
    IF v_got IS DISTINCT FROM v_rec.expected_md5 THEN
      RAISE EXCEPTION 'postimage_md5_mismatch for %: expected %, got %',
        v_rec.sig, v_rec.expected_md5, v_got
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

-- =============================================================================
-- 7. Bounded empty-window & dry-run pre-commit function probes
-- =============================================================================
DO $probe_sql$
DECLARE
  v_now timestamptz := now();
  v_cnt integer;
BEGIN
  SELECT count(*) INTO v_cnt FROM public.detect_chip_dump_v1(v_now, v_now, 10);
  SELECT count(*) INTO v_cnt FROM public.detect_bot_timing_v1(v_now, v_now, 10);
  SELECT public.fn_ca_completed_without_a_champion() INTO v_cnt;
END $probe_sql$;

-- @probe-for: public.fn_resolve_settled_financial_alerts
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  SELECT public.fn_resolve_settled_financial_alerts(false, 1) INTO v_res;
  IF NOT COALESCE((v_res->>'ok')::boolean, false) OR NOT (v_res ? 'overlay_guard_settled') THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts dry-run probe failed: %', v_res
      USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
