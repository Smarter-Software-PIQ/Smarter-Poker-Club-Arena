-- Wave 4 Supabase CPU, Temp-Disk Spill & HOT-Update Optimization (2026-12-21)
-- IRREVERSIBLE: no
--
-- Root-cause optimizations installed zero-downtime without reducing any feature,
-- speed, reliability, or financial/monitoring safeguard:
--   1. public.ca_club_tables(uuid, integer) + covering floor indexes:
--      - `ca_club_tables` previously materialized a single `scoped` CTE over all
--        `t.club_id = p_club_id OR t.union_id = v_union` rows (966,245 historical
--        closed tournament tables on union clubs when only ~238 are live), spilling
--        1,122 temp blocks (9 MB) to disk per call (576,776 temp blocks across 514
--        calls, 481.22 ms mean) and scanning `public.table_seats` 3 separate times.
--      - Split into disjoint `live_scoped` (live statuses only via partial indexes
--        `idx_tables_live_floor_by_club` and `idx_tables_live_floor_by_union`),
--        single-pass `live_seat_rows` over `public.table_seats` (`seats`,
--        `seated_people`, and `seat_rows` derived from 1 scan instead of 3),
--        index-ordered `LIMIT 25` `recent_candidates` (`idx_tables_club_recent_floor`
--        and `idx_tables_union_recent_floor`), index-only `total_count`, and
--        function-scoped `SET work_mem TO '32MB'`, preserving 100% identical JSONB
--        keys, three-valued NULL truth tables, and `ca_can_view_club` security.
--   2. idx_tournaments_completed_id for fn_ca_completed_without_a_champion():
--      - `fn_ca_completed_without_a_champion()` (called inside `fn_ca_ratchet_watch`,
--        30.5s mean, 1.30M temp blocks) scanned 872,506 shared buffers (6.82 GB)
--        because `public.tournaments` (993,624 COMPLETED rows, 200,694 pages) lacked
--        an `(id) WHERE status = 'COMPLETED'` partial index to pair with
--        `idx_tournament_players_winner_tourn (tournament_id) WHERE status = 'winner'`.
--      - `idx_tournaments_completed_id` enables a zero-heap-fetch sorted
--        `Index Only Scan` + `Merge Anti Join` without altering any pinned routine body.
--   3. idx_social_likes_user_created_at & idx_tsmr_user_id:
--      - Cover `(user_id, created_at DESC)` window queries on `public.social_likes`
--        (3,152 calls, 445,708 blocks) and `user_id`-leading lookups / `profiles`
--        FK checks on `public.tournament_seat_move_receipts` (13,222 pages, where
--        existing unique key led with `tournament_id`).
--   4. Metadata-only `fillfactor = 80` on 0.0%-0.1% HOT operational tables:
--      - `public.operational_alert_events` (90,831 pages, 432,910 updates at 0.1% HOT
--        across 14 B-tree indexes) and `public.cron_execution_log` (21,626 pages,
--        45,845 updates at 0.0% HOT across 5 B-tree indexes).
--
-- @nullable: tables.union_id
-- @replaces-md5: public.ca_club_tables(uuid,integer)=9b88cd08701102eb8b0b689daa151f3a
-- @live-proof: (SELECT count(*) = 7 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_tournaments_completed_id', 'idx_tables_live_floor_by_club', 'idx_tables_live_floor_by_union', 'idx_tables_club_recent_floor', 'idx_tables_union_recent_floor', 'idx_social_likes_user_created_at', 'idx_tsmr_user_id')) AND position('live_seat_rows' IN pg_get_functiondef('public.ca_club_tables(uuid,integer)'::regprocedure)) > 0 AND position('work_mem' IN pg_get_functiondef('public.ca_club_tables(uuid,integer)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.operational_alert_events'::regclass AND c.reloptions @> ARRAY['fillfactor=80']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.cron_execution_log'::regclass AND c.reloptions @> ARRAY['fillfactor=80'])

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_completed_id
  ON public.tournaments (id)
  WHERE status = 'COMPLETED'::text;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_live_floor_by_club
  ON public.tables (club_id)
  WHERE status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text]);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_live_floor_by_union
  ON public.tables (union_id)
  WHERE union_id IS NOT NULL
    AND status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text]);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_club_recent_floor
  ON public.tables (club_id, created_at DESC)
  INCLUDE (status, is_deleted);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_union_recent_floor
  ON public.tables (union_id, created_at DESC)
  INCLUDE (club_id, status, is_deleted)
  WHERE union_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_social_likes_user_created_at
  ON public.social_likes (user_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tsmr_user_id
  ON public.tournament_seat_move_receipts (user_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_wave4_indexes$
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
      'idx_tournaments_completed_id',
      'idx_tables_live_floor_by_club',
      'idx_tables_live_floor_by_union',
      'idx_tables_club_recent_floor',
      'idx_tables_union_recent_floor',
      'idx_social_likes_user_created_at',
      'idx_tsmr_user_id'
    );
  IF v_valid <> 7 THEN
    RAISE EXCEPTION 'WAVE4_INDEX_POSTCONDITION: expected 7 valid public indexes, found %', v_valid
      USING ERRCODE = '55000';
  END IF;
END;
$verify_wave4_indexes$;

DO $pin_wave4_routines$
BEGIN
  IF md5(pg_get_functiondef('public.ca_club_tables(uuid,integer)'::regprocedure))
     IS DISTINCT FROM '9b88cd08701102eb8b0b689daa151f3a' THEN
    RAISE EXCEPTION 'CA_CLUB_TABLES_PREIMAGE_CHANGED'
      USING ERRCODE = '55000';
  END IF;
END;
$pin_wave4_routines$;

CREATE OR REPLACE FUNCTION public.ca_club_tables(p_club_id uuid, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET work_mem TO '32MB'
AS $function$
DECLARE
  v jsonb;
  v_union uuid;
  v_cap integer := least(greatest(coalesce(p_limit, 500), 1), 500);
BEGIN
  IF NOT ca_can_view_club(p_club_id) THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;

  SELECT union_id INTO v_union FROM public.clubs WHERE id = p_club_id;

  WITH live_scoped AS MATERIALIZED (
    SELECT t.id, t.name, t.game_type, t.game_variant, t.stakes,
           t.small_blind, t.big_blind, t.status, t.max_players, t.created_at,
           coalesce(t.is_deleted, false) AS is_deleted
    FROM public.tables t
    WHERE t.club_id = p_club_id
      AND t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text])
    UNION ALL
    SELECT t.id, t.name, t.game_type, t.game_variant, t.stakes,
           t.small_blind, t.big_blind, t.status, t.max_players, t.created_at,
           coalesce(t.is_deleted, false) AS is_deleted
    FROM public.tables t
    WHERE v_union IS NOT NULL
      AND t.union_id = v_union
      AND t.club_id IS DISTINCT FROM p_club_id
      AND t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text])
  ),
  live_seat_rows AS MATERIALIZED (
    SELECT ts.table_id, ts.user_id
    FROM public.table_seats ts
    WHERE ts.left_at IS NULL
      AND ts.table_id IN (SELECT ls.id FROM live_scoped ls)
  ),
  seats AS (
    SELECT lsr.table_id, count(*) AS seated
    FROM live_seat_rows lsr
    GROUP BY lsr.table_id
  ),
  live AS (
    SELECT ls.*, coalesce(se.seated, 0)::integer AS current_players
    FROM live_scoped ls
    LEFT JOIN seats se ON se.table_id = ls.id
    ORDER BY coalesce(se.seated, 0) DESC, ls.created_at DESC
    LIMIT v_cap
  ),
  recent_candidates AS (
    (
      SELECT t.id, t.name, t.game_type, t.game_variant, t.stakes,
             t.small_blind, t.big_blind, t.status, t.max_players, t.created_at,
             coalesce(t.is_deleted, false) AS is_deleted
      FROM public.tables t
      WHERE t.club_id = p_club_id
        AND NOT (t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text]))
        AND NOT coalesce(t.is_deleted, false)
      ORDER BY t.created_at DESC
      LIMIT 25
    )
    UNION ALL
    (
      SELECT t.id, t.name, t.game_type, t.game_variant, t.stakes,
             t.small_blind, t.big_blind, t.status, t.max_players, t.created_at,
             coalesce(t.is_deleted, false) AS is_deleted
      FROM public.tables t
      WHERE v_union IS NOT NULL
        AND t.union_id = v_union
        AND t.club_id IS DISTINCT FROM p_club_id
        AND NOT (t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text]))
        AND NOT coalesce(t.is_deleted, false)
      ORDER BY t.created_at DESC
      LIMIT 25
    )
  ),
  recent AS (
    SELECT rc.*, 0 AS current_players
    FROM recent_candidates rc
    ORDER BY rc.created_at DESC
    LIMIT 25
  ),
  counts AS (
    SELECT
      (SELECT count(*) FROM live_scoped) AS live_cnt,
      (
        SELECT count(*)
        FROM public.tables t
        WHERE t.club_id = p_club_id
          AND (
            NOT coalesce(t.is_deleted, false)
            OR t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text])
          )
      )
      + CASE
          WHEN v_union IS NULL THEN 0::bigint
          ELSE (
            SELECT count(*)
            FROM public.tables t
            WHERE t.union_id = v_union
              AND t.club_id IS DISTINCT FROM p_club_id
              AND (
                NOT coalesce(t.is_deleted, false)
                OR t.status = ANY (ARRAY['running'::text, 'waiting'::text, 'active'::text])
              )
          )
        END AS total_cnt
  )
  SELECT jsonb_build_object(
    'live', coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM live l), '[]'::jsonb),
    'recent', coalesce((SELECT jsonb_agg(to_jsonb(r)) FROM recent r), '[]'::jsonb),
    'live_count', (SELECT c.live_cnt FROM counts c),
    'live_truncated', (SELECT c.live_cnt > v_cap FROM counts c),
    'total_count', (SELECT c.total_cnt FROM counts c),
    'seated_people', (
      SELECT count(DISTINCT lsr.user_id)
      FROM live_seat_rows lsr
      WHERE lsr.user_id IS NOT NULL
    ),
    'seat_rows', (
      SELECT count(*) FROM live_seat_rows
    )
  ) INTO v;

  RETURN v;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_tables(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_club_tables(uuid, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.ca_club_tables(uuid, integer) IS
  'Club dashboard Tables tab: every live table (fullest first, seats counted from table_seats, capped at 500 and saying so) plus the 25 most recently closed. Membership-gated by ca_can_view_club. Horses are counted like every other player.';

DO $post_wave4_routines$
BEGIN
  IF md5(pg_get_functiondef('public.ca_club_tables(uuid,integer)'::regprocedure))
     IS DISTINCT FROM '91b649c1d4053949547898b34d9ac1e8' THEN
    RAISE EXCEPTION 'CA_CLUB_TABLES_POSTIMAGE_MISMATCH'
      USING ERRCODE = '55000';
  END IF;
END;
$post_wave4_routines$;

-- @probe-for: public.ca_club_tables
DO $probe_ca_club_tables$
DECLARE
  v_probe jsonb;
BEGIN
  BEGIN
    v_probe := public.ca_club_tables('00000000-0000-0000-0000-000000000000'::uuid, 5);
    IF v_probe IS NULL OR NOT (v_probe ? 'live' AND v_probe ? 'recent' AND v_probe ? 'total_count') THEN
      RAISE EXCEPTION 'CA_CLUB_TABLES_PROBE_INVALID_PAYLOAD';
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_ca_club_tables$;

ALTER TABLE public.operational_alert_events SET (fillfactor = 80);
ALTER TABLE public.cron_execution_log SET (fillfactor = 80);

COMMIT;
