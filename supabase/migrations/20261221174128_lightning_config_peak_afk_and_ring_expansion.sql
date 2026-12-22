-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure)) = 'ea9d523a78c2569a81fa74489b5bd969' AND md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) = '900aa7f49105cd90f4de77ad2887bfc2' AND md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_room(uuid,uuid)'::regprocedure)) = '9799771d8cb3cd267ac06cab7ece3aaf' AND md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) = '3204b34e79bf071884799a365a011ad3' AND regexp_replace(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) OR ((SELECT count(*) FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id IN ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid) AND r.peak_starts_local = '17:00' AND r.peak_ends_local = '23:00' AND r.peak_target_players = 22) = 2 AND (public.fn_lightning_config('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) ->> 'alert_latency_wait_min_pool')::integer = 22))
-- 20261221174128_lightning_config_peak_afk_and_ring_expansion.sql
-- Part 1 of Lightning Prime Time DB Hardening (2026-12-21):
--   1. Wire alert_latency_wait_min_pool in fn_lightning_config(uuid) & set 22 on .50/1.00.
--   2. Activate evening peak 17:00-23:00 -> 22 players (<= 24) on .50/1.00.
--   3. AFK sitting-out human guard in fn_cash_cluster_human_demand & fn_ca_horse_lightning_pool_room.
--   4. Human-demand ring expansion in must_move/pending_on in fn_ca_lightning_pool_needs_ring.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure))
       IS DISTINCT FROM 'cd7233c78d126318037e04311ccd2e01' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_config';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '1197c335c5daa479501fd38262f220e5' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_cash_cluster_human_demand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_room(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '9b04c667cb2575148e342d10f82515c5' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_ca_horse_lightning_pool_room';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '6cebecf1206ca6bd0f30b12d4e080019' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_ca_lightning_pool_needs_ring';
  END IF;
END
$preimage$;

-- ── 1. Wire alert_latency_wait_min_pool in fn_lightning_config(uuid) ──────
-- Patch in place to preserve every Phase 1-13 key, invariant and zero Horse flags.
DO $patch_cfg$
DECLARE
  v_src text;
  v_old_decl constant text := $od$  v_al_lmin  integer;$od$;
  v_new_decl constant text := $nd$  v_al_lmin  integer;
  v_al_wmin  integer;$nd$;
  v_old_parse constant text := $op$  r := public.fn_lightning_config_number(v_cfg, 'alert_latency_min_samples', 20, 1, 1000000, true);
  v_al_lmin := (r ->> 'value')::integer; IF r ? 'invalid' THEN v_inv := v_inv || (r -> 'invalid'); END IF;$op$;
  v_new_parse constant text := $np$  r := public.fn_lightning_config_number(v_cfg, 'alert_latency_min_samples', 20, 1, 1000000, true);
  v_al_lmin := (r ->> 'value')::integer; IF r ? 'invalid' THEN v_inv := v_inv || (r -> 'invalid'); END IF;
  r := public.fn_lightning_config_number(v_cfg, 'alert_latency_wait_min_pool', 3 * v_size, 0, 1000, true);
  v_al_wmin := (r ->> 'value')::integer; IF r ? 'invalid' THEN v_inv := v_inv || (r -> 'invalid'); END IF;$np$;
  v_old_emit constant text := $oe$    'alert_latency_min_samples', v_al_lmin,
    'alert_latency_p95_ms', v_lc,$oe$;
  v_new_emit constant text := $ne$    'alert_latency_min_samples', v_al_lmin,
    'alert_latency_wait_min_pool', v_al_wmin,
    'alert_latency_p95_ms', v_lc,$ne$;
BEGIN
  v_src := pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure);
  IF position(v_old_decl IN v_src) = 0
     OR position(v_old_parse IN v_src) = 0
     OR position(v_old_emit IN v_src) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_config patch anchors not found';
  END IF;
  v_src := replace(v_src, v_old_decl, v_new_decl);
  v_src := replace(v_src, v_old_parse, v_new_parse);
  v_src := replace(v_src, v_old_emit, v_new_emit);
  EXECUTE v_src;
  IF position('alert_latency_wait_min_pool' IN pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'fn_lightning_config patch failed to emit alert_latency_wait_min_pool';
  END IF;
  IF regexp_replace(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure), '--[^\n]*', '', 'g') ~ 'is_horse|horse_id' THEN
    RAISE EXCEPTION 'fn_lightning_config must not read Horse flags';
  END IF;
END
$patch_cfg$;

-- Configure alert_latency_wait_min_pool = 22 on the two .50/1.00 Lightning
-- clusters (schema-only safe: updates 0 rows on schema-only DB, 2 on prod).
UPDATE public.cash_games
   SET ruleset_snapshot = jsonb_set(
         jsonb_set(
           coalesce(ruleset_snapshot, '{}'::jsonb),
           '{lightning}',
           coalesce(ruleset_snapshot -> 'lightning', '{}'::jsonb),
           true
         ),
         '{lightning,alert_latency_wait_min_pool}',
         '22'::jsonb,
         true
       )
 WHERE id IN (
   '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
   'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid
 );

-- ── 2. Evening peak liquidity (17:00-23:00 -> 22 players) on .50/1.00 ─────
UPDATE public.cash_lightning_prime_time
   SET peak_starts_local = '17:00',
       peak_ends_local = '23:00',
       peak_target_players = 22,
       ruled_by = 'Dan 2026-12-19/2026-12-21 Chicago (10:00-01:00 daily, 17:00-23:00 peak 22, 01:00-02:00 taper)'
 WHERE game_id IN (
   '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid,
   'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid
 );


-- ── 4. AFK / sitting-out human guard in demand & pool room ────────────────
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- A HORSE-ONLY LIGHTNING POOL STANDS DOWN (20261203195013). Human presence is
 -- the demand signal for a Lightning pool, as it is for every hourly cash door.
 -- An unknown profile counts as a person (is_horse IS DISTINCT FROM true).
 -- LIGHTNING PRIME TIME (20261218031113; organic 01:00-02:00 taper
 -- 20261219193500; AFK sitting-out guard 20261221125000): a playing human (or
 -- one actively blinding off inside an open lightning_pool_session, or within
 -- departure dwell) keeps demand true indefinitely; a human parked sitting out
 -- with no open pool session does not hold a Horse pool open past 01:00 AM.
 WITH st AS (
  SELECT public.fn_lightning_prime_time_state(p_game_id, p_now) AS j OFFSET 0
 ), seen AS (
  SELECT
   EXISTS (SELECT 1 FROM public.tables t
            WHERE t.cluster_id = p_game_id
              AND (t.lifecycle <> 'closed' OR t.lifecycle IS NULL)
              AND NOT coalesce(t.is_deleted, false)
              AND EXISTS (SELECT 1 FROM public.table_seats s
                           LEFT JOIN public.profiles p ON p.id = s.user_id
                          WHERE s.table_id = t.id AND s.left_at IS NULL
                            AND s.user_id IS NOT NULL
                            AND NOT coalesce(s.is_sitting_out, false)
                            AND p.is_horse IS DISTINCT FROM true))
   OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
               LEFT JOIN public.profiles p ON p.id = ps.player_id
              WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL
                AND p.is_horse IS DISTINCT FROM true)
   OR EXISTS (SELECT 1 FROM public.cash_player_session cs
               LEFT JOIN public.profiles p ON p.id = cs.player_id
              WHERE cs.cluster_id = p_game_id AND cs.closed_at IS NULL
                AND p.is_horse IS DISTINCT FROM true
                AND NOT EXISTS (
                  SELECT 1 FROM public.table_seats s
                   WHERE s.table_id = cs.table_id
                     AND s.user_id = cs.player_id
                     AND s.left_at IS NULL
                     AND coalesce(s.is_sitting_out, false) IS TRUE)) AS present,
   (SELECT max(t.last_human_seen_at) FROM public.tables t WHERE t.cluster_id = p_game_id) AS last_seen,
   public.fn_cash_human_departure_dwell(p_game_id) AS dwell,
   public.fn_lightning_prime_time_active(p_game_id, p_now) AS prime,
   coalesce((SELECT (st.j ->> 'tapering')::boolean FROM st), false) AS tapering,
   coalesce((SELECT (st.j ->> 'tapering')::boolean
                AND coalesce((st.j ->> 'target_players')::integer, 0)
                    > coalesce((SELECT (public.fn_cash_cluster_lightning_thresholds_probe(cg.ruleset_snapshot -> 'lightning', cg.handedness) ->> 'off')::integer
                                  FROM public.cash_games cg WHERE cg.id = p_game_id), 12)
               FROM st), false) AS taper_hold
 )
 SELECT jsonb_build_object(
   'present', s.present OR s.prime,
   'people_present', s.present,
   'prime_time', s.prime,
   'tapering', s.tapering,
   'last_human_seen_at', s.last_seen,
   'dwell_minutes', (extract(epoch FROM s.dwell) / 60)::integer,
   'within_dwell', coalesce(s.last_seen > p_now - s.dwell, false),
   'demand', s.prime OR s.taper_hold OR s.present OR coalesce(s.last_seen > p_now - s.dwell, false))
 FROM seen s;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_room(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS TABLE(in_pool boolean, players integer, humans integer, target integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259; AFK sitting-out
 -- guard 20261221125000). One row for a cash game: whether it runs as a pool,
 -- the players holding a seat at its open tables (p_exclude is not counted),
 -- how many ACTIVE playing people are seated (excluding sitting-out humans
 -- with no open pool session), and the pool target: one six-max ring per
 -- active person plus two (12 with nobody, 18 with one, 24 with two).
 WITH g AS (
  SELECT cg.id,
         (cg.cluster_mode IN ('lightning', 'pending_off') AND coalesce(cg.lightning_enabled, false)) AS in_pool,
         greatest(2, coalesce(cg.handedness, 6)) AS ring
    FROM public.cash_games cg
   WHERE cg.id = p_game_id
 ), seated AS (
  SELECT s.user_id,
         bool_or(coalesce(p.is_horse, false)) AS horse,
         bool_or(
           NOT coalesce(s.is_sitting_out, false)
           OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                       WHERE ps.cluster_id = g.id
                         AND ps.player_id = s.user_id
                         AND ps.exited_at IS NULL)
         ) AS active_seat
    FROM g
    JOIN public.tables t ON t.cluster_id = g.id
    JOIN public.table_seats s ON s.table_id = t.id
    LEFT JOIN public.profiles p ON p.id = s.user_id
   WHERE NOT coalesce(t.is_deleted, false) AND coalesce(t.lifecycle, '') <> 'closed'
     AND t.tournament_id IS NULL
     AND s.left_at IS NULL AND s.user_id IS NOT NULL
     AND NOT coalesce(s.leave_pending, false)
     AND s.user_id IS DISTINCT FROM p_exclude
   GROUP BY s.user_id
 )
 SELECT g.in_pool,
        (SELECT count(*) FROM seated)::integer,
        (SELECT count(*) FROM seated WHERE NOT horse AND active_seat)::integer,
        (g.ring * ((SELECT count(*) FROM seated WHERE NOT horse AND active_seat) + 2))::integer
   FROM g;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid, uuid) TO service_role;

-- ── 5. Human-demand ring expansion in must_move/pending_on ────────────────
CREATE OR REPLACE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259), PRIME TIME
 -- (20261218031113, 20261218142726), AND ON-DEMAND / MID-TAPER HUMAN RE-BOOST
 -- (20261221125000): admits Rings 2-3 while in lightning, OR in must_move /
 -- pending_on during prime time (bounded by target + one ring), OR whenever an
 -- active playing human sits in any enabled Lightning game below its
 -- ring * (humans + 2) target (both mid-taper re-boost and on-demand seeding
 -- of dormant Lightning stakes).
 SELECT p_game_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.cash_games cg
       WHERE cg.id = p_game_id
         AND coalesce(cg.enabled, false)
         AND coalesce(cg.lightning_enabled, false)
         AND (cg.cluster_mode = 'lightning'
              OR (cg.cluster_mode IN ('must_move', 'pending_on')
                  AND public.fn_lightning_prime_time_active(cg.id)
                  AND coalesce((SELECT r.players
                                  FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), 0)
                      < public.fn_lightning_prime_time_target(p_game_id)
                        + greatest(2, coalesce(cg.handedness, 6)))
              OR (cg.cluster_mode IN ('must_move', 'pending_on')
                  AND coalesce((SELECT r.humans > 0 AND r.players < r.target
                                  FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false)))
    )
    AND coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)
    AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) TO service_role;


-- @probe-for: public.fn_lightning_config
DO $probe$
DECLARE
  v_cfg jsonb;
  v_g uuid := '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid;
BEGIN
  v_cfg := public.fn_lightning_config(v_g);
  IF NOT (v_cfg ? 'alert_latency_wait_min_pool') THEN
    RAISE EXCEPTION 'probe_cfg_missing_wait_min_pool: %', v_cfg;
  END IF;
  IF (v_cfg ->> 'ok')::boolean AND (v_cfg ->> 'alert_latency_wait_min_pool')::integer <> 22 THEN
    RAISE EXCEPTION 'probe_cfg_wait_min_pool_not_22: %', v_cfg ->> 'alert_latency_wait_min_pool';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;


COMMIT;
