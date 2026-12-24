-- WAVE 4 LIGHTNING DEEP AUDIT HARDENING (2026-12-22)
--
-- Permanent hard-coded SQL fixes for all verified DB & ops audit findings:
--   1. Active-only human demand & pool sizing: fn_cash_cluster_human_demand and
--      fn_ca_horse_lightning_pool_room require active non-sat-out non-disconnected
--      pool sessions (ps.state NOT IN ('sit_out','disconnected','leaving','closed')
--      AND anchor seat NOT sitting out); fn_cash_prime_time_census &
--      fn_cash_lightning_taper_health exclude sat-out humans with no active pool
--      session from suppressing post-taper stranded-Horses alerts.
--   2. Durable morning digest persistence: fn_cash_lightning_morning_digest
--      persists its daily summary into public.lightning_alert_sweep_state under
--      a deterministic UUID key ('morning_digest:<uuid>') satisfying both
--      key_shape and detail_bounded constraints.
--   3. Indexed dormant demand & lobby reads: CONCURRENTLY preamble indexes on
--      lightning_pool_session(player_id) and cash_player_session(cluster_id, opened_at DESC),
--      plus joining dormant games early and using indexed cash_player_session_id FK
--      in fn_cash_lightning_dormant_demand.
--   4. Cluster mode enforcement in prime-time floor compliance:
--      fn_lightning_prime_time_check and fn_lightning_prime_time_evening_report
--      require cluster_mode = 'lightning' for an in-window floor check to pass.
--   5. Runbook mapping for lightning_bomb_pot in fn_lightning_alert_raise.
--   6. Overnight session-day anchoring for fn_lightning_prime_time_evening_report(NULL)
--      and NULL-safe leg filter (coalesce(a.leg, '') NOT IN (...)).
--   7. Anchor-specific orphan reaper in fn_ca_lightning_reap_orphaned_sessions
--      (dead anchor seat reaped cleanly without blocking re-entry; emits skipped_active).
--   8. Closed/disabled game guards (enabled, lightning_enabled, closed_at IS NULL)
--      in fn_lightning_prime_time_lobby_read v_next and fn_cash_lightning_dormant_demand.
--   9. Dynamic taper collapse window (75% of taper_minutes) in fn_cash_lightning_taper_health
--      and bounded LIMIT 2000 retention DELETE in fn_lightning_prime_time_check.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) = 'bfd2b3beb94c3f5dd97c61afcc4cf7bc' AND md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_room(uuid,uuid)'::regprocedure)) = '22a89594d968e4d33e776cde8e8bdf80' AND md5(pg_get_functiondef('public.fn_cash_prime_time_census(uuid)'::regprocedure)) = 'a3809d2420be7a3f05936ce1d5463d8b' AND md5(pg_get_functiondef('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)'::regprocedure)) = 'c9783e3e5f8208543e3a0638ba51bc5d' AND md5(pg_get_functiondef('public.fn_cash_lightning_morning_digest(date)'::regprocedure)) = 'bf55adccb00113d5221b04362cb50006' AND md5(pg_get_functiondef('public.fn_cash_lightning_dormant_demand(integer)'::regprocedure)) = '52d0b16cd3649effca058fb25ede17db' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = '239a3680a4eca5eca367c54df80bf917' AND md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure)) = '25b1578be118c9ccc17ad2c8d128381e' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure)) = 'bb3199c098431408e4b5d6f0e1f8e84b' AND md5(pg_get_functiondef('public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)'::regprocedure)) = '7e78ab54d726c4adf1a06ba371803c6c' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ab7958a3be649c293989e053170b7678' AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_index i ON i.indexrelid = c.oid WHERE n.nspname = 'public' AND c.relname = 'idx_lightning_pool_session_player_id' AND i.indisvalid) AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_index i ON i.indexrelid = c.oid WHERE n.nspname = 'public' AND c.relname = 'idx_cash_player_session_cluster_opened' AND i.indisvalid)
-- @nullable: cash_player_session.cluster_id

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_lightning_pool_session_player_id
  ON public.lightning_pool_session (player_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_player_session_cluster_opened
  ON public.cash_player_session (cluster_id, opened_at DESC)
  WHERE cluster_id IS NOT NULL;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Verify concurrent preamble indexes are present and valid (indisvalid = true).
DO $assert_concurrent_indexes$
DECLARE
  v_idx text;
  v_valid boolean;
BEGIN
  FOREACH v_idx IN ARRAY ARRAY[
    'idx_lightning_pool_session_player_id',
    'idx_cash_player_session_cluster_opened'
  ] LOOP
    SELECT i.indisvalid INTO v_valid
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_index i ON i.indexrelid = c.oid
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;
    IF v_valid IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Concurrent preamble index public.% is missing or invalid (indisvalid=%)',
        v_idx, coalesce(v_valid::text, 'NULL');
    END IF;
  END LOOP;
END $assert_concurrent_indexes$;

-- Pre-image MD5 guards verified live on production (2026-12-22T20:27Z).
DO $preimage_guard$
DECLARE
  v_pair record;
  v_got text;
BEGIN
  FOR v_pair IN
    SELECT * FROM (VALUES
      ('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)', '900aa7f49105cd90f4de77ad2887bfc2'),
      ('public.fn_ca_horse_lightning_pool_room(uuid,uuid)', '9799771d8cb3cd267ac06cab7ece3aaf'),
      ('public.fn_cash_prime_time_census(uuid)', 'a7c073392e37b64633692ea66ba8396e'),
      ('public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamp with time zone)', '704ab190de2a7ba7041980164796b91e'),
      ('public.fn_cash_lightning_morning_digest(date)', 'b0f701385b04f3fbdfcbca6a3ef31434'),
      ('public.fn_cash_lightning_dormant_demand(integer)', 'dee38d6b67d0f5f741e96c4c19ef6c59'),
      ('public.fn_lightning_prime_time_check()', 'ffa6dbf65fe0f0cc399d8812653be59b'),
      ('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)', '052da7888422946d548c12130ae0ef00'),
      ('public.fn_lightning_prime_time_evening_report(date)', '20e2d5e07606bdaf728b390dbf9ffff0'),
      ('public.fn_ca_lightning_reap_orphaned_sessions(text,timestamp with time zone,integer)', '1dc4d3b122db83f54d925d1be0b0b63c'),
      ('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)', 'e7ef392d277581894400d09d3d019878')
    ) AS t(sig, expected_md5)
  LOOP
    SELECT md5(pg_get_functiondef(v_pair.sig::regprocedure)) INTO v_got;
    IF v_got IS DISTINCT FROM v_pair.expected_md5 THEN
      RAISE EXCEPTION 'Wave 4 pre-image mismatch for %: got %, expected %',
        v_pair.sig, coalesce(v_got, 'NULL'), v_pair.expected_md5;
    END IF;
  END LOOP;
END $preimage_guard$;

-- 1. Active-only human demand (exclude sat-out / disconnected pool sessions).
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- WAVE 4 ACTIVE HUMAN DEMAND GUARD (20261222204500): a playing human (or one
 -- actively in an open non-sat-out non-disconnected lightning_pool_session with
 -- a non-sitting-out anchor seat, or within departure dwell) keeps demand true
 -- indefinitely; a human parked sitting out or disconnected does not hold a
 -- Horse pool open past 01:00 AM. Missing profile counts as a person (Law 10.5).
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
               LEFT JOIN public.table_seats ts ON ts.id = ps.anchor_seat_id
              WHERE ps.cluster_id = p_game_id
                AND ps.exited_at IS NULL
                AND ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')
                AND (ts.id IS NULL OR (ts.left_at IS NULL AND NOT coalesce(ts.is_sitting_out, false)))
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

-- 2. Active-only human pool sizing (exclude sat-out / disconnected pool sessions).
CREATE OR REPLACE FUNCTION public.fn_ca_horse_lightning_pool_room(p_game_id uuid, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS TABLE(in_pool boolean, players integer, humans integer, target integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- WAVE 4 POOL SIZING GUARD (20261222204500): counts only active non-sitting-out
 -- non-disconnected humans so an AFK/disconnected human does not inflate the
 -- pool target by an extra six-max ring.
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
                         AND ps.exited_at IS NULL
                         AND ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')
                         AND NOT coalesce(s.is_sitting_out, false))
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

-- 3. Prime-time census counts active playing people (excluding sat-out/disconnected humans).
CREATE OR REPLACE FUNCTION public.fn_cash_prime_time_census(p_game_id uuid)
 RETURNS TABLE(players integer, people integer, live_tables integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  WITH p AS (
    SELECT s.user_id AS player_id,
           NOT coalesce(s.is_sitting_out, false) AS is_active
      FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
     WHERE t.cluster_id = p_game_id AND NOT coalesce(t.is_deleted, false)
       AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
       AND s.left_at IS NULL AND s.user_id IS NOT NULL
    UNION ALL
    SELECT ps.player_id,
           (ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')
            AND NOT EXISTS (SELECT 1 FROM public.table_seats ts
                             WHERE ts.id = ps.anchor_seat_id
                               AND coalesce(ts.is_sitting_out, false))) AS is_active
      FROM public.lightning_pool_session ps
     WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL
  ), agg AS (
    SELECT p.player_id, bool_or(p.is_active) AS is_active
      FROM p
     GROUP BY p.player_id
  )
  SELECT (SELECT count(*) FROM agg)::integer,
         (SELECT count(*) FROM agg LEFT JOIN public.profiles pr ON pr.id = agg.player_id
           WHERE pr.is_horse IS DISTINCT FROM true AND agg.is_active)::integer,
         (SELECT count(*) FROM public.tables t
           WHERE t.cluster_id = p_game_id AND NOT coalesce(t.is_deleted, false)
             AND t.lifecycle = 'live' AND t.tournament_id IS NULL
             AND EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.table_id = t.id AND s.left_at IS NULL))::integer;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_prime_time_census(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_prime_time_census(uuid) TO service_role;

-- 4. Taper health guard: dynamic collapse window (75% of taper_minutes).
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_taper_health(p_game_id uuid, p_label text, p_state jsonb, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 TAPER HEALTH GUARD (20261222204500): dynamic collapse window
-- (60 s .. 75% of taper_minutes) AND unbounded post-taper stranded-Horses check
-- using active-only human census so sat-out humans never suppress alerts.
DECLARE
  v_key text := 'lightning_prime_time_taper:' || p_game_id;
  v_tapering boolean := coalesce((p_state ->> 'tapering')::boolean, false);
  v_active boolean := coalesce((p_state ->> 'active')::boolean, false);
  v_taper_s numeric := (p_state ->> 'taper_s')::numeric;
  v_since_end_s numeric := (p_state ->> 'since_taper_end_s')::numeric;
  v_taper_collapse_max_s numeric := greatest(60.0, coalesce((p_state ->> 'taper_minutes')::numeric, 60.0) * 60.0 * 0.75);
  v_players integer := 0;
  v_people integer := 0;
  v_tables integer := 0;
  v_dem jsonb;
  v_fault text := NULL;
BEGIN
  IF v_active THEN
    PERFORM public.fn_lightning_alert_close(v_key);
    RETURN jsonb_build_object('status', 'active_skip');
  END IF;

  SELECT c.players, c.people, c.live_tables
    INTO v_players, v_people, v_tables
    FROM public.fn_cash_prime_time_census(p_game_id) c;

  IF v_tapering AND v_taper_s IS NOT NULL AND v_taper_s >= 60 AND v_taper_s <= v_taper_collapse_max_s THEN
    IF coalesce(v_players, 0) = 0 AND coalesce(v_people, 0) = 0 THEN
      v_fault := format('%s collapsed to 0 players %s s into its organic taper (expected gradual wind-down)',
                        p_label, round(v_taper_s));
    END IF;
  ELSIF NOT v_tapering AND v_since_end_s IS NOT NULL AND v_since_end_s >= 900 THEN
    v_dem := public.fn_cash_cluster_human_demand(p_game_id, p_at);
    IF coalesce(v_people, 0) = 0
       AND NOT coalesce((v_dem ->> 'people_present')::boolean, false)
       AND NOT coalesce((v_dem ->> 'within_dwell')::boolean, false)
       AND coalesce(v_players, 0) > 2 THEN
      v_fault := format('%s still has %s players seated %s min after taper ended with 0 humans',
                        p_label, v_players, round(v_since_end_s / 60.0));
    END IF;
  END IF;

  IF v_fault IS NOT NULL THEN
    PERFORM public.fn_lightning_alert_raise('prime_time_taper', p_game_id, v_key, 'warning', v_fault,
      jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                         'tapering', v_tapering, 'taper_s', v_taper_s, 'since_taper_end_s', v_since_end_s));
    RETURN jsonb_build_object('status', 'raised', 'fault', v_fault);
  END IF;

  PERFORM public.fn_lightning_alert_close(v_key);
  RETURN jsonb_build_object('status', 'ok', 'players', v_players, 'people', v_people);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_taper_health(uuid, text, jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_taper_health(uuid, text, jsonb, timestamp with time zone) TO service_role;

-- 5. Dormant stake demand: exclude closed games, join dormant early, use indexed FK.
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_dormant_demand(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 DORMANT STAKE DEMAND TRACKER (20261222204500): excludes closed games,
-- restricts session scans to dormant games early (using idx_cash_player_session_cluster_opened
-- and lightning_pool_session_by_entered), and deduplicates via indexed
-- lightning_pool_session.cash_player_session_id FK.
  WITH win AS MATERIALIZED (
    SELECT d.days,
           t.at,
           t.at - make_interval(days => d.days) AS since
      FROM (SELECT least(greatest(coalesce(p_days, 14), 1), 90) AS days) d
      CROSS JOIN (SELECT clock_timestamp() AS at) t
  ),
  dormant AS MATERIALIZED (
    SELECT cg.id AS game_id, cg.name, cg.cluster_mode, cg.handedness,
           (SELECT count(DISTINCT s.user_id)::integer
              FROM public.table_seats s
              JOIN public.tables t ON t.id = s.table_id
              LEFT JOIN public.profiles pr ON pr.id = s.user_id
             WHERE t.cluster_id = cg.id
               AND s.left_at IS NULL
               AND s.user_id IS NOT NULL
               AND coalesce(s.is_sitting_out, false) = false
               AND NOT coalesce(t.is_deleted, false)
               AND coalesce(t.lifecycle, '') <> 'closed'
               AND t.tournament_id IS NULL
               AND pr.is_horse IS DISTINCT FROM true) AS live_seated
      FROM public.cash_games cg
     WHERE coalesce(cg.enabled, false)
       AND coalesce(cg.lightning_enabled, false)
       AND cg.closed_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_lightning_prime_time p
          WHERE p.game_id = cg.id AND p.enabled
       )
  ),
  human_pool AS MATERIALIZED (
    SELECT ps.cluster_id, ps.player_id, ps.entered_at,
           coalesce(ps.hands, 0)::integer AS hands
      FROM dormant d
      JOIN public.lightning_pool_session ps ON ps.cluster_id = d.game_id
      CROSS JOIN win
     WHERE ps.entered_at >= win.since
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = ps.player_id AND pr.is_horse
       )
  ),
  human_must_move AS MATERIALIZED (
    SELECT cs.id, cs.cluster_id, cs.player_id, cs.opened_at,
           coalesce(cs.hr_hands_played, 0)::integer AS hands
      FROM dormant d
      JOIN public.cash_player_session cs ON cs.cluster_id = d.game_id
      CROSS JOIN win
     WHERE cs.opened_at >= win.since
       AND NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = cs.player_id AND pr.is_horse
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.lightning_pool_session lp
          WHERE lp.cash_player_session_id = cs.id
       )
  ),
  all_human_sessions AS (
    SELECT hp.cluster_id AS game_id,
           hp.player_id,
           hp.entered_at AS started_at,
           hp.hands
      FROM human_pool hp
    UNION ALL
    SELECT mm.cluster_id AS game_id,
           mm.player_id,
           mm.opened_at AS started_at,
           mm.hands
      FROM human_must_move mm
  ),
  stats AS (
    SELECT hs.game_id,
           count(*)::integer AS human_sessions,
           count(DISTINCT hs.player_id)::integer AS unique_humans,
           coalesce(sum(hs.hands), 0)::integer AS human_hands,
           max(hs.started_at) AS last_human_at
      FROM all_human_sessions hs
     GROUP BY hs.game_id
  )
  SELECT jsonb_build_object(
    'window_days', (SELECT days FROM win),
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'stakes', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'game_id', d.game_id,
               'name', d.name,
               'cluster_mode', d.cluster_mode,
               'live_seated', d.live_seated,
               'human_sessions', coalesce(st.human_sessions, 0),
               'unique_humans', coalesce(st.unique_humans, 0),
               'human_hands', coalesce(st.human_hands, 0),
               'last_human_at', st.last_human_at,
               'recommended_promote',
                 (coalesce(st.unique_humans, 0) >= 6 AND (coalesce(st.human_hands, 0) >= 200 OR coalesce(st.human_sessions, 0) >= 12))
             ) ORDER BY coalesce(st.unique_humans, 0) DESC, d.live_seated DESC, d.name)
        FROM dormant d
        LEFT JOIN stats st ON st.game_id = d.game_id
    ), '[]'::jsonb)
  );
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_dormant_demand(integer) TO service_role;

-- 6. Alert runbook mapping: include lightning_bomb_pot -> #bomb_pot.
CREATE OR REPLACE FUNCTION public.fn_lightning_alert_raise(p_check text, p_cluster_id uuid, p_key text, p_severity text, p_message text, p_context jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id        uuid;
  v_sev       text := lower(coalesce(p_severity, 'info'));
  v_entity_id text := coalesce(p_cluster_id::text, p_context ->> 'table_id');
  v_recent    integer;
  v_anchor    text;
BEGIN
  IF v_sev = 'critical' THEN
    IF EXISTS (SELECT 1 FROM public.financial_alerts fa
                WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
                  AND fa.context ->> 'dedupe_key' = p_key
                  AND fa.severity = 'critical') THEN
      RETURN 'open';
    END IF;
    IF EXISTS (SELECT 1 FROM public.financial_alerts fa
                WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
                  AND fa.context ->> 'dedupe_key' = p_key) THEN
      SELECT count(*) INTO v_recent
        FROM public.financial_alerts fa
       WHERE fa.created_at > now() - interval '1 minute'
         AND fa.source = 'lightning_alerts'
         AND fa.context ->> 'channel' = 'server_rpc';
      IF v_recent >= 60 THEN
        RETURN 'rate_limited';
      END IF;
      UPDATE public.financial_alerts fa
         SET resolved = true,
             resolved_at = clock_timestamp(),
             resolution = 'Superseded by critical escalation in fn_lightning_alert_raise.',
             context = coalesce(fa.context, '{}'::jsonb)
               || jsonb_build_object('superseded_by', 'critical_escalation')
       WHERE fa.source = 'lightning_alerts'
         AND fa.resolved IS NOT TRUE
         AND fa.context ->> 'dedupe_key' = p_key
         AND fa.severity IS DISTINCT FROM 'critical';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.financial_alerts fa
                 WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
                   AND fa.context ->> 'dedupe_key' = p_key) THEN
    RETURN 'open';
  END IF;
  v_anchor := CASE
    WHEN p_check = 'lightning_bomb_pot' THEN 'bomb_pot'
    WHEN p_check IN ('prime_time_config', 'prime_time_ramp', 'prime_time_floor', 'prime_time_taper',
                     'bomb_pot', 'latency_regression', 'stranded_anchor_seat',
                     'person_experience', 'evening_rehearsal', 'backup_certification') THEN p_check
    ELSE NULL
  END;
  v_id := public.fn_raise_server_financial_alert(
    p_severity, 'lightning_alerts', p_message,
    CASE WHEN v_anchor IS NOT NULL
         THEN jsonb_build_object('runbook', 'docs/runbooks/lightning-prime-time.md#' || v_anchor)
         ELSE '{}'::jsonb END
    || coalesce(p_context, '{}'::jsonb) || jsonb_build_object(
      'check', p_check, 'cluster_id', p_cluster_id, 'scope_id', p_key),
    p_key, v_entity_id);
  RETURN CASE WHEN v_id IS NULL THEN 'rate_limited' ELSE 'raised' END;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_alert_raise(text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_raise(text, uuid, text, text, text, jsonb) TO service_role;

-- 7. Prime-time check: enforce cluster_mode = 'lightning' in-window + bounded retention delete.
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_check()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 PRIME TIME CHECK (20261222204500): requires g.cluster_mode = 'lightning'
-- for in-window floor compliance so a ruled game stuck in must_move cannot pass,
-- and bounds retention DELETE to 2000 rows per 5-min run. Reads no Horse flag (Law 10.5).
DECLARE
  r record; g record; v_state jsonb; v_players integer; v_people integer; v_tables integer;
  v_ok boolean; v_ramp_ok boolean; v_out jsonb := '[]'::jsonb; v_key text; v_th jsonb;
  v_fault text; v_local time; v_in_window boolean;
BEGIN
  FOR r IN SELECT * FROM public.cash_lightning_prime_time WHERE enabled ORDER BY game_id LOOP
    v_fault := NULL;
    SELECT cg.id, cg.enabled, cg.lightning_enabled, cg.handedness, cg.cluster_mode, cg.ruleset_snapshot
      INTO g FROM public.cash_games cg WHERE cg.id = r.game_id;
    IF NOT FOUND THEN
      v_fault := 'the game no longer exists';
    ELSIF NOT coalesce(g.enabled, false) THEN
      v_fault := 'the game is switched off';
    ELSIF NOT coalesce(g.lightning_enabled, false) THEN
      v_fault := 'Lightning is switched off for the game';
    ELSE
      v_th := public.fn_cash_cluster_lightning_thresholds_probe(g.ruleset_snapshot -> 'lightning', g.handedness);
      IF (v_th ->> 'off')::integer >= r.min_players THEN
        v_fault := format('its Lightning OFF line (%s) is at or above the ruled floor (%s), so it would stand down at the floor',
                          v_th ->> 'off', r.min_players);
      ELSIF least((v_th ->> 'on')::integer, r.min_players) > r.target_players THEN
        v_fault := format('it converts at %s but its pool is filled only to %s',
                          least((v_th ->> 'on')::integer, r.min_players), r.target_players);
      END IF;
    END IF;
    v_key := 'lightning_prime_time_config:' || r.game_id;
    IF v_fault IS NOT NULL THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_config', r.game_id, v_key, 'critical',
        format('%s cannot meet its prime-time ruling: %s', r.label, v_fault),
        jsonb_build_object('fault', v_fault, 'min_players', r.min_players,
                           'target_players', r.target_players, 'thresholds', v_th));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;

    v_state := public.fn_lightning_prime_time_state(r.game_id);
    IF NOT coalesce((v_state ->> 'active')::boolean, false) THEN
      PERFORM public.fn_lightning_alert_close('lightning_prime_time_ramp:' || r.game_id);
      PERFORM public.fn_lightning_alert_close('lightning_prime_time_floor:' || r.game_id);
      PERFORM public.fn_cash_lightning_taper_health(r.game_id, r.label, v_state);
      CONTINUE;
    END IF;
    v_in_window := (v_state ->> 'in_window')::boolean;
    v_local := (clock_timestamp() AT TIME ZONE r.tz)::time;
    SELECT c.players, c.people, c.live_tables INTO v_players, v_people, v_tables
      FROM public.fn_cash_prime_time_census(r.game_id) c;
    v_ok := NOT v_in_window OR (g.cluster_mode = 'lightning' AND v_players >= r.min_players AND v_tables >= 2);
    v_ramp_ok := v_in_window
                 OR coalesce((v_state ->> 'in_ramp_s')::numeric, 0) < 900
                 OR (v_players >= least(r.min_players, 2 * greatest(2, coalesce(g.handedness, 6)))
                     AND v_tables >= 2);
    INSERT INTO public.cash_lightning_prime_time_checks
      (game_id, in_window, cluster_mode, players, people, live_tables, min_players, ok)
    VALUES (r.game_id, v_in_window, g.cluster_mode, v_players, v_people, v_tables,
            r.min_players, v_ok AND v_ramp_ok AND v_fault IS NULL);

    v_key := 'lightning_prime_time_ramp:' || r.game_id;
    IF NOT v_ramp_ok THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_ramp', r.game_id, v_key, 'critical',
        format('%s is behind its prime-time ramp: %s players on %s live tables with the window opening at %s',
               r.label, v_players, v_tables, to_char(r.starts_local, 'HH24:MI')),
        jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                           'cluster_mode', g.cluster_mode, 'min_players', r.min_players));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;

    v_key := 'lightning_prime_time_floor:' || r.game_id;
    IF NOT v_ok AND coalesce((v_state ->> 'since_start_s')::numeric, 0) >= 900 THEN
      PERFORM public.fn_lightning_alert_raise('prime_time_floor', r.game_id, v_key, 'critical',
        format('%s is below its prime-time floor: %s players on %s live tables in mode %s (needs %s+ on 2+ tables in lightning)',
               r.label, v_players, v_tables, coalesce(g.cluster_mode, 'unknown'), r.min_players),
        jsonb_build_object('players', v_players, 'people', v_people, 'live_tables', v_tables,
                           'cluster_mode', g.cluster_mode, 'min_players', r.min_players));
    ELSIF v_ok AND v_in_window THEN
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'players', v_players, 'people', v_people,
                                         'live_tables', v_tables, 'mode', g.cluster_mode,
                                         'ok', v_ok AND v_ramp_ok AND v_fault IS NULL);
  END LOOP;

  FOR r IN
    SELECT lg.id AS game_id, lg.name,
           (SELECT count(*) FROM public.tables t
             WHERE t.cluster_id = lg.id AND NOT coalesce(t.is_deleted, false)
               AND coalesce(t.lifecycle, '') <> 'closed' AND t.tournament_id IS NULL
               AND coalesce(t.bomb_pot_enabled, false))::integer AS bomb_tables
      FROM public.cash_games lg
     WHERE coalesce(lg.lightning_enabled, false) AND coalesce(lg.enabled, false)
     ORDER BY lg.id
  LOOP
    v_key := 'lightning_bomb_pot:' || r.game_id;
    IF r.bomb_tables > 0 THEN
      PERFORM public.fn_lightning_alert_raise('lightning_bomb_pot', r.game_id, v_key, 'critical',
        format('%s is a Lightning game with a bomb pot switched on at %s open table(s)', r.name, r.bomb_tables),
        jsonb_build_object('bomb_tables', r.bomb_tables));
    ELSE
      PERFORM public.fn_lightning_alert_close(v_key);
    END IF;
  END LOOP;

  DELETE FROM public.cash_lightning_prime_time_checks
   WHERE ctid IN (
     SELECT ctid FROM public.cash_lightning_prime_time_checks
      WHERE checked_at < clock_timestamp() - interval '60 days'
      LIMIT 2000
   );
  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_check() TO service_role;

-- 8. Evening report: enforce cluster_mode = 'lightning', anchor NULL date to overnight
--    session-day, and NULL-safe leg filter.
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_evening_report(p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 EVENING REPORT (20261222204500): enforces cluster_mode = 'lightning' in
-- floor compliance, anchors p_date IS NULL to the active overnight session-day
-- (before starts_local -> yesterday), and fixes NULL-safe leg filtering.
-- Reads no Horse flag (Law 10.5).
DECLARE
  r record; v_date date; v_eff_ends time; v_win_sec numeric;
  v_local_d date; v_local_t time; v_report_date date;
  v_from timestamptz; v_to timestamptz; v_taper_to timestamptz; v_upto timestamptz;
  v_hours numeric; v_games jsonb := '[]'::jsonb; v_checks jsonb; v_hands jsonb; v_people jsonb;
  v_alerts jsonb; v_hourly jsonb; v_taper jsonb; v_score jsonb; v_ops jsonb;
  v_met boolean := true; v_game_met boolean; v_srv_alerts integer := 0;
BEGIN
  v_report_date := coalesce(
    p_date,
    CASE WHEN (clock_timestamp() AT TIME ZONE 'America/Chicago')::time >= time '10:00'
         THEN (clock_timestamp() AT TIME ZONE 'America/Chicago')::date
         ELSE (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1 END
  );

  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.label LOOP
    v_local_d := (clock_timestamp() AT TIME ZONE r.tz)::date;
    v_local_t := (clock_timestamp() AT TIME ZONE r.tz)::time;
    v_date := coalesce(p_date, CASE WHEN v_local_t >= r.starts_local THEN v_local_d ELSE v_local_d - 1 END);
    v_eff_ends := CASE WHEN r.weekend_ends_local IS NOT NULL AND extract(dow FROM v_date) IN (5, 6)
                       THEN r.weekend_ends_local ELSE r.ends_local END;
    v_win_sec := CASE WHEN v_eff_ends > r.starts_local
                      THEN extract(epoch FROM (v_eff_ends - r.starts_local))
                      ELSE 86400.0 - extract(epoch FROM (r.starts_local - v_eff_ends)) END;
    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := LEAST(
      ((v_date + CASE WHEN v_eff_ends <= r.starts_local THEN 1 ELSE 0 END) + v_eff_ends) AT TIME ZONE r.tz,
      v_from + make_interval(secs => v_win_sec)
    );
    v_taper_to := v_to + make_interval(mins => coalesce(r.taper_minutes, 0));
    v_upto := least(v_to, clock_timestamp());
    v_hours := greatest(extract(epoch FROM (v_upto - v_from)) / 3600.0, 0);

    SELECT jsonb_build_object(
             'checks', count(*),
             'minutes_covered', count(*) * 5,
             'minutes_at_floor', count(*) FILTER (WHERE c.cluster_mode = 'lightning' AND c.players >= r.min_players AND c.live_tables >= 2) * 5,
             'minutes_below_floor', count(*) FILTER (WHERE NOT (c.cluster_mode = 'lightning' AND c.players >= r.min_players AND c.live_tables >= 2)) * 5,
             'players_min', min(c.players), 'players_avg', round(avg(c.players), 1), 'players_max', max(c.players),
             'tables_min', min(c.live_tables), 'tables_avg', round(avg(c.live_tables), 1), 'tables_max', max(c.live_tables),
             'people_max', max(c.people),
             'first_below_floor', min(c.checked_at AT TIME ZONE r.tz)
                                    FILTER (WHERE NOT (c.cluster_mode = 'lightning' AND c.players >= r.min_players AND c.live_tables >= 2))),
           count(*) > 0 AND bool_and(c.cluster_mode = 'lightning' AND c.players >= r.min_players AND c.live_tables >= 2)
      INTO v_checks, v_game_met
      FROM public.cash_lightning_prime_time_checks c
     WHERE c.game_id = r.game_id AND c.in_window
       AND c.checked_at >= v_from AND c.checked_at < v_to;

    SELECT jsonb_build_object(
             'hands', coalesce(sum(m.hands), 0),
             'hands_per_hour', CASE WHEN v_hours > 0 THEN round(coalesce(sum(m.hands), 0) / v_hours, 1) END,
             'seats_dealt', coalesce(sum(m.seats_dealt), 0),
             'person_hands', coalesce(sum(m.person_hands), 0),
             'wagered', coalesce(sum(m.wagered), 0),
             'rake', coalesce(sum(m.rake), 0),
             'person_rake', coalesce(sum(m.person_rake), 0),
             'minutes_with_hands', count(*) FILTER (WHERE m.hands > 0),
             'measured_from', min(m.minute AT TIME ZONE r.tz))
      INTO v_hands
      FROM public.cash_lightning_game_minute m
     WHERE m.game_id = r.game_id AND m.minute >= v_from AND m.minute < v_to;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'hour', to_char(x.h AT TIME ZONE r.tz, 'HH24:MI'), 'hands', x.hands,
             'wagered', x.wagered, 'person_hands', x.person_hands,
             'players_avg', x.players_avg, 'tables_avg', x.tables_avg) ORDER BY x.h), '[]'::jsonb)
      INTO v_hourly
      FROM (SELECT gs.h,
                   (SELECT coalesce(sum(m.hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS hands,
                   (SELECT coalesce(sum(m.wagered), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS wagered,
                   (SELECT coalesce(sum(m.person_hands), 0) FROM public.cash_lightning_game_minute m
                     WHERE m.game_id = r.game_id AND m.minute >= gs.h AND m.minute < gs.h + interval '1 hour') AS person_hands,
                   (SELECT round(avg(c.players), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS players_avg,
                   (SELECT round(avg(c.live_tables), 1) FROM public.cash_lightning_prime_time_checks c
                     WHERE c.game_id = r.game_id AND c.in_window AND c.checked_at >= gs.h AND c.checked_at < gs.h + interval '1 hour') AS tables_avg
              FROM generate_series(v_from, v_to - interval '1 hour', interval '1 hour') gs(h)) x;

    SELECT jsonb_build_object(
             'window', CASE WHEN coalesce(r.taper_minutes, 0) > 0
                            THEN format('%s-%s %s', to_char(v_to AT TIME ZONE r.tz, 'HH24:MI'),
                                        to_char(v_taper_to AT TIME ZONE r.tz, 'HH24:MI'), r.tz)
                            ELSE NULL END,
             'taper_minutes', coalesce(r.taper_minutes, 0),
             'hands', coalesce((SELECT sum(m.hands) FROM public.cash_lightning_game_minute m
                                 WHERE m.game_id = r.game_id AND m.minute >= v_to AND m.minute < v_taper_to), 0),
             'minutes_with_hands', coalesce((SELECT count(*) FILTER (WHERE m.hands > 0)
                                               FROM public.cash_lightning_game_minute m
                                              WHERE m.game_id = r.game_id AND m.minute >= v_to AND m.minute < v_taper_to), 0),
             'buckets_10m', CASE WHEN coalesce(r.taper_minutes, 0) > 0 THEN
               coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'bucket', to_char(b.h AT TIME ZONE r.tz, 'HH24:MI'),
                          'hands', coalesce((SELECT sum(m.hands) FROM public.cash_lightning_game_minute m
                                              WHERE m.game_id = r.game_id AND m.minute >= b.h AND m.minute < b.h + interval '10 minutes'), 0))
                          ORDER BY b.h)
                   FROM generate_series(v_to, v_taper_to - interval '10 minutes', interval '10 minutes') b(h)), '[]'::jsonb)
               ELSE '[]'::jsonb END)
      INTO v_taper;

    SELECT jsonb_build_object(
             'persons', count(DISTINCT ps.player_id),
             'sessions', count(*),
             'dealt_in', count(*) FILTER (WHERE ps.first_hand_at IS NOT NULL),
             'never_dealt', count(*) FILTER (WHERE ps.first_hand_at IS NULL AND ps.exited_at IS NOT NULL),
             'join_to_first_hand_s_p50', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_p95', round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (ps.first_hand_at - ps.entered_at))))::numeric, 1),
             'join_to_first_hand_s_max', round(max(extract(epoch FROM (ps.first_hand_at - ps.entered_at)))::numeric, 1),
             'early_leaves', count(*) FILTER (WHERE ps.exited_at IS NOT NULL AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off'),
             'session_hands', coalesce(sum(ps.hands), 0))
      INTO v_people
      FROM public.cash_lightning_person_session ps
     WHERE ps.game_id = r.game_id AND ps.entered_at < v_to
       AND ps.entered_at >= v_from - interval '24 hours'
       AND coalesce(ps.exited_at, 'infinity'::timestamptz) > v_from;

    v_people := v_people || (
      SELECT jsonb_build_object(
               'wait_ms_p50', (percentile_cont(0.5) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_p95', (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0),
               'wait_ms_max', max(ph.waited_ms),
               'waits_measured', count(ph.waited_ms))
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= v_from AND ph.formed_at < v_to);

    WITH a AS (
      SELECT fa.severity, fa.message, fa.created_at, fa.resolved, fa.resolved_at,
             fa.context ->> 'check' AS chk, fa.context ->> 'leg' AS leg
        FROM public.financial_alerts fa
       WHERE fa.source = 'lightning_alerts'
         AND fa.created_at >= v_from - make_interval(mins => r.ramp_minutes)
         AND fa.created_at < v_taper_to + interval '1 hour'
         AND fa.context ->> 'cluster_id' = r.game_id::text)
    SELECT jsonb_build_object(
             'raised', (SELECT count(*) FROM a),
             'closed', (SELECT count(*) FROM a WHERE a.resolved),
             'open', (SELECT count(*) FROM a WHERE a.resolved IS NOT TRUE),
             'by_check', (SELECT coalesce(jsonb_object_agg(z.chk, z.n), '{}'::jsonb)
                            FROM (SELECT a.chk, count(*) AS n FROM a WHERE a.chk IS NOT NULL GROUP BY a.chk) z),
             'list', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'check', a.chk, 'severity', a.severity,
                        'raised', to_char(a.created_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'closed', to_char(a.resolved_at AT TIME ZONE r.tz, 'HH24:MI'),
                        'message', left(a.message, 300)) ORDER BY a.created_at), '[]'::jsonb) FROM a)),
           coalesce((SELECT count(*)::integer FROM a
                      WHERE a.chk IS DISTINCT FROM 'latency_regression'
                         OR coalesce(a.leg, '') NOT IN ('idle_to_match', 'fast_fold_to_next_hand',
                                                        'normal_fold_to_next_hand', 'fold_watch_to_next_hand')), 0)
      INTO v_alerts, v_srv_alerts;

    v_score := jsonb_build_object(
      'floor_pct', CASE WHEN coalesce((v_checks ->> 'checks')::numeric, 0) > 0
                        THEN round(100.0 * coalesce((v_checks ->> 'minutes_at_floor')::numeric, 0)
                                   / nullif((v_checks ->> 'minutes_covered')::numeric, 0), 1)
                        ELSE NULL END,
      'human_sessions', coalesce((v_people ->> 'sessions')::integer, 0),
      'human_hands_avg', CASE WHEN coalesce((v_people ->> 'sessions')::numeric, 0) > 0
                              THEN round(coalesce((v_people ->> 'session_hands')::numeric, 0)
                                         / (v_people ->> 'sessions')::numeric, 1)
                              ELSE 0 END,
      'human_wait_p50_ms', (v_people -> 'wait_ms_p50'),
      'human_wait_p95_ms', (v_people -> 'wait_ms_p95'),
      'person_rake', coalesce((v_hands ->> 'person_rake')::numeric, 0),
      'total_rake', coalesce((v_hands ->> 'rake')::numeric, 0),
      'taper_hands', coalesce((v_taper ->> 'hands')::integer, 0),
      'server_leg_alerts', v_srv_alerts);

    v_game_met := coalesce(v_game_met, false);
    v_met := v_met AND v_game_met;
    v_games := v_games || jsonb_build_object(
      'game_id', r.game_id, 'label', r.label, 'date', v_date,
      'window', format('%s-%s %s', to_char(r.starts_local, 'HH24:MI'), to_char(v_eff_ends, 'HH24:MI'), r.tz),
      'window_complete', clock_timestamp() >= v_to,
      'min_players', r.min_players, 'target_players', r.target_players,
      'peak_target_players', r.peak_target_players,
      'floor_met_every_check', v_game_met,
      'scoreboard', v_score,
      'floor', v_checks, 'play', v_hands, 'hourly', v_hourly, 'taper', v_taper, 'people', v_people, 'alerts', v_alerts);
  END LOOP;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'check', fa.context ->> 'check', 'severity', fa.severity,
           'raised', to_char(fa.created_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'closed', to_char(fa.resolved_at AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           'message', left(fa.message, 300)) ORDER BY fa.created_at), '[]'::jsonb)
    INTO v_ops
    FROM public.financial_alerts fa
   WHERE fa.source = 'lightning_alerts'
     AND fa.context ->> 'check' IN ('evening_rehearsal', 'backup_certification')
     AND fa.created_at >= (v_report_date + time '00:00') AT TIME ZONE 'America/Chicago'
     AND fa.created_at < (v_report_date + 1 + time '00:00') AT TIME ZONE 'America/Chicago';

  RETURN jsonb_build_object(
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'date', v_report_date,
    'all_games_met_floor', v_met AND jsonb_array_length(v_games) > 0,
    'games', v_games, 'ops_notices', v_ops,
    'runbook', 'docs/runbooks/lightning-prime-time.md');
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_evening_report(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_evening_report(date) TO service_role;

-- 9. Durable morning digest persistence into public.lightning_alert_sweep_state.
CREATE OR REPLACE FUNCTION public.fn_cash_lightning_morning_digest(p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 DURABLE MORNING DIGEST (20261222204500): computes yesterday's concise
-- scoreboard + dormant demand AND persists a bounded summary snapshot into
-- public.lightning_alert_sweep_state so the 08:05 CST pg_cron job leaves a
-- durable audit row instead of discarding its return value.
DECLARE
  v_day date := coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1);
  v_rep jsonb := public.fn_lightning_prime_time_evening_report(v_day);
  v_dormant jsonb := public.fn_cash_lightning_dormant_demand(14);
  v_lines jsonb;
  v_hash text := md5('morning_digest:' || v_day::text);
  v_key text := 'morning_digest:' || substr(v_hash, 1, 8) || '-' || substr(v_hash, 9, 4)
                || '-' || substr(v_hash, 13, 4) || '-' || substr(v_hash, 17, 4)
                || '-' || substr(v_hash, 21, 12);
  v_summary jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(
           format('%s: floor %s%%, humans %s (avg %s hands, p50 %sms), person_rake %s, taper_hands %s, server_alerts %s',
                  g ->> 'label',
                  coalesce(g #>> '{scoreboard,floor_pct}', 'n/a'),
                  coalesce(g #>> '{scoreboard,human_sessions}', '0'),
                  coalesce(g #>> '{scoreboard,human_hands_avg}', '0'),
                  coalesce(g #>> '{scoreboard,human_wait_p50_ms}', 'n/a'),
                  coalesce(g #>> '{scoreboard,person_rake}', '0'),
                  coalesce(g #>> '{scoreboard,taper_hands}', '0'),
                  coalesce(g #>> '{scoreboard,server_leg_alerts}', '0'))
         ), '[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(coalesce(v_rep -> 'games', '[]'::jsonb)) g;

  v_summary := jsonb_build_object(
    'date', v_day,
    'all_games_met_floor', coalesce((v_rep ->> 'all_games_met_floor')::boolean, false),
    'summary_lines', v_lines,
    'dormant_recommended', coalesce((
      SELECT jsonb_agg(s ->> 'name')
        FROM jsonb_array_elements(coalesce(v_dormant -> 'stakes', '[]'::jsonb)) s
       WHERE coalesce((s ->> 'recommended_promote')::boolean, false)
    ), '[]'::jsonb),
    'persisted_at', clock_timestamp()
  );

  INSERT INTO public.lightning_alert_sweep_state (key, last_at, detail)
  VALUES (v_key, clock_timestamp(), v_summary)
  ON CONFLICT (key) DO UPDATE
    SET last_at = EXCLUDED.last_at,
        detail = EXCLUDED.detail;

  RETURN jsonb_build_object(
    'date', v_day,
    'persisted_key', v_key,
    'all_games_met_floor', coalesce((v_rep ->> 'all_games_met_floor')::boolean, false),
    'summary_lines', v_lines,
    'dormant_demand', v_dormant,
    'report', v_rep
  );
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_morning_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_morning_digest(date) TO service_role;

-- 10. Anchor-specific orphan reaper (reap dead-anchor sessions cleanly, report skipped_active).
CREATE OR REPLACE FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(p_reason text DEFAULT 'engine_restart'::text, p_now timestamp with time zone DEFAULT clock_timestamp(), p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 ORPHAN SESSION CLEANUP (20261222204500): checks the session's OWN
-- anchor_seat_id instead of any seat in the cluster so a dead-anchor pool
-- session is reaped cleanly even if the player re-sat on another anchor, and
-- reports skipped_active alongside closed/reaped counts.
DECLARE
  s record;
  v_closed integer := 0;
  v_skipped_active integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'engine_restart');
  v_at timestamptz := least(coalesce(p_now, clock_timestamp()), clock_timestamp());
  v_stack numeric;
  v_table_id uuid;
BEGIN
  FOR s IN
    SELECT ps.id, ps.cluster_id, ps.player_id, ps.entered_at, ps.anchor_seat_id, ps.cluster_epoch,
           (public.fn_lightning_player_live_hand(ps.player_id, ps.cluster_id) IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM public.lightning_reservation r
               WHERE r.cluster_id = ps.cluster_id
                 AND r.player_id = ps.player_id
                 AND r.state IN ('pending', 'committed')
            )) AS has_active_hand
      FROM public.lightning_pool_session ps
     WHERE ps.exited_at IS NULL
       AND ps.entered_at <= v_at - interval '30 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_games fz
          WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.table_seats ts
           JOIN public.tables t ON t.id = ts.table_id
          WHERE ts.id = ps.anchor_seat_id
            AND ts.left_at IS NULL
            AND NOT coalesce(t.is_deleted, false)
            AND coalesce(t.lifecycle, '') <> 'closed'
       )
     ORDER BY ps.entered_at ASC, ps.id ASC
     LIMIT least(greatest(1, coalesce(p_limit, 200)), 500)
       FOR UPDATE OF ps SKIP LOCKED
  LOOP
    IF s.has_active_hand THEN
      v_skipped_active := v_skipped_active + 1;
      CONTINUE;
    END IF;

    UPDATE public.lightning_pool_session ps
       SET exited_at = greatest(v_at, ps.entered_at),
           exit_reason = v_reason,
           state = 'closed',
           ending_stack = coalesce(ps.ending_stack, public.fn_lightning_pool_stack(ps.id)),
           updated_at = v_at
     WHERE ps.id = s.id AND ps.exited_at IS NULL
    RETURNING ps.ending_stack INTO v_stack;

    IF FOUND THEN
      UPDATE public.lightning_pool_slot sl
         SET closed_at = greatest(v_at, sl.opened_at),
             close_reason = 'pool_session_exited',
             updated_at = v_at
       WHERE sl.pool_session_id = s.id AND sl.closed_at IS NULL;

      SELECT ts.table_id INTO v_table_id
        FROM public.table_seats ts
       WHERE ts.id = s.anchor_seat_id;

      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (
        s.cluster_id,
        v_table_id,
        'pool_player_left',
        jsonb_build_object(
          'cluster_id', s.cluster_id,
          'cluster_epoch', s.cluster_epoch,
          'player_id', s.player_id,
          'pool_session_id', s.id,
          'anchor_seat_id', s.anchor_seat_id,
          'reason', v_reason,
          'ending_stack', v_stack,
          'at', v_at
        ),
        s.cluster_epoch
      );

      v_closed := v_closed + 1;
      v_ids := v_ids || to_jsonb(s.id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'closed', v_closed,
    'reaped', v_closed,
    'skipped_active', v_skipped_active,
    'session_ids', v_ids,
    'reason', v_reason
  );
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_reap_orphaned_sessions(text, timestamp with time zone, integer) TO service_role;

-- 11. Lobby read: guard v_next on enabled/lightning_enabled/closed_at IS NULL
--     and use indexed EXISTS on lightning_pool_session(player_id).
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_lobby_read(p_user uuid, p_club_id uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- WAVE 4 LOBBY READ (20261222204500): guards v_next against disabled/closed games
-- and replaces unindexed IN subquery with indexed EXISTS on lightning_pool_session(player_id).
DECLARE
  v_union uuid;
  v_games jsonb;
  v_ends timestamptz;
  v_next timestamptz;
  v_alerts boolean;
  v_evening_alerts boolean;
  v_total_hands_today integer := 0;
  v_minute_at timestamptz := date_trunc('minute', p_at);
BEGIN
  IF p_user IS NULL OR p_club_id IS NULL OR p_at IS NULL THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'total_hands_today', 0,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;

  SELECT coalesce(c.union_id, CASE WHEN coalesce(c.is_union, false) THEN c.id END)
    INTO v_union FROM public.clubs c WHERE c.id = p_club_id;

  IF NOT EXISTS (
       SELECT 1
         FROM public.club_members cm
         JOIN public.clubs mc ON mc.id = cm.club_id
        WHERE cm.user_id = p_user
          AND cm.status IN ('active', 'approved')
          AND cm.departed_at IS NULL
          AND (
            cm.club_id = p_club_id
            OR (v_union IS NOT NULL
                AND coalesce(mc.union_id, CASE WHEN coalesce(mc.is_union, false) THEN mc.id END) = v_union)
          )) THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'total_hands_today', 0,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;

  WITH running AS (
    SELECT g.game_id, g.label, g.players, g.live_tables, g.ends_at,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute >= coalesce(
                      (public.fn_lightning_prime_time_state(g.game_id, p_at) ->> 'window_starts_at')::timestamptz,
                      ((p_at AT TIME ZONE 'America/Chicago')::date + time '00:00') AT TIME ZONE 'America/Chicago'
                    )
                AND m.minute <= v_minute_at
           ), 0) AS hands_today,
           coalesce((
             SELECT sum(m.hands)::integer
               FROM public.cash_lightning_game_minute m
              WHERE m.game_id = g.game_id
                AND m.minute > v_minute_at - interval '60 minutes'
                AND m.minute <= v_minute_at
           ), 0) AS hands_per_hour,
           (
             SELECT (percentile_cont(0.5) WITHIN GROUP (ORDER BY ph.waited_ms))::integer
               FROM public.cash_lightning_person_hand ph
              WHERE ph.game_id = g.game_id
                AND ph.formed_at >= p_at - interval '6 hours' AND ph.formed_at <= p_at
                AND ph.waited_ms IS NOT NULL
           ) AS median_wait_ms
      FROM public.fn_lightning_prime_time_running_games(p_at, true) g
     WHERE v_union IS NOT NULL AND g.union_id = v_union
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', r.game_id,
           'label', r.label,
           'players', r.players,
           'live_tables', r.live_tables,
           'hands_today', r.hands_today,
           'hands_per_hour', r.hands_per_hour,
           'median_wait_ms', r.median_wait_ms) ORDER BY r.label), '[]'::jsonb),
         min(r.ends_at),
         coalesce(sum(r.hands_today)::integer, 0)
    INTO v_games, v_ends, v_total_hands_today
    FROM running r;

  SELECT min(CASE WHEN (p_at AT TIME ZONE r.tz)::time < r.starts_local
                  THEN ((p_at AT TIME ZONE r.tz)::date + r.starts_local) AT TIME ZONE r.tz
                  ELSE ((p_at AT TIME ZONE r.tz)::date + 1 + r.starts_local) AT TIME ZONE r.tz END)
    INTO v_next
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
   WHERE r.enabled
     AND coalesce(g.enabled, false)
     AND coalesce(g.lightning_enabled, false)
     AND g.closed_at IS NULL
     AND v_union IS NOT NULL
     AND g.union_id = v_union;

  SELECT coalesce(ap.enabled,
                  EXISTS (SELECT 1 FROM public.lightning_pool_session s WHERE s.player_id = p_user)),
         coalesce(ap.evening_enabled, false)
    INTO v_alerts, v_evening_alerts
    FROM (SELECT 1) one
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = p_user;

  RETURN jsonb_build_object(
    'in_window', jsonb_array_length(v_games) > 0,
    'games', v_games,
    'total_hands_today', coalesce(v_total_hands_today, 0),
    'ends_at', v_ends,
    'next_starts_at', v_next,
    'alerts', coalesce(v_alerts, false),
    'evening_alerts', coalesce(v_evening_alerts, false),
    'server_now', p_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) TO service_role;

-- Bounded rollback probes for all redefined SECURITY DEFINER functions.
-- @probe-for: public.fn_cash_lightning_taper_health
DO $probe$
BEGIN
  PERFORM public.fn_cash_lightning_taper_health(
    '00000000-0000-0000-0000-000000000000'::uuid,
    'probe',
    jsonb_build_object('active', true, 'tapering', false),
    '2026-12-22T20:00:00Z'::timestamptz
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_check
DO $probe$
BEGIN
  PERFORM public.fn_lightning_prime_time_check();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_evening_report
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_lightning_prime_time_evening_report('2026-12-21'::date);
  IF v_res IS NULL OR NOT (v_res ? 'games') THEN
    RAISE EXCEPTION 'probe failed: fn_lightning_prime_time_evening_report';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_lightning_morning_digest
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cash_lightning_morning_digest('2026-12-21'::date);
  IF v_res IS NULL OR NOT (v_res ? 'persisted_key') THEN
    RAISE EXCEPTION 'probe failed: fn_cash_lightning_morning_digest';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_lightning_reap_orphaned_sessions
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_ca_lightning_reap_orphaned_sessions('probe', '2026-12-22T20:00:00Z'::timestamptz, 1);
  IF v_res IS NULL OR NOT (v_res ? 'skipped_active') THEN
    RAISE EXCEPTION 'probe failed: fn_ca_lightning_reap_orphaned_sessions';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_prime_time_lobby_read
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_lightning_prime_time_lobby_read(NULL, NULL, '2026-12-22T20:00:00Z'::timestamptz);
  IF v_res IS NULL OR NOT (v_res ? 'in_window') THEN
    RAISE EXCEPTION 'probe failed: fn_lightning_prime_time_lobby_read';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_human_demand
-- @probe-for: public.fn_ca_horse_lightning_pool_room
-- @probe-for: public.fn_cash_prime_time_census
-- @probe-for: public.fn_cash_lightning_dormant_demand
-- @probe-for: public.fn_lightning_alert_raise
DO $probe$
DECLARE v_nil uuid := '00000000-0000-0000-0000-000000000000'::uuid;
BEGIN
  PERFORM public.fn_cash_cluster_human_demand(v_nil, '2026-12-22T20:00:00Z'::timestamptz);
  PERFORM * FROM public.fn_ca_horse_lightning_pool_room(v_nil, NULL);
  PERFORM * FROM public.fn_cash_prime_time_census(v_nil);
  PERFORM public.fn_cash_lightning_dormant_demand(1);
  PERFORM public.fn_lightning_alert_raise(
    'lightning_bomb_pot', v_nil, 'probe:wave4:' || v_nil::text, 'info', 'probe', '{}'::jsonb
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
