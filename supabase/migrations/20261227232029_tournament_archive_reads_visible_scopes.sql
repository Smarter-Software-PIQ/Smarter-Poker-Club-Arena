-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index WHERE indexrelid IN (to_regclass('public.idx_ca_completed_archive_club'), to_regclass('public.idx_ca_completed_archive_union')) AND indisvalid AND indisready AND indislive) AND position('CROSS JOIN LATERAL' IN pg_get_functiondef('public.fn_ca_tournament_archive_page(text)'::regprocedure)) > 0
-- @nullable: tournaments.union_id
-- @large-table-index-ok: two disjoint partial indexes over about one million completed tournaments. Concurrent builds, no seat or balance writes.
-- Standalone accounts repeatedly hit 57014 on phones and desktops. A global
-- ended_at scan had to discard up to a million inaccessible rows before it
-- could prove an empty result. A union with recent events returned in seconds.
-- Seek into each readable scope, preserving the restrictive policy's union
-- precedence. Reapply RLS as the caller, including private event visibility.
-- A row below position 100 in its scope cannot be in the first 100 overall.

-- Under RLS the COALESCE expression lost its index condition and scanned
-- 50,246 rows per branch in rehearsal. Separate UUID equalities keep the
-- scope keys indexable even through the row security barrier.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_club
  ON public.tournaments (club_id, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_completed_archive_union
  ON public.tournaments (union_id, ended_at DESC, id DESC)
  WHERE status = 'COMPLETED' AND union_id IS NOT NULL;

BEGIN;
SET LOCAL lock_timeout = '2s';

DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_index
      WHERE indexrelid IN ('public.idx_ca_completed_archive_club'::regclass,
                           'public.idx_ca_completed_archive_union'::regclass)
        AND indisvalid AND indisready AND indislive) <> 2 THEN
    RAISE EXCEPTION 'Tournament archive indexes are not ready';
  END IF;
END
$verify$;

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
      SELECT t.* FROM public.tournaments AS t
      WHERE t.union_id IS NULL AND t.club_id = r.id
        AND t.status = 'COMPLETED'
        AND CASE p_type WHEN 'all' THEN true WHEN 'xmtt' THEN t.is_xmtt ELSE t.variant = p_type END
      ORDER BY t.ended_at DESC, t.id DESC
      LIMIT 100
    ) AS scoped
    UNION ALL
    SELECT scoped.*
    FROM readable AS r
    CROSS JOIN LATERAL (
      SELECT t.* FROM public.tournaments AS t
      WHERE t.union_id = r.id
        AND t.status = 'COMPLETED'
        AND CASE p_type WHEN 'all' THEN true WHEN 'xmtt' THEN t.is_xmtt ELSE t.variant = p_type END
      ORDER BY t.ended_at DESC, t.id DESC
      LIMIT 100
    ) AS scoped
    UNION ALL
    (SELECT t.* FROM public.tournaments AS t
     WHERE t.union_id IS NULL AND t.club_id IS NULL
       AND t.status = 'COMPLETED'
       AND CASE p_type WHEN 'all' THEN true WHEN 'xmtt' THEN t.is_xmtt ELSE t.variant = p_type END
     ORDER BY t.ended_at DESC, t.id DESC
     LIMIT 100)
  ) AS recent
  ORDER BY recent.ended_at DESC, recent.id DESC
  LIMIT 100;
$archive$;

REVOKE ALL ON FUNCTION public.fn_ca_tournament_archive_page(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_archive_page(text) TO authenticated;

COMMIT;
