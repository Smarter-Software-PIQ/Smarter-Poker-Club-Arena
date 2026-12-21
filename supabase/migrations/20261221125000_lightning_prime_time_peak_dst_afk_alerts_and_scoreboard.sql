-- @live-proof: md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure)) = 'ea9d523a78c2569a81fa74489b5bd969' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure)) = 'e847fb9db740273aed32100736a63528' AND md5(pg_get_functiondef('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)'::regprocedure)) = '900aa7f49105cd90f4de77ad2887bfc2' AND md5(pg_get_functiondef('public.fn_ca_horse_lightning_pool_room(uuid,uuid)'::regprocedure)) = '9799771d8cb3cd267ac06cab7ece3aaf' AND md5(pg_get_functiondef('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)'::regprocedure)) = '3204b34e79bf071884799a365a011ad3' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_due(timestamp with time zone)'::regprocedure)) = 'f230f9b64bb5695542cb21fab59b2cfe' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_recipients_for_slot(date,uuid[],text)'::regprocedure)) = '8e292ce8d18978ac4897738455f4f73f' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_recipients(date,uuid[])'::regprocedure)) = 'beea9cac849e8f40fe28ecbd68ef5c86' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure)) = 'b5843aa82a2aa8b50b161d57e3b266a6' AND md5(pg_get_functiondef('public.fn_set_lightning_prime_time_evening_alerts(boolean)'::regprocedure)) = '560dfb52a990c5a6de5c34b54aa9e5c6' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ee5fcc599c9515e13d56f537365a8b61' AND md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure)) = 'c4ced0f94d0f3b5c2ec51e3196d2e133' AND md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure)) = '8276a9209d5f3ca3f2f5548040d35944' AND regexp_replace(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND regexp_replace(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure), '--[^\n]*', '', 'g') !~ 'is_horse|horse_id' AND NOT has_function_privilege('anon', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_prime_time_alert_send(timestamp with time zone)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_set_lightning_prime_time_evening_alerts(boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_set_lightning_prime_time_evening_alerts(boolean)', 'EXECUTE') AND (NOT EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id = '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) OR ((SELECT count(*) FROM public.cash_lightning_prime_time r WHERE r.enabled AND r.game_id IN ('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'::uuid) AND r.peak_starts_local = '17:00' AND r.peak_ends_local = '23:00' AND r.peak_target_players = 22) = 2 AND (public.fn_lightning_config('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid) ->> 'alert_latency_wait_min_pool')::integer = 22 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-21 19:00:00-06') = 22 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-12-21 13:00:00-06') = 18 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-11-01 06:30:00+00') = 9 AND public.fn_lightning_prime_time_target('57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid, '2026-11-01 07:30:00+00') = 0 AND (public.fn_lightning_prime_time_alert_due('2026-12-21 16:55:00-06') ->> 'slot') = 'evening'))
-- 20261221125000_lightning_prime_time_peak_dst_afk_alerts_and_scoreboard.sql
--
-- OWNER DIRECTION (Dan, 2026-12-21 06:34 Chicago), BINDING:
--   Build, wire, test and harden every identified Lightning Prime Time DB
--   improvement as permanent root-cause source fixes (zero hot fixes / patches):
--
--   1. DEAD CONFIG FIX (fn_lightning_config + alert_latency_wait_min_pool):
--      WHY IT BROKE: 20261119174500 added fn_lightning_latency_wait_min_pool(p_cfg)
--      reading p_cfg ->> 'alert_latency_wait_min_pool', but fn_lightning_config(uuid)
--      was never updated to parse or emit alert_latency_wait_min_pool from
--      cash_games.ruleset_snapshot -> 'lightning'. Every cluster silently fell
--      back to 3 * handedness = 18, generating 131/day expected 18-player pool
--      wait warnings on 2026-12-20 (63 NLH + 68 PLO4) while masking real server
--      legs.
--      FIX: Parse and emit alert_latency_wait_min_pool in fn_lightning_config(uuid)
--      (default 3 * handedness, clamped 0..1000) and configure 22 on both .50/1.00
--      clusters (matching the evening peak band while keeping every server leg
--      alerted at any pool size and 22+ wait regressions alerted).
--
--   2. EVENING PEAK LIQUIDITY & INTRADAY BREATHING (cash_lightning_prime_time):
--      Set peak_starts_local = '17:00', peak_ends_local = '23:00',
--      peak_target_players = 22 on NLH .50/1.00 (57ca90e4) and PLO4 .50/1.00
--      (f26f6efa), keeping base daytime/late-night at min 14 / target 18 (12-18)
--      and evening prime hours at 22 (<= 24 so 4-handed thin-pool formation
--      stays on) to cut human fast-fold wait spikes.
--
--   3. DST FALL-BACK SAFE TAPER CLOCK (fn_lightning_prime_time_state):
--      WHY IT BROKE: Taper elapsed seconds used local wall-clock time-of-day
--      (m.since_start - m.win_sec). On November Fall-Back night in
--      America/Chicago, 01:00-01:59 occurs twice, resetting taper_target from 1
--      back to 18 on the second 01:00 AM.
--      FIX: Anchor window end to real UTC timestamptz (v_end_ts = LEAST(local
--      wall end, v_start_ts + win_sec)) and measure taper progress in monotonic
--      epoch seconds (extract(epoch from p_at - v_end_ts)) so both Spring
--      Forward and Fall Back walk monotonically 18 -> 1 once and finish cleanly.
--
--   4. AFK / SITTING-OUT HUMAN GUARD (fn_cash_cluster_human_demand &
--      fn_ca_horse_lightning_pool_room):
--      WHY IT BROKE: Neither function checked table_seats.is_sitting_out, and
--      cash_player_session stays open while sitting out, so a single sitting-out
--      human with 0 owed hands could keep an 18-Horse pool open past 01:00 AM.
--      FIX: Count a human seat as active demand / active pool human only when
--      NOT is_sitting_out OR holding an open lightning_pool_session (playing or
--      blinding off owed hands). Any playing human still keeps the game open
--      indefinitely.
--
--   5. HUMAN-DEMAND RING EXPANSION IN MUST_MOVE (fn_ca_lightning_pool_needs_ring):
--      WHY IT BROKE: While in must_move/pending_on, ring expansion only checked
--      fn_lightning_prime_time_active(cg.id). A human joining mid-taper (e.g.,
--      01:25 AM after dropping to must_move) OR joining any of the other 12
--      dormant lightning_enabled stakes could not expand Rings 2-3 past the
--      hourly horse-only cap to reach Lightning ON threshold.
--      FIX: Also allow must_move/pending_on ring expansion when a real playing
--      human is seated (r.humans > 0 AND r.players < r.target).
--
--   6. ALERT RUN DEDUPE, OPTIONAL 5 PM PEAK ALERT & DIRECT DEEP-LINK:
--      WHY IT BROKE: Ticks 2-7 of the 35-min alert window logged 6 empty
--      (outcome='sent', sent=0) rows per day after tick 1 sent all alerts; only
--      one daily morning slot existed; and single-game notifications linked to
--      the club lobby instead of direct Lightning join.
--      FIX: Add alert_slot ('morning' | 'evening') to lightning_prime_time_alerts
--      and lightning_prime_time_alert_runs, add evening_enabled to
--      lightning_prime_time_alert_prefs, add fn_set_lightning_prime_time_evening_alerts,
--      short-circuit duplicate sent=0 run rows as outcome='already_sent', support
--      both morning start and optional 5 PM evening peak alerts (already covered
--      by cron */5 14-17,21-23 * * *), deep-link single-game alerts straight to
--      /hub/club-arena/lightning/<game_id>?join=1 and multi-game alerts to
--      /hub/club-arena/clubs/<club_id>?lightning=1, and expose evening_alerts
--      from fn_lightning_prime_time_lobby_read.
--
--   7. TAPER-AWARE DAILY SCOREBOARD & HUMAN-INVOLVED RAKE REPORTING (LAW 10.5):
--      Adds read-only ops reporting column person_rake on cash_lightning_game_minute
--      (populated by fn_cash_lightning_experience_rollup, keeping is_horse strictly
--      out of fn_lightning_* and never touching money/rakeback/BBJ/PnL per Law 10.5),
--      plus taper (01:00-02:00 curve) and a concise per-game scoreboard in
--      fn_lightning_prime_time_evening_report.
--
-- Pre-images are production's (md5-pinned). Zero hot-table DDL, zero locks on
-- cash_games/tables/table_seats, zero money-path changes.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_config(uuid)'::regprocedure))
       IS DISTINCT FROM 'cd7233c78d126318037e04311ccd2e01' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_config';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_state(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '9bb99950edc2ff42886eab681fc348ae' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_state';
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
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_due(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '53ea5c9b9f889d5139bee038f6e155fb' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_alert_due';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_recipients(date,uuid[])'::regprocedure))
       IS DISTINCT FROM '029594169accd6c197b3ca72fb8ef48e' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_alert_recipients';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_alert_send(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'c4245fe0adc492d83477d620c6e393af' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_alert_send';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_lobby_read(uuid,uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '3183a56239bb17378c92a3fc4c56f95f' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_lobby_read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_lightning_experience_rollup(integer)'::regprocedure))
       IS DISTINCT FROM 'c5c5d337017fd8509ddf73c419cb0a87' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_cash_lightning_experience_rollup';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_prime_time_evening_report(date)'::regprocedure))
       IS DISTINCT FROM '71d7a7e7909c55568005eba51a5756e8' THEN
    RAISE EXCEPTION 'lightning_hardening_predecessor_changed:fn_lightning_prime_time_evening_report';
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

-- ── 3. DST Fall-Back safe taper clock in fn_lightning_prime_time_state ────
CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_state(p_game_id uuid, p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING DAILY SCHEDULE (Dan 2026-12-17, 20261218031113; peak, ramp and
  -- taper 20261219005135; overnight 10:00-01:00 daily + 01:00-02:00 organic
  -- taper 20261219193500; DST-safe monotonic taper clock 20261221125000).
  -- Active/ramp/peak use modular seconds-from-starts_local on the 24h clock;
  -- taper anchors window end to the real UTC timestamptz instant (v_end_ts)
  -- so November Fall-Back's repeated 01:00-01:59 hour never resets the taper.
  SELECT coalesce((
    SELECT jsonb_build_object(
      'ruled', true,
      'in_window', w.in_window,
      'active', w.active,
      'in_peak', w.in_peak,
      'tapering', w.tapering,
      'phase', CASE WHEN w.in_peak THEN 'peak' WHEN w.in_window THEN 'window'
                    WHEN w.active THEN 'ramp' WHEN w.tapering THEN 'taper' END,
      'min_players', CASE WHEN w.tapering THEN least(r.min_players, w.taper_target) ELSE r.min_players END,
      'target_players', CASE WHEN w.tapering THEN w.taper_target
                             WHEN w.in_peak THEN r.peak_target_players
                             ELSE r.target_players END,
      'window_target_players', r.target_players,
      'peak_target_players', r.peak_target_players,
      'ring_players', g.rings,
      'starts_local', r.starts_local, 'ends_local', r.ends_local, 'tz', r.tz,
      'ramp_starts_local', r.starts_local - make_interval(mins => r.ramp_minutes),
      'peak_starts_local', r.peak_starts_local, 'peak_ends_local', r.peak_ends_local,
      'taper_minutes', r.taper_minutes,
      'since_start_s', CASE WHEN w.in_window THEN m.since_start ELSE NULL END,
      'in_ramp_s', CASE WHEN w.active AND NOT w.in_window THEN c.ramp_sec - (86400.0 - m.since_start) ELSE NULL END)
      FROM public.cash_lightning_prime_time r
      CROSS JOIN LATERAL (
        SELECT (p_at AT TIME ZONE r.tz)::date AS local_d,
               (p_at AT TIME ZONE r.tz)::time AS local_t,
               extract(epoch FROM (p_at AT TIME ZONE r.tz)::time) AS t_sec,
               extract(epoch FROM r.starts_local) AS s_sec,
               extract(epoch FROM r.ends_local) AS e_sec,
               r.ramp_minutes * 60.0 AS ramp_sec,
               r.taper_minutes * 60.0 AS taper_sec) c
      CROSS JOIN LATERAL (
        SELECT CASE WHEN c.e_sec > c.s_sec THEN c.e_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.e_sec END AS win_sec,
               CASE WHEN c.t_sec >= c.s_sec THEN c.t_sec - c.s_sec ELSE 86400.0 - c.s_sec + c.t_sec END AS since_start,
               CASE WHEN r.peak_starts_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_starts_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_starts_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_starts_local) END AS ps_off,
               CASE WHEN r.peak_ends_local IS NULL THEN NULL
                    WHEN extract(epoch FROM r.peak_ends_local) >= c.s_sec
                    THEN extract(epoch FROM r.peak_ends_local) - c.s_sec
                    ELSE 86400.0 - c.s_sec + extract(epoch FROM r.peak_ends_local) END AS pe_off,
               CASE WHEN c.local_t >= r.starts_local THEN c.local_d ELSE c.local_d - 1 END AS start_d) m
      CROSS JOIN LATERAL (
        SELECT LEAST(
                 ((m.start_d + CASE WHEN r.ends_local <= r.starts_local THEN 1 ELSE 0 END) + r.ends_local) AT TIME ZONE r.tz,
                 ((m.start_d + r.starts_local) AT TIME ZONE r.tz) + make_interval(secs => m.win_sec)
               ) AS end_ts) d
      CROSS JOIN LATERAL (
        SELECT extract(epoch FROM (p_at - d.end_ts)) AS taper_s) ts
      -- two rings of the game's own table size, never above the window target
      CROSS JOIN LATERAL (
        SELECT least(r.target_players, 2 * greatest(2, coalesce(
                 (SELECT cg.handedness FROM public.cash_games cg WHERE cg.id = r.game_id), 6))) AS rings) g
      CROSS JOIN LATERAL (
        SELECT m.since_start < m.win_sec AS in_window,
               m.since_start < m.win_sec
                 OR (c.ramp_sec > 0 AND (86400.0 - m.since_start) <= c.ramp_sec) AS active,
               r.peak_starts_local IS NOT NULL
                 AND m.since_start < m.win_sec
                 AND m.since_start >= m.ps_off AND m.since_start < m.pe_off AS in_peak,
               r.taper_minutes > 0
                 AND m.since_start >= m.win_sec
                 AND ts.taper_s >= 0.0
                 AND ts.taper_s < c.taper_sec AS tapering,
               greatest(1,
                 r.target_players - floor(r.target_players
                   * greatest(ts.taper_s, 0.0)
                   / greatest(c.taper_sec, 1.0))::integer) AS taper_target) w
     WHERE r.game_id = p_game_id AND r.enabled),
    jsonb_build_object('ruled', false, 'in_window', false, 'active', false,
                       'in_peak', false, 'tapering', false));
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_state(uuid, timestamp with time zone) TO service_role;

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

-- ── 6. Alert run dedupe, optional 5 PM peak alert & direct deep-link ──────
ALTER TABLE public.lightning_prime_time_alert_prefs
  ADD COLUMN IF NOT EXISTS evening_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.lightning_prime_time_alerts
  ADD COLUMN IF NOT EXISTS alert_slot text NOT NULL DEFAULT 'morning';
ALTER TABLE public.lightning_prime_time_alerts
  DROP CONSTRAINT IF EXISTS lightning_prime_time_alerts_slot_check;
ALTER TABLE public.lightning_prime_time_alerts
  ADD CONSTRAINT lightning_prime_time_alerts_slot_check
  CHECK (alert_slot IN ('morning', 'evening')) NOT VALID;
ALTER TABLE public.lightning_prime_time_alerts
  VALIDATE CONSTRAINT lightning_prime_time_alerts_slot_check;

DO $upgrade_alert_pk$
DECLARE
  v_pk text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_pk
    FROM pg_constraint c
   WHERE c.conrelid = 'public.lightning_prime_time_alerts'::regclass
     AND c.contype = 'p';
  IF v_pk IS DISTINCT FROM 'PRIMARY KEY (user_id, alert_date, alert_slot)' THEN
    ALTER TABLE public.lightning_prime_time_alerts
      DROP CONSTRAINT IF EXISTS lightning_prime_time_alerts_pkey;
    ALTER TABLE public.lightning_prime_time_alerts
      ADD PRIMARY KEY (user_id, alert_date, alert_slot);
  END IF;
END
$upgrade_alert_pk$;

ALTER TABLE public.lightning_prime_time_alert_runs
  ADD COLUMN IF NOT EXISTS alert_slot text NOT NULL DEFAULT 'morning';
ALTER TABLE public.lightning_prime_time_alert_runs
  DROP CONSTRAINT IF EXISTS lightning_prime_time_alert_runs_slot_check;
ALTER TABLE public.lightning_prime_time_alert_runs
  ADD CONSTRAINT lightning_prime_time_alert_runs_slot_check
  CHECK (alert_slot IN ('morning', 'evening')) NOT VALID;
ALTER TABLE public.lightning_prime_time_alert_runs
  VALIDATE CONSTRAINT lightning_prime_time_alert_runs_slot_check;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_due(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- LIGHTNING PRIME TIME CALLS ITS PLAYERS (20261219003307; morning + optional
  -- 5 PM evening peak slot 20261221125000). Checks morning [starts_local - 5m,
  -- starts_local + 30m) and optional evening peak [peak_starts_local - 5m,
  -- peak_starts_local + 30m). Both windows are covered by cron
  -- lightning-prime-time-live-alert-5m (*/5 14-17,21-23 * * *).
  SELECT coalesce((
    SELECT jsonb_build_object(
      'due', bool_or(w.morning_due OR w.evening_due),
      'slot', CASE WHEN bool_or(w.morning_due) THEN 'morning'
                   WHEN bool_or(w.evening_due) THEN 'evening'
                   ELSE NULL END,
      'alert_date', min(w.d),
      'tz', min(w.tz))
      FROM (
        SELECT l.d,
               r.tz,
               (l.t >= r.starts_local - interval '5 minutes'
                AND l.t < r.starts_local + interval '30 minutes') AS morning_due,
               (r.peak_starts_local IS NOT NULL
                AND l.t >= r.peak_starts_local - interval '5 minutes'
                AND l.t < r.peak_starts_local + interval '30 minutes') AS evening_due
          FROM public.cash_lightning_prime_time r
          CROSS JOIN LATERAL (SELECT (p_at AT TIME ZONE r.tz)::time AS t,
                                     (p_at AT TIME ZONE r.tz)::date AS d) l
         WHERE r.enabled
      ) w
    HAVING count(*) > 0),
    jsonb_build_object('due', false, 'slot', NULL));
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_due(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_due(timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_recipients_for_slot(
  p_alert_date date,
  p_unions uuid[],
  p_slot text DEFAULT 'morning'
)
 RETURNS TABLE(user_id uuid, club_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- Recipients for either 'morning' (default-on for played-before or opted-in)
  -- or 'evening' (explicit opt-in via evening_enabled = true). Uses
  -- fn_cash_prime_time_alert_candidates() so is_horse stays outside fn_lightning_*.
  SELECT DISTINCT ON (pr.id) pr.id, cm.club_id
    FROM public.fn_cash_prime_time_alert_candidates() pr
    JOIN public.club_members cm
      ON cm.user_id = pr.id
     AND cm.status IN ('active', 'approved')
     AND cm.departed_at IS NULL
    JOIN public.clubs c
      ON c.id = cm.club_id
     AND (c.union_id = ANY (p_unions) OR c.id = ANY (p_unions))
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = pr.id
    LEFT JOIN public.user_notification_preferences up ON up.user_id = pr.id
   WHERE p_alert_date IS NOT NULL
     AND p_slot IN ('morning', 'evening')
     AND up.venue_alerts IS DISTINCT FROM false
     AND CASE
           WHEN p_slot = 'evening' THEN coalesce(ap.evening_enabled, false) IS TRUE
           ELSE ap.enabled IS DISTINCT FROM false
                AND (ap.enabled IS TRUE
                     OR pr.id IN (SELECT s.player_id FROM public.lightning_pool_session s))
         END
     AND NOT EXISTS (SELECT 1 FROM public.lightning_prime_time_alerts a
                      WHERE a.user_id = pr.id
                        AND a.alert_date = p_alert_date
                        AND a.alert_slot = p_slot)
     AND pr.id NOT IN (SELECT s.player_id FROM public.lightning_pool_session s
                        WHERE s.exited_at IS NULL AND s.player_id IS NOT NULL)
   ORDER BY pr.id, cm.joined_at NULLS LAST, cm.club_id;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_recipients_for_slot(date, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_recipients_for_slot(date, uuid[], text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_recipients(p_alert_date date, p_unions uuid[])
 RETURNS TABLE(user_id uuid, club_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT r.user_id, r.club_id
    FROM public.fn_lightning_prime_time_alert_recipients_for_slot(p_alert_date, p_unions, 'morning') r;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_recipients(date, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_recipients(date, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_alert_send(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_due jsonb;
  v_date date;
  v_slot text;
  v_games jsonb;
  v_unions uuid[];
  v_message text;
  v_title text;
  v_single_game_id text;
  v_sent integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service role required';
  END IF;

  v_due := public.fn_lightning_prime_time_alert_due(p_at);
  IF NOT coalesce((v_due ->> 'due')::boolean, false) THEN
    RETURN jsonb_build_object('outcome', 'not_due', 'sent', 0);
  END IF;
  v_date := (v_due ->> 'alert_date')::date;
  v_slot := coalesce(v_due ->> 'slot', 'morning');

  IF NOT pg_try_advisory_xact_lock(
       hashtextextended('lightning-prime-time-alert:' || v_date::text || ':' || v_slot, 0)) THEN
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome)
    VALUES (v_date, v_slot, 'busy');
    RETURN jsonb_build_object('outcome', 'busy', 'sent', 0, 'alert_date', v_date, 'slot', v_slot);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.game_id, 'label', g.label, 'players', g.players,
           'live_tables', g.live_tables) ORDER BY g.label), '[]'::jsonb),
         coalesce(array_agg(DISTINCT g.union_id) FILTER (WHERE g.union_id IS NOT NULL), '{}'),
         string_agg(g.label || ': ' || g.players || ' Playing On ' || g.live_tables
                    || CASE WHEN g.live_tables = 1 THEN ' Table' ELSE ' Tables' END,
                    '. ' ORDER BY g.label)
    INTO v_games, v_unions, v_message
    FROM public.fn_lightning_prime_time_running_games(p_at, false) g;

  IF jsonb_array_length(v_games) = 0 OR cardinality(v_unions) = 0 THEN
    INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome, games)
    VALUES (v_date, v_slot, 'no_game_running', v_games);
    RETURN jsonb_build_object('outcome', 'no_game_running', 'sent', 0, 'alert_date', v_date, 'slot', v_slot);
  END IF;

  v_title := CASE WHEN v_slot = 'evening' THEN 'Lightning Peak Is Live' ELSE 'Lightning Prime Time Is Live' END;
  v_single_game_id := CASE WHEN jsonb_array_length(v_games) = 1 THEN v_games -> 0 ->> 'game_id' ELSE NULL END;

  WITH called AS (
    INSERT INTO public.lightning_prime_time_alerts(user_id, alert_date, alert_slot, club_id)
    SELECT r.user_id, v_date, v_slot, r.club_id
      FROM public.fn_lightning_prime_time_alert_recipients_for_slot(v_date, v_unions, v_slot) r
    ON CONFLICT (user_id, alert_date, alert_slot) DO NOTHING
    RETURNING user_id, club_id
  ), noticed AS (
    INSERT INTO public.notifications(user_id, type, title, message, link, action_url,
                                     read, is_read, data)
    SELECT c.user_id, 'venue_alert', v_title,
           v_message || '. Tap To Join.',
           CASE WHEN v_single_game_id IS NOT NULL
                THEN '/hub/club-arena/lightning/' || v_single_game_id || '?join=1'
                ELSE '/hub/club-arena/clubs/' || c.club_id::text || '?lightning=1' END,
           CASE WHEN v_single_game_id IS NOT NULL
                THEN '/hub/club-arena/lightning/' || v_single_game_id || '?join=1'
                ELSE '/hub/club-arena/clubs/' || c.club_id::text || '?lightning=1' END,
           false, false,
           jsonb_build_object('source', 'lightning_prime_time',
                              'alert_date', v_date::text,
                              'alert_slot', v_slot,
                              'club_id', c.club_id,
                              'games', v_games)
      FROM called c
    RETURNING 1
  )
  SELECT count(*) INTO v_sent FROM called;

  -- Do not spam empty sent=0 audit rows on ticks 2-7 once this slot has
  -- already delivered for the day.
  IF v_sent = 0 AND EXISTS (
       SELECT 1 FROM public.lightning_prime_time_alert_runs ar
        WHERE ar.alert_date = v_date
          AND ar.alert_slot = v_slot
          AND ar.outcome = 'sent'
          AND ar.sent > 0) THEN
    RETURN jsonb_build_object('outcome', 'already_sent', 'sent', 0,
                              'alert_date', v_date, 'slot', v_slot, 'games', v_games);
  END IF;

  INSERT INTO public.lightning_prime_time_alert_runs(alert_date, alert_slot, outcome, sent, games)
  VALUES (v_date, v_slot, 'sent', v_sent, v_games);
  RETURN jsonb_build_object('outcome', 'sent', 'sent', v_sent,
                            'alert_date', v_date, 'slot', v_slot, 'games', v_games);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_alert_send(timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_set_lightning_prime_time_evening_alerts(p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not_signed_in' USING ERRCODE = '28000'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'p_enabled is required' USING ERRCODE = '22004'; END IF;
  INSERT INTO public.lightning_prime_time_alert_prefs(user_id, enabled, evening_enabled, updated_at)
  VALUES (
    v_uid,
    coalesce((SELECT ap.enabled FROM public.lightning_prime_time_alert_prefs ap WHERE ap.user_id = v_uid), true),
    p_enabled,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE SET evening_enabled = EXCLUDED.evening_enabled, updated_at = now();
  RETURN jsonb_build_object('evening_alerts', p_enabled);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_set_lightning_prime_time_evening_alerts(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_lightning_prime_time_evening_alerts(boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_lobby_read(p_user uuid, p_club_id uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_union uuid;
  v_games jsonb;
  v_ends timestamptz;
  v_next timestamptz;
  v_alerts boolean;
  v_evening_alerts boolean;
BEGIN
  IF p_user IS NULL OR p_club_id IS NULL OR p_at IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.club_members cm
        WHERE cm.club_id = p_club_id AND cm.user_id = p_user
          AND cm.status IN ('active', 'approved') AND cm.departed_at IS NULL) THEN
    RETURN jsonb_build_object('in_window', false, 'games', '[]'::jsonb,
                              'alerts', false, 'evening_alerts', false, 'server_now', p_at);
  END IF;
  SELECT coalesce(c.union_id, CASE WHEN coalesce(c.is_union, false) THEN c.id END)
    INTO v_union FROM public.clubs c WHERE c.id = p_club_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'game_id', g.game_id, 'label', g.label, 'players', g.players,
           'live_tables', g.live_tables) ORDER BY g.label), '[]'::jsonb),
         min(g.ends_at)
    INTO v_games, v_ends
    FROM public.fn_lightning_prime_time_running_games(p_at, true) g
   WHERE v_union IS NOT NULL AND g.union_id = v_union;

  SELECT min(CASE WHEN (p_at AT TIME ZONE r.tz)::time < r.starts_local
                  THEN ((p_at AT TIME ZONE r.tz)::date + r.starts_local) AT TIME ZONE r.tz
                  ELSE ((p_at AT TIME ZONE r.tz)::date + 1 + r.starts_local) AT TIME ZONE r.tz END)
    INTO v_next
    FROM public.cash_lightning_prime_time r
    JOIN public.cash_games g ON g.id = r.game_id
   WHERE r.enabled AND v_union IS NOT NULL AND g.union_id = v_union;

  SELECT coalesce(ap.enabled,
                  p_user IN (SELECT s.player_id FROM public.lightning_pool_session s)),
         coalesce(ap.evening_enabled, false)
    INTO v_alerts, v_evening_alerts
    FROM (SELECT 1) one
    LEFT JOIN public.lightning_prime_time_alert_prefs ap ON ap.user_id = p_user;

  RETURN jsonb_build_object(
    'in_window', jsonb_array_length(v_games) > 0,
    'games', v_games,
    'ends_at', v_ends,
    'next_starts_at', v_next,
    'alerts', coalesce(v_alerts, false),
    'evening_alerts', coalesce(v_evening_alerts, false),
    'server_now', p_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_lobby_read(uuid, uuid, timestamp with time zone) TO service_role;

-- ── 7. Taper-aware scoreboard & read-only human-involved rake reporting ───
ALTER TABLE public.cash_lightning_game_minute
  ADD COLUMN IF NOT EXISTS person_rake numeric(14,2) NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.fn_cash_lightning_experience_rollup(p_minutes integer DEFAULT 15)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904; person_rake
-- read-only ops reporting column added 20261221125000). Never alters money,
-- rakeback, BBJ or PnL (Law 10.5); keeps is_horse inside fn_cash_* only.
DECLARE
  r record; v_state jsonb; v_from timestamptz; v_to timestamptz;
  v_minutes integer := least(greatest(coalesce(p_minutes, 15), 1), 360);
  v_out jsonb := '[]'::jsonb; v_key text; v_faults text[]; v_ctx jsonb;
  v_slow_first integer; v_slowest_first_s numeric; v_wait_n integer; v_wait_p95 numeric;
  v_early integer; v_rows integer;
BEGIN
  v_to := date_trunc('minute', clock_timestamp()) + interval '1 minute';

  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.game_id LOOP
    SELECT least(v_to - make_interval(mins => v_minutes + 1),
                 greatest(st.read_to - interval '2 minutes', v_to - interval '6 hours'))
      INTO v_from FROM public.cash_lightning_experience_state st WHERE st.game_id = r.game_id;
    v_from := coalesce(v_from, v_to - make_interval(mins => v_minutes + 1));

    INSERT INTO public.cash_lightning_game_minute AS m
           (game_id, minute, hands, seats_dealt, wagered, rake, updated_at)
    SELECT r.game_id, date_trunc('minute', h.formed_at), count(*)::integer,
           coalesce(sum(h.player_count), 0)::integer,
           coalesce(sum(hh.pot_size), 0), coalesce(sum(hh.rake_amount), 0), clock_timestamp()
      FROM public.lightning_hand h
      LEFT JOIN public.hand_history hh ON hh.id = h.hand_history_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL
     GROUP BY 2
    ON CONFLICT (game_id, minute) DO UPDATE
       SET hands = EXCLUDED.hands, seats_dealt = EXCLUDED.seats_dealt,
           wagered = EXCLUDED.wagered, rake = EXCLUDED.rake, updated_at = EXCLUDED.updated_at;

    INSERT INTO public.cash_lightning_person_hand (hand_id, player_id, game_id, formed_at, waited_ms)
    SELECT hp.hand_id, hp.player_id, r.game_id, h.formed_at, hp.waited_ms
      FROM public.lightning_hand h
      JOIN public.lightning_hand_player hp ON hp.hand_id = h.hand_id
      LEFT JOIN public.profiles pr ON pr.id = hp.player_id
     WHERE h.formed_at >= v_from AND h.formed_at < v_to AND h.cluster_id = r.game_id
       AND h.voided_at IS NULL AND pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (hand_id, player_id) DO NOTHING;

    UPDATE public.cash_lightning_game_minute m
       SET person_hands = x.n,
           person_rake = x.p_rake
      FROM (
        SELECT date_trunc('minute', ph.formed_at) AS minute,
               count(*)::integer AS n,
               coalesce(sum(DISTINCT_HAND_RAKE.rake_amount), 0)::numeric(14,2) AS p_rake
          FROM public.cash_lightning_person_hand ph
          LEFT JOIN LATERAL (
            SELECT hh.rake_amount
              FROM public.lightning_hand h
              JOIN public.hand_history hh ON hh.id = h.hand_history_id
             WHERE h.hand_id = ph.hand_id
               AND ph.player_id = (
                 SELECT min(ph2.player_id::text)::uuid
                   FROM public.cash_lightning_person_hand ph2
                  WHERE ph2.hand_id = ph.hand_id)
             LIMIT 1
          ) DISTINCT_HAND_RAKE ON true
         WHERE ph.game_id = r.game_id AND ph.formed_at >= v_from AND ph.formed_at < v_to
         GROUP BY 1
      ) x
     WHERE m.game_id = r.game_id AND m.minute = x.minute
       AND (m.person_hands IS DISTINCT FROM x.n OR m.person_rake IS DISTINCT FROM x.p_rake);

    INSERT INTO public.cash_lightning_person_session AS ps
           (session_id, game_id, player_id, entered_at, exited_at, exit_reason, hands, updated_at)
    SELECT s.id, s.cluster_id, s.player_id, s.entered_at, s.exited_at, s.exit_reason,
           coalesce(s.hands, 0), clock_timestamp()
      FROM (SELECT * FROM public.lightning_pool_session o
             WHERE o.cluster_id = r.game_id AND o.exited_at IS NULL
            UNION
            SELECT k.* FROM public.lightning_pool_session k
             WHERE k.id IN (SELECT mine.session_id FROM public.cash_lightning_person_session mine
                             WHERE mine.game_id = r.game_id AND mine.exited_at IS NULL)
            UNION
            SELECT * FROM public.lightning_pool_session d
             WHERE d.cluster_id = r.game_id
               AND d.entered_at >= clock_timestamp() - interval '24 hours'
               AND (d.entered_at >= v_from OR d.exited_at >= v_from)) s
      LEFT JOIN public.profiles pr ON pr.id = s.player_id
     WHERE pr.is_horse IS DISTINCT FROM true
    ON CONFLICT (session_id) DO UPDATE
       SET exited_at = EXCLUDED.exited_at, exit_reason = EXCLUDED.exit_reason,
           hands = EXCLUDED.hands, updated_at = EXCLUDED.updated_at
     WHERE (ps.exited_at, ps.exit_reason, ps.hands)
           IS DISTINCT FROM (EXCLUDED.exited_at, EXCLUDED.exit_reason, EXCLUDED.hands);

    UPDATE public.cash_lightning_person_session ps
       SET first_hand_at = f.first_at, updated_at = clock_timestamp()
      FROM (SELECT ps2.session_id,
                   (SELECT min(ph.formed_at) FROM public.cash_lightning_person_hand ph
                     WHERE ph.player_id = ps2.player_id AND ph.game_id = ps2.game_id
                       AND ph.formed_at >= ps2.entered_at
                       AND ph.formed_at < coalesce(ps2.exited_at, 'infinity'::timestamptz)) AS first_at
              FROM public.cash_lightning_person_session ps2
             WHERE ps2.game_id = r.game_id AND ps2.first_hand_at IS NULL
               AND ps2.entered_at >= clock_timestamp() - interval '24 hours') f
     WHERE ps.session_id = f.session_id AND f.first_at IS NOT NULL;

    INSERT INTO public.cash_lightning_experience_state AS st (game_id, read_to, ran_at)
    VALUES (r.game_id, v_to, clock_timestamp())
    ON CONFLICT (game_id) DO UPDATE SET read_to = EXCLUDED.read_to, ran_at = EXCLUDED.ran_at;

    v_state := public.fn_lightning_prime_time_state(r.game_id);
    v_key := 'lightning_person_experience:' || r.game_id;
    IF coalesce((v_state ->> 'in_window')::boolean, false) THEN
      SELECT count(*) FILTER (WHERE coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                    - ps.entered_at > interval '60 seconds')::integer,
             max(extract(epoch FROM (coalesce(ps.first_hand_at, least(coalesce(ps.exited_at, clock_timestamp()), clock_timestamp()))
                                     - ps.entered_at)))::numeric(10,1),
             count(*) FILTER (WHERE ps.exited_at IS NOT NULL
                                AND ps.exited_at - ps.entered_at < interval '5 minutes'
                                AND ps.exit_reason IS DISTINCT FROM 'lightning_off')::integer
        INTO v_slow_first, v_slowest_first_s, v_early
        FROM public.cash_lightning_person_session ps
       WHERE ps.game_id = r.game_id AND ps.entered_at >= clock_timestamp() - interval '60 minutes';
      SELECT count(*)::integer,
             (percentile_cont(0.95) WITHIN GROUP (ORDER BY ph.waited_ms))::numeric(12,0)
        INTO v_wait_n, v_wait_p95
        FROM public.cash_lightning_person_hand ph
       WHERE ph.game_id = r.game_id AND ph.formed_at >= clock_timestamp() - interval '30 minutes'
         AND ph.waited_ms IS NOT NULL;
      v_faults := ARRAY[]::text[];
      IF coalesce(v_slow_first, 0) > 0 THEN
        v_faults := v_faults || format('%s person(s) waited over 60 s for a first hand (slowest %s s)',
                                       v_slow_first, v_slowest_first_s);
      END IF;
      IF coalesce(v_wait_n, 0) >= 10 AND v_wait_p95 > 10000 THEN
        v_faults := v_faults || format('persons'' p95 wait between hands is %s ms over %s hands (ceiling 10000)',
                                       v_wait_p95, v_wait_n);
      END IF;
      IF coalesce(v_early, 0) >= 2 THEN
        v_faults := v_faults || format('%s persons left within 5 minutes of joining in the last hour', v_early);
      END IF;
      v_ctx := jsonb_build_object('slow_first_hand', v_slow_first, 'slowest_first_hand_s', v_slowest_first_s,
                                  'person_wait_n', v_wait_n, 'person_wait_p95_ms', v_wait_p95,
                                  'early_leaves_1h', v_early);
      IF cardinality(v_faults) > 0 THEN
        PERFORM public.fn_lightning_alert_raise('person_experience', r.game_id, v_key, 'warning',
          format('%s: people are not getting Lightning: %s', r.label, array_to_string(v_faults, '; ')),
          v_ctx || jsonb_build_object('faults', to_jsonb(v_faults)));
      ELSE
        PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      END IF;
    ELSE
      PERFORM public.fn_cash_lightning_person_alert_close(v_key);
      v_ctx := NULL;
    END IF;
    v_out := v_out || jsonb_build_object('game_id', r.game_id, 'in_window',
                                         coalesce((v_state ->> 'in_window')::boolean, false), 'people', v_ctx);
  END LOOP;

  DELETE FROM public.cash_lightning_game_minute WHERE minute < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_hand WHERE formed_at < clock_timestamp() - interval '60 days';
  DELETE FROM public.cash_lightning_person_session WHERE entered_at < clock_timestamp() - interval '60 days';
  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_lightning_experience_rollup(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_prime_time_evening_report(p_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING EVENING IS MEASURED BY ITS PEOPLE (20261219003904; overnight
-- window 20261219193500; taper hour + person_rake + concise scoreboard
-- 20261221125000). Reads no Horse flag (Law 10.5).
DECLARE
  r record; v_date date; v_from timestamptz; v_to timestamptz; v_taper_to timestamptz; v_upto timestamptz;
  v_hours numeric; v_games jsonb := '[]'::jsonb; v_checks jsonb; v_hands jsonb; v_people jsonb;
  v_alerts jsonb; v_hourly jsonb; v_taper jsonb; v_score jsonb; v_ops jsonb;
  v_met boolean := true; v_game_met boolean; v_srv_alerts integer := 0;
BEGIN
  FOR r IN SELECT p.* FROM public.cash_lightning_prime_time p WHERE p.enabled ORDER BY p.label LOOP
    v_date := coalesce(p_date, (clock_timestamp() AT TIME ZONE r.tz)::date);
    v_from := (v_date + r.starts_local) AT TIME ZONE r.tz;
    v_to := ((v_date + CASE WHEN r.ends_local <= r.starts_local THEN 1 ELSE 0 END) + r.ends_local) AT TIME ZONE r.tz;
    v_taper_to := v_to + make_interval(mins => coalesce(r.taper_minutes, 0));
    v_upto := least(v_to, clock_timestamp());
    v_hours := greatest(extract(epoch FROM (v_upto - v_from)) / 3600.0, 0);

    SELECT jsonb_build_object(
             'checks', count(*),
             'minutes_covered', count(*) * 5,
             'minutes_at_floor', count(*) FILTER (WHERE c.players >= r.min_players AND c.live_tables >= 2) * 5,
             'minutes_below_floor', count(*) FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2)) * 5,
             'players_min', min(c.players), 'players_avg', round(avg(c.players), 1), 'players_max', max(c.players),
             'tables_min', min(c.live_tables), 'tables_avg', round(avg(c.live_tables), 1), 'tables_max', max(c.live_tables),
             'people_max', max(c.people),
             'first_below_floor', min(c.checked_at AT TIME ZONE r.tz)
                                    FILTER (WHERE NOT (c.players >= r.min_players AND c.live_tables >= 2))),
           count(*) > 0 AND bool_and(c.players >= r.min_players AND c.live_tables >= 2)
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

    -- Taper hour summary (01:00-02:00 when taper_minutes = 60).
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
         AND fa.created_at >= v_from - make_interval(mins => r.ramp_minutes) AND fa.created_at < v_to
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
                         OR a.leg NOT IN ('idle_to_match', 'fast_fold_to_next_hand',
                                          'normal_fold_to_next_hand', 'fold_watch_to_next_hand')), 0)
      INTO v_alerts, v_srv_alerts;

    -- Concise 5-second morning scoreboard per game.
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
      'window', format('%s-%s %s', to_char(r.starts_local, 'HH24:MI'), to_char(r.ends_local, 'HH24:MI'), r.tz),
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
     AND fa.created_at >= (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                           + time '00:00') AT TIME ZONE 'America/Chicago'
     AND fa.created_at < (coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date)
                          + 1 + time '00:00') AT TIME ZONE 'America/Chicago';

  RETURN jsonb_build_object(
    'generated_at', to_char(clock_timestamp() AT TIME ZONE 'America/Chicago', 'YYYY-MM-DD HH24:MI') || ' Chicago',
    'date', coalesce(p_date, (clock_timestamp() AT TIME ZONE 'America/Chicago')::date),
    'all_games_met_floor', v_met AND jsonb_array_length(v_games) > 0,
    'games', v_games, 'ops_notices', v_ops,
    'runbook', 'docs/runbooks/lightning-prime-time.md');
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_prime_time_evening_report(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_prime_time_evening_report(date) TO service_role;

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

-- @probe-for: public.fn_lightning_prime_time_state
DO $probe$
DECLARE
  v_st jsonb;
  v_g uuid := '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid;
BEGIN
  v_st := public.fn_lightning_prime_time_state(v_g, '2026-12-21 19:00:00-06');
  IF EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.game_id = v_g AND r.enabled) THEN
    IF NOT (v_st ->> 'in_peak')::boolean OR (v_st ->> 'target_players')::integer <> 22 THEN
      RAISE EXCEPTION 'probe_peak_not_22: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-12-21 13:00:00-06');
    IF (v_st ->> 'in_peak')::boolean OR (v_st ->> 'target_players')::integer <> 18 THEN
      RAISE EXCEPTION 'probe_daytime_not_18: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 06:30:00+00');
    IF NOT (v_st ->> 'tapering')::boolean OR (v_st ->> 'target_players')::integer <> 9 THEN
      RAISE EXCEPTION 'probe_dst_first_130_failed: %', v_st;
    END IF;
    v_st := public.fn_lightning_prime_time_state(v_g, '2026-11-01 07:30:00+00');
    IF (v_st ->> 'tapering')::boolean OR (v_st ->> 'active')::boolean THEN
      RAISE EXCEPTION 'probe_dst_second_130_reset_taper: %', v_st;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_alert_due
DO $probe$
DECLARE
  v_due jsonb;
  v_g uuid := '57ca90e4-815e-4081-a5d2-1f10522d95c7'::uuid;
BEGIN
  v_due := public.fn_lightning_prime_time_alert_due('2026-12-21 09:55:00-06');
  IF EXISTS (SELECT 1 FROM public.cash_lightning_prime_time r WHERE r.game_id = v_g AND r.enabled) THEN
    IF NOT (v_due ->> 'due')::boolean OR v_due ->> 'slot' <> 'morning' THEN
      RAISE EXCEPTION 'probe_alert_morning_due_failed: %', v_due;
    END IF;
    v_due := public.fn_lightning_prime_time_alert_due('2026-12-21 16:55:00-06');
    IF NOT (v_due ->> 'due')::boolean OR v_due ->> 'slot' <> 'evening' THEN
      RAISE EXCEPTION 'probe_alert_evening_due_failed: %', v_due;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_alert_recipients_for_slot
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_lightning_prime_time_alert_recipients_for_slot(DATE '2026-12-21', ARRAY[]::uuid[], 'morning');
  PERFORM count(*) FROM public.fn_lightning_prime_time_alert_recipients_for_slot(DATE '2026-12-21', ARRAY[]::uuid[], 'evening');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_alert_send
DO $probe$
BEGIN
  PERFORM public.fn_lightning_prime_time_alert_send('2026-12-21 03:00:00-06');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_set_lightning_prime_time_evening_alerts
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_set_lightning_prime_time_evening_alerts(true);
  IF v_res IS NULL OR NOT (v_res ? 'ok') THEN
    RAISE EXCEPTION 'probe_set_evening_alerts_invalid: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_lobby_read
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_lightning_prime_time_lobby_read(NULL, NULL, '2026-12-21 04:00:00-06');
  IF v_res IS NULL OR NOT (v_res ? 'active') THEN
    RAISE EXCEPTION 'probe_lobby_read_invalid: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_cash_lightning_experience_rollup
DO $probe$
BEGIN
  PERFORM public.fn_cash_lightning_experience_rollup(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_lightning_prime_time_evening_report
DO $probe$
DECLARE
  v_rep jsonb;
BEGIN
  v_rep := public.fn_lightning_prime_time_evening_report(DATE '2026-12-21');
  IF v_rep IS NULL OR NOT (v_rep ? 'scoreboard') OR NOT (v_rep ? 'taper') THEN
    RAISE EXCEPTION 'probe_evening_report_missing_fields: %', v_rep;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
