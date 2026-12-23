-- Wave 6 Supabase CPU, Sargability, Covering Index, Materialized CTE & Fillfactor Hardening (2026-12-23)
-- IRREVERSIBLE: no
--
-- Root-cause optimizations installed zero-downtime without reducing any feature,
-- speed, reliability, or financial/monitoring safeguard:
--   1. public.tournament_tickets covering & generic-plan sargable indexes:
--      - `public.tournament_tickets` accumulated 315,827 PostgREST calls and
--        111,285 sequential scans (411M rows scanned, 75.14M buffer blocks):
--          (a) 217,422 player/cashier ticket reads & head counts query
--              `WHERE club_id = $1 AND holder_id = $2 AND status = $3` selecting
--              `id` or `value`, whereas `tournament_ticket_entry_lookup` was a
--              partial index restricted to `redemption_mode = 'tournament_entry_only'`
--              and omitted `club_id` and `value`.
--              `idx_tournament_tickets_holder_club_status_val` serves both data
--              and count scans as zero-heap-fetch `Index Only Scan`.
--          (b) 99,877 engine/discovery reads query
--              `SELECT id, source_tournament_id FROM public.tournament_tickets
--               WHERE status = $1 AND redemption_mode = $2
--                 AND source_refund_entitlement_id IS NULL
--                 AND NOT source_tournament_id IS NULL
--               ORDER BY id ASC LIMIT $3 OFFSET $4`.
--              Because PostgREST parameterizes `status = $1` and `redemption_mode = $2`,
--              PostgreSQL generic prepared plans cannot prove partial indexes
--              predicated on literal `status = 'issued'`. Leading B-tree keys
--              `(status, redemption_mode, id) INCLUDE (source_tournament_id)`
--              with literal partial predicate `WHERE source_refund_entitlement_id IS NULL
--              AND source_tournament_id IS NOT NULL` turn every call into a
--              zero-sort, zero-heap-fetch `Index Only Scan`.
--   2. public.venue_live_tables composite descending range-order indexes:
--      - `public.venue_live_tables` accumulated 96,772 PostgREST range queries
--        (`836.9s` CPU, `52.12M` buffer blocks, `128,314` seq scans) executing
--        `WHERE scrape_timestamp >= $1 AND scrape_timestamp <= $2 [AND bravo_slug = $3]
--         ORDER BY scrape_timestamp DESC, id DESC LIMIT $3 OFFSET $4`, while
--        `idx_live_tables_timestamp` omitted `id DESC`, forcing full window sorts.
--      - `idx_venue_live_tables_scrape_ts_id_desc` and
--        `idx_venue_live_tables_slug_scrape_ts_id_desc` provide exact zero-sort
--        index order.
--   3. public.hub_my_games(uuid) (`20261222151911`) sargable indexes & single-pass CTE:
--      - `public.cash_games` had `idx_cash_games_club_id_fk (club_id)` from Wave 3
--        but zero `union_id`-leading index, forcing `WHERE g.enabled AND g.state = 'live'
--        AND (g.club_id IN (...) OR g.union_id IN (...))` to sequentially scan
--        `public.cash_games` instead of `BitmapOr`. `idx_cash_games_union_id_fk`
--        enables `BitmapOr` and covers `unions` FK checks.
--      - `idx_tables_cluster_active_open` matches `WHERE cluster_id IS NOT NULL
--        AND coalesce(is_deleted, false) = false AND coalesce(lifecycle, '') <> 'closed'`
--        directly so `hub_my_games` never walks historical closed feeder tables.
--      - Marking `running AS MATERIALIZED` in `public.hub_my_games(uuid)` guarantees
--        `(SELECT tables FROM running)` and `(SELECT seats FROM running)` evaluate
--        `public.fn_cash_game_open_seats(t.id)` once per live table instead of twice.
--   4. Metadata-only `fillfactor = 80` on `public.trivia_tournament_horse_actions`:
--      - 234,270 rows across 5,397 pages with 231,180 updates at 34.5% HOT across
--        3 B-tree indexes.
--
-- @nullable: tournament_tickets.source_tournament_id
-- @nullable: tables.cluster_id
-- @replaces-md5: public.hub_my_games(uuid)=6bb90fcb820078d8e2a74bf48825ea2a
-- @live-proof: (SELECT count(*) = 6 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_tournament_tickets_holder_club_status_val', 'idx_tournament_tickets_direct_award_status_mode_id', 'idx_venue_live_tables_scrape_ts_id_desc', 'idx_venue_live_tables_slug_scrape_ts_id_desc', 'idx_cash_games_union_id_fk', 'idx_tables_cluster_active_open')) AND md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) = 'e23d0a90458043493bd4560df4c2c57d' AND position('running AS MATERIALIZED' IN pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.trivia_tournament_horse_actions'::regclass AND c.reloptions @> ARRAY['fillfactor=80'])

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_tickets_holder_club_status_val
  ON public.tournament_tickets (holder_id, club_id, status)
  INCLUDE (id, value);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_tickets_direct_award_status_mode_id
  ON public.tournament_tickets (status, redemption_mode, id)
  INCLUDE (source_tournament_id)
  WHERE source_refund_entitlement_id IS NULL
    AND source_tournament_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_live_tables_scrape_ts_id_desc
  ON public.venue_live_tables (scrape_timestamp DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_live_tables_slug_scrape_ts_id_desc
  ON public.venue_live_tables (bravo_slug, scrape_timestamp DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_games_union_id_fk
  ON public.cash_games (union_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_cluster_active_open
  ON public.tables (cluster_id)
  WHERE cluster_id IS NOT NULL
    AND coalesce(is_deleted, false) = false
    AND coalesce(lifecycle, '') <> 'closed';

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_wave6_indexes$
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
      'idx_tournament_tickets_holder_club_status_val',
      'idx_tournament_tickets_direct_award_status_mode_id',
      'idx_venue_live_tables_scrape_ts_id_desc',
      'idx_venue_live_tables_slug_scrape_ts_id_desc',
      'idx_cash_games_union_id_fk',
      'idx_tables_cluster_active_open'
    );
  IF v_valid <> 6 THEN
    RAISE EXCEPTION 'WAVE6_INDEX_POSTCONDITION: expected 6 valid public indexes, found %', v_valid
      USING ERRCODE = '55000';
  END IF;
END;
$verify_wave6_indexes$;

DO $pin_wave6_routines$
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure))
     IS DISTINCT FROM '6bb90fcb820078d8e2a74bf48825ea2a' THEN
    RAISE EXCEPTION 'HUB_MY_GAMES_PREIMAGE_CHANGED'
      USING ERRCODE = '55000';
  END IF;
END;
$pin_wave6_routines$;

CREATE OR REPLACE FUNCTION public.hub_my_games(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH mine AS MATERIALIZED (
    SELECT c.id, c.name
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
     WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active'
       AND m.status IN ('active','approved') AND c.status = 'active'
       AND c.lifecycle_status = 'active' AND c.retired_at IS NULL
     ORDER BY m.last_active DESC NULLS LAST, m.joined_at DESC NULLS LAST, c.id
     LIMIT 1
  ), unions AS MATERIALIZED (
    SELECT uc.union_id FROM public.union_clubs uc JOIN mine ON mine.id = uc.club_id
  ), games AS MATERIALIZED (
    SELECT g.id FROM public.cash_games g
     WHERE g.enabled AND g.state = 'live'
       AND (g.club_id IN (SELECT id FROM mine) OR g.union_id IN (SELECT union_id FROM unions))
  ), running AS MATERIALIZED (
    SELECT count(*) AS tables, coalesce(sum(t.open), 0) AS seats
      FROM games g CROSS JOIN LATERAL (
        SELECT public.fn_cash_game_open_seats(t.id) AS open FROM public.tables t
         WHERE t.cluster_id = g.id
           AND t.cluster_id IS NOT NULL
           AND coalesce(t.is_deleted, false) = false
           AND coalesce(t.lifecycle, '') <> 'closed'
        OFFSET 0
      ) t
  ), seat AS (
    SELECT t.id, t.name FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
     WHERE s.user_id = p_user_id AND s.left_at IS NULL AND NOT coalesce(s.leave_pending, false)
       AND coalesce(t.is_deleted, false) = false AND coalesce(t.lifecycle, '') <> 'closed'
     ORDER BY s.joined_at DESC NULLS LAST LIMIT 1
  ), free_buy AS (
    SELECT t.id, t.name, t.start_time FROM public.tournaments t
     WHERE t.status = 'REGISTERING' AND t.tournament_type = 'MTT' AND t.free_buy
       AND coalesce(t.is_private, false) = false AND coalesce(t.is_vip_only, false) = false
       AND t.start_time BETWEEN statement_timestamp() AND statement_timestamp() + interval '1 day'
       AND (t.club_id IN (SELECT id FROM mine) OR t.union_id IN (SELECT union_id FROM unions))
     ORDER BY t.start_time LIMIT 1
  )
  SELECT jsonb_build_object(
    'club',    (SELECT jsonb_build_object('id', id, 'name', name) FROM mine),
    'tables',  (SELECT tables FROM running),
    'seats',   (SELECT seats FROM running),
    'seat',    (SELECT jsonb_build_object('id', id, 'name', name) FROM seat),
    'freeBuy', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time) FROM free_buy));
$fn$;

REVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;

ALTER TABLE public.trivia_tournament_horse_actions SET (fillfactor = 80);

DO $post_wave6$
DECLARE
  rpc regprocedure := 'public.hub_my_games(uuid)'::regprocedure;
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure))
     IS DISTINCT FROM 'e23d0a90458043493bd4560df4c2c57d' THEN
    RAISE EXCEPTION 'WAVE6_POSTCONDITION_FAILED: hub_my_games post-image md5 mismatch';
  END IF;
  IF has_function_privilege('anon', rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', rpc, 'EXECUTE')
     OR NOT has_function_privilege('service_role', rpc, 'EXECUTE')
     OR public.hub_my_games('00000000-0000-0000-0000-000000000000'::uuid) -> 'club' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'WAVE6_POSTCONDITION_FAILED: hub_my_games privileges or empty contract';
  END IF;
END;
$post_wave6$;

COMMIT;
