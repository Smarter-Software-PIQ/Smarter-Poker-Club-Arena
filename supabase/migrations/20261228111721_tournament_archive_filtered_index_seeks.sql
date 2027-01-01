-- @live-proof: (SELECT count(*) = 4 FROM pg_catalog.pg_index WHERE indexrelid IN (to_regclass('public.idx_ca_completed_archive_club_variant'), to_regclass('public.idx_ca_completed_archive_club_xmtt'), to_regclass('public.idx_ca_completed_archive_union_variant'), to_regclass('public.idx_ca_completed_archive_union_xmtt')) AND indisvalid AND indisready AND indislive) AND (SELECT NOT prosecdef AND provolatile = 's' AND position('AND t.variant = p_type' IN prosrc) > 0 AND position('AND t.is_xmtt' IN prosrc) > 0 FROM pg_catalog.pg_proc WHERE oid = 'public.fn_ca_tournament_archive_page(text)'::regprocedure)
-- @nullable: tournaments.union_id
-- @large-table-index-ok: Concurrent builds for completed tournaments only. Each row enters one variant index and only XMTTs enter a second. No balance or seat writes.
-- Freezeout timed out in a large union even after the scope indexes shipped.
-- A CASE across all filters left PostgreSQL searching through recent events
-- for rare or absent variants. Give each mode a direct, ordered index path.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_club_variant
  ON public.tournaments (club_id, variant, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_club_xmtt
  ON public.tournaments (club_id, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NULL AND is_xmtt;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_union_variant
  ON public.tournaments (union_id, variant, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_union_xmtt
  ON public.tournaments (union_id, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NOT NULL AND is_xmtt;

BEGIN;
SET LOCAL lock_timeout = '2s';

DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_index
      WHERE indexrelid IN ('public.idx_ca_completed_archive_club_variant'::regclass,
                           'public.idx_ca_completed_archive_club_xmtt'::regclass,
                           'public.idx_ca_completed_archive_union_variant'::regclass,
                           'public.idx_ca_completed_archive_union_xmtt'::regclass)
        AND indisvalid AND indisready AND indislive) <> 4 THEN
    RAISE EXCEPTION 'Tournament archive filter indexes are not ready';
  END IF;
END
$verify$;

-- Only one mode runs per scope, even for a generic plan. Keep scope keys
-- separate for RLS and union precedence. Filter before limiting each scope
-- so no qualifying row in the first 100 overall can be lost.
CREATE OR REPLACE FUNCTION public.fn_ca_tournament_archive_page(p_type text)
RETURNS SETOF public.tournaments
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $archive$
  WITH readable AS MATERIALIZED (
    SELECT c.id FROM public.clubs AS c WHERE public.fn_poker_can_read_games(c.id)
  )
  SELECT recent.*
  FROM (
    SELECT scoped.*
    FROM readable AS r
    CROSS JOIN LATERAL (
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id IS NULL AND t.club_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type = 'all'
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
      UNION ALL
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id IS NULL AND t.club_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type = 'xmtt' AND t.is_xmtt
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
      UNION ALL
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id IS NULL AND t.club_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type NOT IN ('all', 'xmtt') AND t.variant = p_type
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
    ) AS scoped
    UNION ALL
    SELECT scoped.*
    FROM readable AS r
    CROSS JOIN LATERAL (
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type = 'all'
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
      UNION ALL
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type = 'xmtt' AND t.is_xmtt
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
      UNION ALL
      (SELECT t.* FROM public.tournaments AS t
       WHERE t.union_id = r.id
         AND t.status = 'COMPLETED'
         AND p_type NOT IN ('all', 'xmtt') AND t.variant = p_type
       ORDER BY t.ended_at DESC, t.id DESC
       LIMIT 100)
    ) AS scoped
    UNION ALL
    (SELECT t.* FROM public.tournaments AS t
     WHERE t.union_id IS NULL AND t.club_id IS NULL
       AND t.status = 'COMPLETED'
       AND p_type = 'all'
     ORDER BY t.ended_at DESC, t.id DESC
     LIMIT 100)
    UNION ALL
    (SELECT t.* FROM public.tournaments AS t
     WHERE t.union_id IS NULL AND t.club_id IS NULL
       AND t.status = 'COMPLETED'
       AND p_type = 'xmtt' AND t.is_xmtt
     ORDER BY t.ended_at DESC, t.id DESC
     LIMIT 100)
    UNION ALL
    (SELECT t.* FROM public.tournaments AS t
     WHERE t.union_id IS NULL AND t.club_id IS NULL
       AND t.status = 'COMPLETED'
       AND p_type NOT IN ('all', 'xmtt') AND t.variant = p_type
     ORDER BY t.ended_at DESC, t.id DESC
     LIMIT 100)
  ) AS recent
  ORDER BY recent.ended_at DESC, recent.id DESC
  LIMIT 100;
$archive$;

REVOKE ALL ON FUNCTION public.fn_ca_tournament_archive_page(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_archive_page(text) TO authenticated;

COMMIT;
