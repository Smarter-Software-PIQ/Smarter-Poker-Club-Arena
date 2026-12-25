-- Minimal isolated schema extensions and deterministic test stubs for the
-- Wave 1 Lightning legality, blind-off, alert sweep, and lobby qualification
-- (migration 20261213053925). Applied to the throwaway PG 17 database after
-- the 20261212214541 qualification suite finishes, right before loading the
-- exact live production pre-images of all 9 functions under test.

ALTER TABLE public.cash_games
  ADD COLUMN IF NOT EXISTS name text DEFAULT 'Test Cluster',
  ADD COLUMN IF NOT EXISTS club_id uuid,
  ADD COLUMN IF NOT EXISTS template_name text DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS variant text DEFAULT 'nlh',
  ADD COLUMN IF NOT EXISTS sb numeric DEFAULT 1,
  ADD COLUMN IF NOT EXISTS bb numeric DEFAULT 2,
  ADD COLUMN IF NOT EXISTS handedness integer DEFAULT 6,
  ADD COLUMN IF NOT EXISTS state text DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS must_move boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS enabled boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_tick_at timestamptz DEFAULT now(),
  ADD COLUMN IF NOT EXISTS ruleset_snapshot jsonb DEFAULT '{}'::jsonb;

ALTER TABLE public.cash_cluster_epoch
  ADD COLUMN IF NOT EXISTS started_at timestamptz DEFAULT now() - interval '1 hour';

ALTER TABLE public.tables
  ADD COLUMN IF NOT EXISTS max_buy_in numeric DEFAULT 200,
  ADD COLUMN IF NOT EXISTS name text DEFAULT 'Main 1',
  ADD COLUMN IF NOT EXISTS role text DEFAULT 'main',
  ADD COLUMN IF NOT EXISTS main_index integer DEFAULT 1,
  ADD COLUMN IF NOT EXISTS status text DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS max_players integer DEFAULT 6,
  ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();

ALTER TABLE public.cash_player_session
  ADD COLUMN IF NOT EXISTS bb numeric DEFAULT 2,
  ADD COLUMN IF NOT EXISTS start_basis numeric,
  ADD COLUMN IF NOT EXISTS hr_big_win_hand_ref text,
  ADD COLUMN IF NOT EXISTS hr_big_win_at timestamptz,
  ADD COLUMN IF NOT EXISTS hr_big_win_net numeric,
  ADD COLUMN IF NOT EXISTS hr_big_win_bb numeric,
  ADD COLUMN IF NOT EXISTS big_pot_hand_ref text,
  ADD COLUMN IF NOT EXISTS hands_since_big_pot integer;

ALTER TABLE public.lightning_pool_session
  ADD COLUMN IF NOT EXISTS net_result numeric DEFAULT 0;

ALTER TABLE public.lightning_pool_slot
  ADD COLUMN IF NOT EXISTS idle_since timestamptz DEFAULT now() - interval '10 seconds',
  ADD COLUMN IF NOT EXISTS last_bb_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_sb_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_button_at timestamptz,
  ADD COLUMN IF NOT EXISTS hands_since_bb integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hands_since_sb integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS hands_since_button integer NOT NULL DEFAULT 0;

ALTER TABLE public.lightning_instance
  ADD COLUMN IF NOT EXISTS cluster_epoch integer DEFAULT 1,
  ADD COLUMN IF NOT EXISTS target_size smallint,
  ADD COLUMN IF NOT EXISTS max_size smallint,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS deadline_at timestamptz;

ALTER TABLE public.lightning_reservation
  ADD COLUMN IF NOT EXISTS cluster_epoch integer DEFAULT 1,
  ADD COLUMN IF NOT EXISTS pool_slot_id uuid,
  ADD COLUMN IF NOT EXISTS seat_number smallint,
  ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz;

ALTER TABLE public.lightning_hand_player
  ADD COLUMN IF NOT EXISTS pool_slot_id uuid,
  ADD COLUMN IF NOT EXISTS seat smallint,
  ADD COLUMN IF NOT EXISTS "position" text,
  ADD COLUMN IF NOT EXISTS blind_role text,
  ADD COLUMN IF NOT EXISTS stack_before numeric,
  ADD COLUMN IF NOT EXISTS fold_type text DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS cluster_id uuid,
  ADD COLUMN IF NOT EXISTS cluster_epoch integer;

ALTER TABLE public.cash_cluster_events
  ADD COLUMN IF NOT EXISTS request_id uuid;

CREATE TABLE IF NOT EXISTS public.ca_player_restrictions (
  user_id uuid NOT NULL,
  scope text NOT NULL DEFAULT 'cash',
  reason_code text NOT NULL DEFAULT 'test_restricted',
  PRIMARY KEY (user_id, scope)
);

CREATE TABLE IF NOT EXISTS smarter_private.lightning_top_up_intents (
  table_id uuid NOT NULL,
  user_id uuid NOT NULL,
  request_id uuid NOT NULL DEFAULT gen_random_uuid(),
  anchor_seat_id uuid NOT NULL,
  pool_session_id uuid,
  cluster_id uuid,
  status text NOT NULL DEFAULT 'pending',
  requested numeric DEFAULT 20,
  applied numeric DEFAULT 0,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (table_id, user_id, request_id)
);

CREATE TABLE IF NOT EXISTS public.table_pending_addons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount numeric NOT NULL DEFAULT 20,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lightning_hand (
  hand_id uuid PRIMARY KEY,
  cluster_id uuid,
  cluster_epoch integer,
  lightning_instance_id uuid,
  formed_at timestamptz DEFAULT now(),
  settled_at timestamptz,
  participants_locked_at timestamptz,
  player_count smallint,
  rules_version text,
  matcher_version text,
  blind_algorithm_version text,
  lightning_version text,
  rake_version text,
  request_id uuid UNIQUE
);

CREATE TABLE IF NOT EXISTS public.lightning_blind_ledger (
  cluster_id uuid NOT NULL,
  player_id uuid NOT NULL,
  bb_count integer NOT NULL DEFAULT 0,
  sb_count integer NOT NULL DEFAULT 0,
  btn_count integer NOT NULL DEFAULT 0,
  utg_count integer NOT NULL DEFAULT 0,
  hj_count integer NOT NULL DEFAULT 0,
  co_count integer NOT NULL DEFAULT 0,
  first_seen_at timestamptz,
  updated_at timestamptz,
  PRIMARY KEY (cluster_id, player_id)
);

CREATE TABLE IF NOT EXISTS public.hand_history (
  id uuid PRIMARY KEY,
  table_id uuid NOT NULL,
  big_blind numeric DEFAULT 2,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.hand_state_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid NOT NULL,
  is_complete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.financial_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity text NOT NULL,
  source text NOT NULL,
  message text NOT NULL,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolved boolean NOT NULL DEFAULT false,
  resolved_at timestamptz,
  resolution text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lightning_alert_sweep_state (
  key text PRIMARY KEY,
  last_at timestamptz,
  detail jsonb
);

CREATE TABLE IF NOT EXISTS public.cash_cluster_conversion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL,
  from_mode text,
  to_mode text,
  status text,
  opened_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lightning_integrity_signal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL,
  pattern_type text,
  severity text,
  detected_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.lightning_latency_window (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL,
  window_to timestamptz
);

CREATE TABLE IF NOT EXISTS public.cash_seat_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  user_id uuid NOT NULL,
  to_table_id uuid,
  status text,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cash_game_roster (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  user_id uuid NOT NULL,
  joined_at timestamptz DEFAULT now(),
  left_at timestamptz,
  seat_change_used_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.cash_seat_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  player_id uuid NOT NULL,
  to_table_id uuid NOT NULL,
  reason text,
  state text,
  announced_at timestamptz,
  ready_at timestamptz,
  swap_move_id uuid,
  created_at timestamptz DEFAULT now(),
  expires_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.cash_game_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Upgrade synthetic admission switches to support all Wave 1 gates.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('test.drain_table', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_joins_enabled(uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('test.joins_enabled', true), ''), 'true')::boolean
$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_config(uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'disconnect_timeout_ms', 180000,
    'multi_table_limit', '{"mobile":2,"tablet":3,"desktop":4}'::jsonb,
    'lightning_joins_enabled', public.fn_lightning_joins_enabled($1),
    'lightning_joins_disabled_at', nullif(current_setting('test.joins_disabled_at', true), ''),
    'integrity_telemetry', false,
    'alert_window_ms', 600000,
    'alert_stuck_conversion_ms', 1200000,
    'alert_drive_errors', 3,
    'alert_reaper_failures', 1,
    'alert_integrity_high_signals', 5,
    'alert_latency_min_samples', 20,
    'alert_latency_p95_ms', '{}'::jsonb
  )
$$;

CREATE OR REPLACE FUNCTION public.fn_ca_player_restricted(p_user_id uuid, p_scope text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ca_player_restrictions r
     WHERE r.user_id = p_user_id AND r.scope = p_scope
  )
$$;

CREATE OR REPLACE FUNCTION public.fn_ca_player_restriction_for(p_user_id uuid, p_scope text)
RETURNS sim_restriction LANGUAGE sql STABLE AS $$
  SELECT ROW((
    SELECT r.reason_code FROM public.ca_player_restrictions r
     WHERE r.user_id = p_user_id AND r.scope = p_scope
     LIMIT 1
  ))::sim_restriction
$$;

-- Exact production lightning_top_up_pending semantics: checks BOTH uncharged
-- lightning_top_up_intents (status = 'pending') AND already-charged
-- table_pending_addons (resolved_at IS NULL).
CREATE OR REPLACE FUNCTION smarter_private.lightning_top_up_pending(p_anchor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'smarter_private', 'pg_temp' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.anchor_seat_id = p_anchor
       AND i.status = 'pending'
  )
  OR EXISTS (
    SELECT 1
      FROM public.table_seats s
      JOIN public.table_pending_addons a
        ON a.table_id = s.table_id
       AND a.user_id = s.user_id
     WHERE s.id = p_anchor
       AND s.left_at IS NULL
       AND a.resolved_at IS NULL
  );
$$;

-- Exact cancellation behavior of smarter_private.lightning_top_up_finish:
-- when p_cancel IS NOT NULL, marks ONLY uncharged lightning_top_up_intents as
-- refused without locking table_seats or touching table_pending_addons.
CREATE OR REPLACE FUNCTION smarter_private.lightning_top_up_finish(
  p_table uuid, p_user uuid, p_cancel text DEFAULT NULL::text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'smarter_private', 'pg_temp' AS $$
BEGIN
  IF p_cancel IS NOT NULL THEN
    UPDATE smarter_private.lightning_top_up_intents
       SET status = 'refused',
           applied = 0,
           reason = p_cancel,
           completed_at = clock_timestamp()
     WHERE table_id = p_table
       AND user_id = p_user
       AND status = 'pending';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_instance_abandon(
  p_instance_id uuid, p_reason text, p_now timestamptz DEFAULT clock_timestamp()
)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  UPDATE public.lightning_instance SET state = 'abandoned' WHERE id = p_instance_id;
  UPDATE public.lightning_reservation SET state = 'released', resolved_at = p_now
   WHERE lightning_instance_id = p_instance_id AND state IN ('pending', 'committed');
END;
$$;

-- Real Big Win remaining helper (exact production formula from 20261111174148).
CREATE OR REPLACE FUNCTION public.fn_cash_big_win_hands_remaining(
  p_required integer, p_played integer, p_ack boolean, p_stack numeric
)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT CASE WHEN coalesce(p_ack, false) AND coalesce(p_required, 0) > coalesce(p_played, 0)
                   AND coalesce(p_stack, 0) > 0
              THEN p_required - coalesce(p_played, 0) ELSE 0 END;
$$;

-- Real fn_cash_leave_check (exact production formula from 20261111174148).
CREATE OR REPLACE FUNCTION public.fn_cash_leave_check(p_user_id uuid, p_table_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_object(
    'allowed', greatest(x.hr_left, x.bw_left) = 0,
    'stay_remaining_ms', 0,
    'hands_remaining', greatest(x.hr_left, x.bw_left),
    'hit_run_hands_remaining', x.hr_left,
    'big_win_hands_remaining', x.bw_left,
    'hands_reason', CASE WHEN x.hr_left > 0 AND x.bw_left > 0 THEN 'both'
                         WHEN x.bw_left > 0 THEN 'big_win'
                         WHEN x.hr_left > 0 THEN 'hit_run' END)
  FROM (
    SELECT CASE WHEN coalesce(y.asked_before_hr, false) THEN 0 ELSE coalesce(y.hr_left, 0) END AS hr_left,
           CASE WHEN coalesce(y.asked_before_bw, false) THEN 0 ELSE coalesce(y.bw_left, 0) END AS bw_left
      FROM (SELECT 1) AS one
      LEFT JOIN LATERAL (
        SELECT public.fn_cash_hit_run_hands_remaining(s.hr_hands_required, s.hr_hands_played,
                 s.hr_completed, s.hr_engine_ack, ts.stack, s.baseline) AS hr_left,
               public.fn_cash_big_win_hands_remaining(s.hr_big_win_required, s.hr_big_win_played,
                 s.hr_engine_ack, ts.stack) AS bw_left,
               (coalesce(ts.leave_pending, false) AND s.hr_started_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.seat_departure_requests d
                   WHERE d.occupancy_id = ts.occupancy_id AND d.user_id = ts.user_id
                     AND d.table_id = ts.table_id AND d.seat_number = ts.seat_number
                     AND d.leave_mode = 'voluntary' AND d.created_at <= s.hr_started_at)) AS asked_before_hr,
               (coalesce(ts.leave_pending, false) AND s.hr_big_win_at IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.seat_departure_requests d
                   WHERE d.occupancy_id = ts.occupancy_id AND d.user_id = ts.user_id
                     AND d.table_id = ts.table_id AND d.seat_number = ts.seat_number
                     AND d.leave_mode = 'voluntary' AND d.created_at <= s.hr_big_win_at)) AS asked_before_bw
          FROM public.cash_player_session s
          JOIN public.table_seats ts ON ts.table_id = s.table_id AND ts.user_id = s.player_id
                                    AND ts.left_at IS NULL
         WHERE s.player_id = p_user_id AND s.scope_type = 'table' AND s.scope_id = p_table_id
           AND s.closed_at IS NULL
         ORDER BY s.opened_at DESC LIMIT 1) AS y ON true
  ) AS x;
$$;

-- Production alert helpers (exact live logic for financial_alerts).
CREATE OR REPLACE FUNCTION public.fn_raise_server_financial_alert(
  p_severity text,
  p_source text,
  p_message text,
  p_context jsonb DEFAULT '{}'::jsonb,
  p_dedupe_key text DEFAULT NULL::text,
  p_entity_id text DEFAULT NULL::text
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_id     uuid;
  v_sev    text := CASE WHEN lower(coalesce(p_severity, 'info')) IN ('critical', 'warning', 'info')
                        THEN lower(p_severity) ELSE 'info' END;
  v_source text := left(coalesce(nullif(p_source, ''), 'unknown'), 200);
  v_entity text := left(nullif(btrim(coalesce(p_entity_id, '')), ''), 200);
  v_key    text := coalesce(left(nullif(btrim(coalesce(p_dedupe_key, '')), ''), 200), v_entity);
BEGIN
  IF v_key IS NOT NULL THEN
    SELECT fa.id INTO v_id
      FROM public.financial_alerts fa
     WHERE fa.source = v_source AND fa.resolved IS NOT TRUE
       AND fa.context ->> 'dedupe_key' = v_key
     ORDER BY fa.created_at DESC LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  INSERT INTO public.financial_alerts (severity, source, message, context, resolved)
  VALUES (
    v_sev, v_source, left(coalesce(nullif(p_message, ''), '(no message)'), 4000),
    coalesce(p_context, '{}'::jsonb)
      || jsonb_build_object('channel', 'server_rpc')
      || CASE WHEN v_key IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('dedupe_key', v_key) END
      || CASE WHEN v_entity IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('entity_id', v_entity) END,
    false
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_alert_raise(
  p_check text, p_cluster_id uuid, p_key text, p_severity text, p_message text, p_context jsonb
)
RETURNS text LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.financial_alerts fa
              WHERE fa.source = 'lightning_alerts' AND fa.resolved IS NOT TRUE
                AND fa.context ->> 'dedupe_key' = p_key) THEN
    RETURN 'open';
  END IF;
  v_id := public.fn_raise_server_financial_alert(
    p_severity, 'lightning_alerts', p_message,
    coalesce(p_context, '{}'::jsonb) || jsonb_build_object('check', p_check, 'cluster_id', p_cluster_id),
    p_key, p_cluster_id::text);
  RETURN CASE WHEN v_id IS NULL THEN 'rate_limited' ELSE 'raised' END;
END;
$$;

-- Minimal stubs for surrounding functions called by form_hand, evaluate, sweep, and lobby.
CREATE OR REPLACE FUNCTION public.fn_cash_hit_run_house_take(uuid, uuid) RETURNS numeric LANGUAGE sql STABLE AS $$SELECT 0::numeric$$;
CREATE OR REPLACE FUNCTION public.fn_cash_hand_net(uuid, uuid, text) RETURNS numeric LANGUAGE sql STABLE AS $$SELECT 0::numeric$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_template_allowed(text, jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$SELECT true$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_table_size_allowed(integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$SELECT true$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_variant_allowed(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$SELECT true$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_reap_formations(timestamptz, integer, uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{}'::jsonb$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_blind_order(p_cluster_id uuid, p_epoch integer, p_legal uuid[])
RETURNS TABLE(player_id uuid, pool_slot_id uuid, bb_unresolved boolean, last_bb_at timestamptz,
              debt_age interval, entered_pool timestamptz, p2_rank integer)
LANGUAGE sql STABLE AS $$
  SELECT sl.player_id, sl.id AS pool_slot_id, false AS bb_unresolved, sl.last_bb_at,
         interval '0 seconds' AS debt_age, sl.opened_at AS entered_pool,
         row_number() OVER (ORDER BY sl.last_bb_at NULLS FIRST, sl.opened_at, sl.player_id)::integer AS p2_rank
    FROM public.lightning_pool_slot sl
   WHERE sl.cluster_id = p_cluster_id AND sl.cluster_epoch = p_epoch
     AND sl.closed_at IS NULL AND sl.player_id = ANY (p_legal)
   ORDER BY p2_rank;
$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_integrity_scan(uuid, timestamptz, timestamptz)
RETURNS jsonb LANGUAGE sql AS $$SELECT '{"ok":true,"window_from":null,"window_to":null,"hands_scanned":0,"written":0}'::jsonb$$;
CREATE OR REPLACE FUNCTION public.fn_lightning_latency_regression(uuid, text, jsonb, timestamptz)
RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT NULL::jsonb$$;
CREATE OR REPLACE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT greatest(0, coalesce((SELECT max_players FROM public.tables WHERE id = p_table_id), 6)
                     - (SELECT count(*)::integer FROM public.table_seats WHERE table_id = p_table_id AND left_at IS NULL))
$$;
CREATE OR REPLACE FUNCTION public.fn_player_display_name(p_user_id uuid)
RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT 'player_' || left(p_user_id::text, 8)$$;
CREATE OR REPLACE FUNCTION public.fn_cash_game_must_move_list(uuid)
RETURNS TABLE(pos integer, user_id uuid, alias text, table_id uuid, table_name text, role text, main_index integer, joined_at timestamptz)
LANGUAGE sql STABLE AS $$SELECT NULL::integer, NULL::uuid, NULL::text, NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::timestamptz WHERE false$$;
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_front_table(p_game_id uuid)
RETURNS uuid LANGUAGE sql STABLE AS $$SELECT id FROM public.tables WHERE cluster_id = p_game_id ORDER BY main_index NULLS LAST LIMIT 1$$;
CREATE OR REPLACE FUNCTION public.fn_cash_game_waitlist_position(uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT '{"waiting":0}'::jsonb$$;
CREATE OR REPLACE FUNCTION public.fn_cash_game_never_moves_players(text, jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$SELECT false$$;
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_state(p_game_id uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('mode', (SELECT cluster_mode FROM public.cash_games WHERE id = p_game_id))
$$;

CREATE OR REPLACE FUNCTION sim.wave1_reset(p_hero_stack numeric DEFAULT 40, p_played integer DEFAULT 3)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('test.drain_table', '', false);
  PERFORM set_config('test.joins_enabled', 'true', false);
  PERFORM set_config('test.joins_disabled_at', '', false);
  PERFORM set_config('test.top_up_seat', '', false);
  PERFORM set_config('test.frozen', 'false', false);
  PERFORM set_config('test.uid', '', false);
  PERFORM set_config('test.engine', 'true', false);
  TRUNCATE public.ca_operator_policy, public.ca_player_restrictions,
    smarter_private.lightning_top_up_intents, public.table_pending_addons,
    public.lightning_hand, public.lightning_blind_ledger,
    public.hand_history, public.hand_state_snapshots,
    public.financial_alerts, public.lightning_alert_sweep_state,
    public.cash_cluster_conversion, public.lightning_integrity_signal,
    public.lightning_latency_window, public.cash_seat_change_requests,
    public.cash_game_roster, public.cash_seat_moves, public.cash_game_waitlist;
  PERFORM sim.reset(p_hero_stack, p_played);
  INSERT INTO public.ca_operator_policy(restrictions_enforced) VALUES (true);
END;
$$;
