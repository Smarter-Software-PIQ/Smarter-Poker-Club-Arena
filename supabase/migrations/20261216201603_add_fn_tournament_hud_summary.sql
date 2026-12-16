-- 20261216201603_add_fn_tournament_hud_summary.sql
--
-- Item #13b: Additive read-only aggregate RPC for TournamentHUD and
-- TournamentBreakScreen. Replaces O(N) full-roster client scans on
-- tournament_players_public with a single O(1)-payload JSONB summary
-- (aggregates, hero stats/rank/entrant flags, and optional top-N leaders).
--
-- @live-proof: (to_regprocedure('public.fn_tournament_hud_summary(uuid,integer)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.fn_tournament_hud_summary(uuid,integer)'::regprocedure AND prosecdef IS TRUE AND proconfig @> ARRAY['search_path=public, pg_temp']) AND NOT has_function_privilege('anon', 'public.fn_tournament_hud_summary(uuid,integer)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_tournament_hud_summary(uuid,integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_tournament_hud_summary(uuid,integer)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_tournament_hud_summary(
  p_tournament_id uuid,
  p_top_n integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '3s'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_is_admin boolean := COALESCE(public.fn_is_platform_admin(), false);
  v_top_n integer := LEAST(GREATEST(COALESCE(p_top_n, 0), 0), 50);
  v_result jsonb;
BEGIN
  IF p_tournament_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Enforce the same tournament/club/union roster visibility rule once per call.
  IF NOT public.fn_ca_can_read_tournament_roster(p_tournament_id) THEN
    RETURN NULL;
  END IF;

  WITH roster AS MATERIALIZED (
    SELECT
      tp.id,
      tp.user_id,
      tp.username,
      GREATEST(COALESCE(tp.chips, 0), 0)::bigint AS stack,
      tp.status,
      tp.rebuys,
      tp.add_on,
      tp.current_bounty,
      tp.bounties_collected,
      tp.bounty_winnings
    FROM public.tournament_players tp
    WHERE tp.tournament_id = p_tournament_id
  ),
  active AS (
    SELECT r.*
    FROM roster r
    WHERE r.status IN (
      'playing'::public.tournament_player_status,
      'registered'::public.tournament_player_status
    )
  ),
  agg AS (
    SELECT
      COUNT(*)::integer AS total_count,
      COUNT(*) FILTER (
        WHERE r.status IN (
          'playing'::public.tournament_player_status,
          'registered'::public.tournament_player_status
        )
      )::integer AS active_count,
      COALESCE(
        SUM(r.stack::numeric) FILTER (
          WHERE r.status IN (
            'playing'::public.tournament_player_status,
            'registered'::public.tournament_player_status
          )
            AND r.stack > 0
        ),
        0
      ) AS total_active_chips,
      COALESCE(
        MAX(r.stack) FILTER (
          WHERE r.status IN (
            'playing'::public.tournament_player_status,
            'registered'::public.tournament_player_status
          )
        ),
        0
      )::bigint AS largest_stack,
      COALESCE(
        MIN(r.stack) FILTER (
          WHERE r.status IN (
            'playing'::public.tournament_player_status,
            'registered'::public.tournament_player_status
          )
        ),
        0
      )::bigint AS smallest_stack,
      COUNT(DISTINCT r.user_id) FILTER (
        WHERE r.add_on IS TRUE AND r.user_id IS NOT NULL
      )::integer AS add_ons_taken,
      CASE
        WHEN v_actor IS NULL THEN false
        ELSE COALESCE(BOOL_OR(r.user_id = v_actor), false)
      END AS hero_is_entrant,
      CASE
        WHEN v_actor IS NULL THEN false
        ELSE COALESCE(BOOL_OR(r.user_id = v_actor AND r.add_on IS TRUE), false)
      END AS hero_added_on
    FROM roster r
  ),
  hero_active AS (
    SELECT
      a.id,
      a.user_id,
      CASE
        WHEN closed.id IS NULL OR v_is_admin THEN a.username
        ELSE closed.label
      END AS username,
      a.stack,
      a.rebuys,
      a.current_bounty,
      a.bounties_collected,
      a.bounty_winnings,
      (
        1 + (
          SELECT COUNT(*)::integer
          FROM active other
          WHERE other.stack > a.stack
        )
      )::integer AS rank
    FROM active a
    LEFT JOIN public.ca_closed_player_labels closed
      ON NOT v_is_admin AND closed.id = a.user_id
    WHERE v_actor IS NOT NULL
      AND a.user_id = v_actor
    ORDER BY a.stack DESC, a.id ASC
    LIMIT 1
  ),
  top_rows AS (
    SELECT
      t.id,
      t.user_id,
      CASE
        WHEN closed.id IS NULL OR v_is_admin THEN t.username
        ELSE closed.label
      END AS username,
      t.stack,
      t.rank
    FROM (
      SELECT
        a.id,
        a.user_id,
        a.username,
        a.stack,
        RANK() OVER (ORDER BY a.stack DESC)::integer AS rank
      FROM active a
      WHERE v_top_n > 0
      ORDER BY a.stack DESC, a.id ASC
      LIMIT v_top_n
    ) t
    LEFT JOIN public.ca_closed_player_labels closed
      ON NOT v_is_admin AND closed.id = t.user_id
  )
  SELECT jsonb_build_object(
    'active_count', agg.active_count,
    'total_count', agg.total_count,
    'avg_stack', CASE
      WHEN agg.active_count > 0 THEN trunc(agg.total_active_chips / agg.active_count)::bigint
      ELSE 0::bigint
    END,
    'largest_stack', agg.largest_stack,
    'smallest_stack', agg.smallest_stack,
    'add_ons_taken', agg.add_ons_taken,
    'hero_is_entrant', agg.hero_is_entrant,
    'hero_added_on', agg.hero_added_on,
    'hero', (
      SELECT CASE
        WHEN h.user_id IS NULL THEN NULL
        ELSE jsonb_build_object(
          'user_id', h.user_id,
          'username', h.username,
          'chips', h.stack,
          'rank', h.rank,
          'rebuys', h.rebuys,
          'current_bounty', h.current_bounty,
          'bounties_collected', h.bounties_collected,
          'bounty_winnings', h.bounty_winnings
        )
      END
      FROM hero_active h
    ),
    'top_players', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'user_id', tr.user_id,
            'username', tr.username,
            'chips', tr.stack,
            'rank', tr.rank
          )
          ORDER BY tr.stack DESC, tr.id ASC
        )
        FROM top_rows tr
      ),
      '[]'::jsonb
    )
  )
  INTO v_result
  FROM agg;

  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.fn_tournament_hud_summary(uuid, integer) IS
  'Read-only aggregate summary for TournamentHUD and TournamentBreakScreen: returns active/total counts, whole-chip avg/largest/smallest stack, add-ons taken, authenticated hero rank/stats/entrant flags, and bounded top-N active leaders with closed-player label masking.';

REVOKE ALL ON FUNCTION public.fn_tournament_hud_summary(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_tournament_hud_summary(uuid, integer) TO authenticated, service_role;

-- @probe-for: public.fn_tournament_hud_summary
DO $probe$
BEGIN
  PERFORM public.fn_tournament_hud_summary(gen_random_uuid(), 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END
$probe$;

COMMIT;
