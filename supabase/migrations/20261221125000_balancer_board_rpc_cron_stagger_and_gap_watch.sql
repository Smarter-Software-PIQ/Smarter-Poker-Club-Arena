-- Phase 2 Database Optimization & Alert Attribution Hardening (2026-12-21):
--   1. public.fn_ca_read_tournament_balancer_board(uuid): single-RTT read-only
--      balancer snapshot (running/waiting tables, seated players, active roster),
--      service_role-only, capped at 5,000 rows per relation with truncated flag.
--   2. public.fn_ca_a_real_alert_reaches_the_owner(): humanises hand_delay kind
--      and shape snake_case tokens at producer insert time (All-In Showdown,
--      Showdown Checked River, Showdown River Chips, Cash Bust, Run-It-Twice)
--      and deep-links directly to offending tournament or table when attributed.
--   3. public.fn_ca_hand_gap_watch(timestamptz): enriches financial_alerts.context
--      and attribution summary with top offending table_id, table_name,
--      tournament_id, tournament_name, and dominant slow engine phase (top_phase,
--      top_phase_ms) from hand_history.cadence / ClubArenaFleetNextHandGapPhaseSlow.
--   4. De-collides sp_prune_hand_history_10m off * * * * * onto 1-51/10 * * * *
--      and staggers 4 colliding :00 periodic maintenance crons via cron.alter_job.
-- @live-proof: (to_regprocedure('public.fn_ca_read_tournament_balancer_board(uuid)') IS NOT NULL)
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'All-In Showdown') > 0)
-- @live-proof: (strpos(pg_get_functiondef('public.fn_ca_hand_gap_watch(timestamp with time zone)'::regprocedure), 'v_top_table_id') > 0)
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, cannot be invoked outside trigger context

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. Single-RTT Tournament Balancer Board Reader (service_role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_read_tournament_balancer_board(
  p_tournament_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $balancer_rpc$
DECLARE
  c_cap CONSTANT integer := 5000;
  v_tables jsonb := '[]'::jsonb;
  v_seats jsonb := '[]'::jsonb;
  v_roster jsonb := '[]'::jsonb;
  v_tables_n integer := 0;
  v_seats_n integer := 0;
  v_roster_n integer := 0;
BEGIN
  IF p_tournament_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'truncated', false,
      'tables', '[]'::jsonb,
      'seats', '[]'::jsonb,
      'roster', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.id, 'max_players', t.max_players)), '[]'::jsonb),
         count(*)::integer
    INTO v_tables, v_tables_n
    FROM (
      SELECT tb.id, tb.max_players
        FROM public.tables tb
       WHERE tb.tournament_id = p_tournament_id
         AND tb.status IN ('running', 'waiting')
       ORDER BY tb.id ASC
       LIMIT c_cap + 1
    ) t;

  IF v_tables_n > c_cap THEN
    RETURN jsonb_build_object('ok', true, 'truncated', true, 'tables', '[]'::jsonb, 'seats', '[]'::jsonb, 'roster', '[]'::jsonb);
  END IF;

  IF v_tables_n = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'truncated', false,
      'tables', '[]'::jsonb,
      'seats', '[]'::jsonb,
      'roster', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'table_id', s.table_id,
               'user_id', s.user_id,
               'stack', s.stack,
               'seat_number', s.seat_number
             )
           ),
           '[]'::jsonb
         ),
         count(*)::integer
    INTO v_seats, v_seats_n
    FROM (
      SELECT ts.id, ts.table_id, ts.user_id, ts.stack, ts.seat_number
        FROM public.table_seats ts
        JOIN public.tables tb ON tb.id = ts.table_id
       WHERE tb.tournament_id = p_tournament_id
         AND tb.status IN ('running', 'waiting')
         AND ts.left_at IS NULL
       ORDER BY ts.id ASC
       LIMIT c_cap + 1
    ) s;

  IF v_seats_n > c_cap THEN
    RETURN jsonb_build_object('ok', true, 'truncated', true, 'tables', '[]'::jsonb, 'seats', '[]'::jsonb, 'roster', '[]'::jsonb);
  END IF;

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'table_id', r.table_id,
               'seat_number', r.seat_number,
               'status', r.status
             )
           ),
           '[]'::jsonb
         ),
         count(*)::integer
    INTO v_roster, v_roster_n
    FROM (
      SELECT tp.id, tp.table_id, tp.seat_number, tp.status
        FROM public.tournament_players tp
       WHERE tp.tournament_id = p_tournament_id
         AND tp.status IN ('registered', 'playing')
       ORDER BY tp.id ASC
       LIMIT c_cap + 1
    ) r;

  IF v_roster_n > c_cap THEN
    RETURN jsonb_build_object('ok', true, 'truncated', true, 'tables', '[]'::jsonb, 'seats', '[]'::jsonb, 'roster', '[]'::jsonb);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'truncated', false,
    'tables', v_tables,
    'seats', v_seats,
    'roster', v_roster
  );
END;
$balancer_rpc$;

REVOKE ALL ON FUNCTION public.fn_ca_read_tournament_balancer_board(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_read_tournament_balancer_board(uuid) TO service_role;

-- @probe-for: public.fn_ca_read_tournament_balancer_board
DO $probe_balancer$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_ca_read_tournament_balancer_board('00000000-0000-4000-8000-000000000000'::uuid);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE
     OR COALESCE((v_res->>'truncated')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_ca_read_tournament_balancer_board probe returned unexpected payload: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe_balancer$;

-- ---------------------------------------------------------------------------
-- 2. Producer-Level Humanised Copy & Attributed Deep-Linking in Owner Page Trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_a_real_alert_reaches_the_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $owner_page$
DECLARE
  c_new_episode CONSTANT interval := interval '3 hours';
  c_reminder CONSTANT interval := interval '12 hours';
  c_flap_window CONSTANT interval := interval '24 hours';
  c_flap_threshold CONSTANT integer := 3;
  c_flap_cooldown CONSTANT interval := interval '6 hours';
  v_table_id text;
  v_tournament_id text;
  v_entity_tag text;
  v_action_url text;
  v_raw_delay_kind text;
  v_raw_delay_shape text;
  v_delay_kind_label text;
  v_delay_shape_label text;
  v_next_window_start timestamptz;
  v_next_pages_in_window integer;
  v_kind text;
  v_state public.ca_owner_page_state%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_page boolean;
  v_title text;
  v_summary text;
  v_rec uuid;
BEGIN
  v_kind := public.fn_ca_owner_page_kind(NEW.source, NEW.alertname, NEW.severity);
  IF v_kind IS NULL THEN RETURN NULL; END IF;

  IF v_kind = 'dealing' AND NEW.source = 'alertmanager'
     AND NEW.alertname IN ('SLOTableHasStalled', 'MttPlayStopped', 'MttFleetNotDealing')
     AND NOT public.fn_ca_stall_watch_confirms_people_stuck() THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_state FROM public.ca_owner_page_state WHERE kind = v_kind FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_page := v_state.last_firing_at IS NULL
         OR v_now - v_state.last_firing_at >= c_new_episode
         OR v_state.last_paged_at IS NULL
         OR v_now - v_state.last_paged_at >= c_reminder;

  -- Anti-flap dampening (2026-11-21): after 3 pages in 24h, enforce a 6h
  -- minimum cooldown from last_paged_at even if quiet gaps exceed 3h.
  IF v_page
     AND v_state.last_paged_at IS NOT NULL
     AND v_state.window_started_at IS NOT NULL
     AND v_now - v_state.window_started_at < c_flap_window
     AND v_state.pages_in_window >= c_flap_threshold
     AND v_now - v_state.last_paged_at < c_flap_cooldown THEN
    v_page := false;
  END IF;

  IF NOT v_page THEN
    UPDATE public.ca_owner_page_state
       SET last_firing_at = v_now, held_since_page = held_since_page + 1
     WHERE kind = v_kind;
    RETURN NULL;
  END IF;

  v_title := CASE v_kind
               WHEN 'dealing' THEN 'Tables Have Stopped Dealing'
               WHEN 'restarts' THEN 'Engine Restart Storm'
               WHEN 'releases' THEN 'Engine Update Missed At 4 AM'
               WHEN 'daily_window' THEN '3 AM Lobby Close Keeps Failing'
               WHEN 'migrations' THEN 'Merged Migration Not Installed'
               WHEN 'cutover_readiness' THEN '4 AM Engine Update At Risk'
               WHEN 'hand_delay' THEN 'Unintended Delay Between Hands'
               WHEN 'domain_renewal' THEN 'Domain Renewal Due'
               WHEN 'certificate_expiry' THEN 'Certificate Renewal Failed'
               WHEN 'hetzner_blocked' THEN 'Hetzner Blocked Our Servers'
               WHEN 'engine_unreachable' THEN 'Engine Unreachable From Outside'
               ELSE 'Money Check Failed'
             END;

  IF v_kind = 'hand_delay' THEN
    v_raw_delay_kind := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'kind', ''));
    v_raw_delay_shape := btrim(COALESCE(NEW.payload->'original_event'->'context'->>'shape', ''));
    v_delay_kind_label := CASE lower(v_raw_delay_kind)
      WHEN 'tournament' THEN 'Tournament'
      WHEN 'cash' THEN 'Cash'
      ELSE initcap(replace(v_raw_delay_kind, '_', ' '))
    END;
    v_delay_shape_label := CASE lower(v_raw_delay_shape)
      WHEN 'all_in_showdown' THEN 'All-In Showdown'
      WHEN 'showdown_river_chips' THEN 'Showdown River Chips'
      WHEN 'showdown_checked_river' THEN 'Showdown Checked River'
      WHEN 'cash_bust' THEN 'Cash Bust'
      WHEN 'rit' THEN 'Run-It-Twice'
      WHEN 'fold' THEN 'Fold'
      ELSE regexp_replace(initcap(replace(v_raw_delay_shape, '_', ' ')), '^All In(\M|\s)', 'All-In\1')
    END;
  END IF;

  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        v_delay_kind_label, v_delay_shape_label,
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;

  IF v_state.window_started_at IS NULL OR v_now - v_state.window_started_at >= c_flap_window THEN
    v_next_window_start := v_now;
    v_next_pages_in_window := 1;
  ELSE
    v_next_window_start := v_state.window_started_at;
    v_next_pages_in_window := COALESCE(v_state.pages_in_window, 0) + 1;
  END IF;

  v_table_id := COALESCE(
    NULLIF(NEW.payload->'original_event'->'context'->>'table_id', ''),
    NULLIF(NEW.payload->'original_event'->>'table_id', ''),
    NULLIF(NEW.payload->'alert'->'labels'->>'table_id', ''));
  v_tournament_id := COALESCE(
    NULLIF(NEW.payload->'original_event'->'context'->>'tournament_id', ''),
    NULLIF(NEW.payload->'original_event'->>'tournament_id', ''),
    NULLIF(NEW.payload->'alert'->'labels'->>'tournament_id', ''));
  v_entity_tag := concat_ws(' ',
    CASE WHEN v_table_id IS NOT NULL AND position(left(v_table_id, 8) in v_summary) = 0
         THEN format('[table %s]', left(v_table_id, 8)) END,
    CASE WHEN v_tournament_id IS NOT NULL AND position(left(v_tournament_id, 8) in v_summary) = 0
         THEN format('[tournament %s]', left(v_tournament_id, 8)) END);
  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;

  v_action_url := CASE
    WHEN v_kind = 'money' THEN '/hub/club-arena/financial-incidents'
    WHEN v_tournament_id IS NOT NULL THEN '/hub/club-arena/tournaments/' || v_tournament_id
    WHEN v_table_id IS NOT NULL THEN '/hub/club-arena/table/' || v_table_id
    ELSE '/hub/club-arena'
  END;

  FOR v_rec IN
    SELECT DISTINCT r.user_id FROM public.ca_incident_recipients r
     WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
  LOOP
    PERFORM public.fn_raise_notification(
      v_rec, 'system', v_title,
      v_summary || CASE WHEN v_state.held_since_page > 0
                        THEN format(' %s more of this kind since the last alert.', v_state.held_since_page)
                        ELSE '' END,
      v_action_url,
      jsonb_build_object('source', 'owner-real-alert', 'kind', v_kind, 'alert', NEW.alertname,
                         'inbox_id', NEW.id, 'held_since_last_page', v_state.held_since_page,
                         'pages_in_24h', v_next_pages_in_window,
                         'table_id', v_table_id, 'tournament_id', v_tournament_id));
  END LOOP;

  UPDATE public.ca_owner_page_state
     SET last_firing_at = v_now, last_paged_at = v_now, held_since_page = 0,
         pages_sent = pages_sent + 1,
         window_started_at = v_next_window_start,
         pages_in_window = v_next_pages_in_window
   WHERE kind = v_kind;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'fn_ca_a_real_alert_reaches_the_owner failed for %: %', NEW.id, SQLERRM;
  RETURN NULL;
END;
$owner_page$;

REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Self-Diagnosing Entity & Slow-Phase Attribution in fn_ca_hand_gap_watch
--    NOTE: Keep standard dollar-quote delimiter for law-test body extraction parity.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_hand_gap_watch(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '20s'
 SET lock_timeout TO '2s'
AS $f$
DECLARE
  c_source   constant text     := 'fn_ca_hand_gap_watch';
  c_minutes  constant int      := 5;
  c_windows  constant int      := 3;   -- 15 minutes = 3 consecutive 5-minute windows
  c_min_n    constant int      := 5;   -- graded hands a window needs before its p95 counts
  c_quiet    constant interval := interval '30 minutes';
  c_keep     constant interval := interval '30 days';
  v_end      timestamptz := date_trunc('hour', p_at)
                            + floor(extract(minute FROM p_at) / 5) * interval '5 minutes';
  v_prev1    timestamptz := v_end - interval '5 minutes';
  v_prev2    timestamptz := v_end - interval '10 minutes';
  v_recorded int := 0; v_breaching int := 0; v_new int := 0; v_resolved int := 0;
  v_alert_id uuid;
  v_split_windows int; v_over int; v_bust int; v_move int; v_both int;
  v_attr     text;
  v_entity_suffix text;
  v_release_sha text;
  v_worst_by_key jsonb := '{}'::jsonb;
  v_worst_entry jsonb;
  v_worst_hands jsonb;
  v_unintended_max_ms int;
  v_top_hand_uuid uuid;
  v_top_table_uuid uuid;
  v_top_tournament_uuid uuid;
  v_top_hand_created_at timestamptz;
  v_top_table_id text;
  v_top_table_name text;
  v_top_tournament_id text;
  v_top_tournament_name text;
  v_top_phase text;
  v_top_phase_ms int;
  r record;
  res record;
BEGIN
  FOR r IN
    SELECT * FROM public.fn_ca_hand_gap_unintended_delay(v_end, c_minutes)
  LOOP
    v_worst_by_key := v_worst_by_key || jsonb_build_object(
      r.kind || ':' || r.shape,
      jsonb_build_object(
        'worst_hands', COALESCE(r.worst_hands, '[]'::jsonb),
        'unintended_max_ms', r.unintended_max_ms
      )
    );
    INSERT INTO public.ca_hand_gap_watch_history AS h
           (window_end, window_minutes, kind, shape, graded, hands, gap_p50_ms, owed_p50_ms,
            unintended_p50_ms, unintended_p95_ms, unintended_p99_ms, over_budget, budget_ms,
            after_bust, after_bust_over_budget, after_bust_unintended_p95_ms,
            after_seat_move, after_seat_move_over_budget, after_seat_move_unintended_p95_ms,
            after_bust_and_seat_move_over_budget, neither_unintended_p95_ms)
    VALUES (v_end, c_minutes, r.kind, r.shape, r.graded, r.hands, r.gap_p50_ms, r.owed_p50_ms,
            r.unintended_p50_ms, r.unintended_p95_ms, r.unintended_p99_ms, r.over_budget, r.budget_ms,
            r.after_bust, r.after_bust_over_budget, r.after_bust_unintended_p95_ms,
            r.after_seat_move, r.after_seat_move_over_budget, r.after_seat_move_unintended_p95_ms,
            r.after_bust_and_seat_move_over_budget, r.neither_unintended_p95_ms)
    ON CONFLICT (window_end, kind, shape) DO NOTHING;
    IF FOUND THEN
      v_recorded := v_recorded + 1;
    END IF;
  END LOOP;

  SELECT h.engine_build INTO v_release_sha
    FROM public.hand_history h
   WHERE h.created_at > v_end - interval '15 minutes'
     AND h.created_at <= v_end
     AND h.engine_build ~ '^[0-9a-f]{40}$'
   ORDER BY h.created_at DESC
   LIMIT 1;

  -- Resolve (CLEAR): the shape's latest window with enough graded hands is back
  -- under the budget, or the shape has had no such window for 30 minutes.
  FOR res IN
    WITH done AS (
      UPDATE public.financial_alerts fa
         SET resolved = true, resolved_at = now(),
             context = COALESCE(fa.context, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
               'resolved_release_sha', v_release_sha,
               'releaseSha', COALESCE(v_release_sha, fa.context->>'releaseSha'),
               'engine_release', COALESCE(v_release_sha, fa.context->>'engine_release'))),
             resolution = CASE WHEN l.kind IS NULL
               THEN 'no graded windows with >= ' || c_min_n || ' hands for 30 minutes for '
                    || COALESCE(fa.context->>'kind', '?') || ' ' || COALESCE(fa.context->>'shape', '?')
               ELSE 'unintended p95 back within the ' || l.budget_ms || ' ms budget for ' || l.kind || ' ' || l.shape
             END
        FROM (SELECT DISTINCT ON (fa2.id) fa2.id, x.kind, x.shape, x.budget_ms, x.unintended_p95_ms
                FROM public.financial_alerts fa2
                LEFT JOIN public.ca_hand_gap_watch_history x
                  ON x.kind = fa2.context->>'kind' AND x.shape = fa2.context->>'shape'
                 AND x.graded AND x.hands >= c_min_n
                 AND x.window_end > v_end - c_quiet AND x.window_end <= v_end
               WHERE fa2.source = c_source AND NOT fa2.resolved
               ORDER BY fa2.id, x.window_end DESC NULLS LAST) l
       WHERE fa.id = l.id
         AND (l.kind IS NULL OR l.unintended_p95_ms <= l.budget_ms)
      RETURNING fa.id,
                COALESCE(fa.context->>'kind', l.kind, '?') AS kind,
                COALESCE(fa.context->>'shape', l.shape, '?') AS shape,
                l.unintended_p95_ms,
                COALESCE(l.budget_ms, (fa.context->>'budget_ms')::int, 250) AS budget_ms,
                (l.kind IS NULL) AS quiet_timeout)
    SELECT * FROM done
  LOOP
    v_resolved := v_resolved + 1;
  END LOOP;

  -- Open: sustained unintended delay lasting 15 minutes (3 consecutive 5-minute
  -- windows: v_end, v_prev1, v_prev2), each with >= 5 graded hands and p95 > budget.
  FOR r IN
    SELECT cur.*,
           prev1.unintended_p95_ms AS prev1_p95_ms, prev1.hands AS prev1_hands,
           prev2.unintended_p95_ms AS prev2_p95_ms, prev2.hands AS prev2_hands,
           prev1.over_budget AS prev1_over, prev1.after_bust_over_budget AS prev1_bust_over,
           prev1.after_seat_move_over_budget AS prev1_move_over,
           prev1.after_bust_and_seat_move_over_budget AS prev1_both_over,
           prev2.over_budget AS prev2_over, prev2.after_bust_over_budget AS prev2_bust_over,
           prev2.after_seat_move_over_budget AS prev2_move_over,
           prev2.after_bust_and_seat_move_over_budget AS prev2_both_over
      FROM public.ca_hand_gap_watch_history cur
      JOIN public.ca_hand_gap_watch_history prev1
        ON prev1.window_end = v_prev1 AND prev1.kind = cur.kind AND prev1.shape = cur.shape
      JOIN public.ca_hand_gap_watch_history prev2
        ON prev2.window_end = v_prev2 AND prev2.kind = cur.kind AND prev2.shape = cur.shape
     WHERE cur.window_end = v_end
       AND cur.graded   AND cur.hands   >= c_min_n AND cur.unintended_p95_ms   > cur.budget_ms
       AND prev1.graded AND prev1.hands >= c_min_n AND prev1.unintended_p95_ms > prev1.budget_ms
       AND prev2.graded AND prev2.hands >= c_min_n AND prev2.unintended_p95_ms > prev2.budget_ms
     ORDER BY cur.unintended_p95_ms DESC, cur.kind, cur.shape
  LOOP
    v_breaching := v_breaching + 1;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.financial_alerts fa
                           WHERE fa.source = c_source AND NOT fa.resolved
                             AND fa.context->>'kind' = r.kind AND fa.context->>'shape' = r.shape);

    v_split_windows := (r.after_bust_over_budget IS NOT NULL)::int
                     + (r.prev1_bust_over IS NOT NULL)::int + (r.prev2_bust_over IS NOT NULL)::int;
    v_over := CASE WHEN r.after_bust_over_budget IS NOT NULL THEN COALESCE(r.over_budget, 0) ELSE 0 END
            + CASE WHEN r.prev1_bust_over IS NOT NULL THEN COALESCE(r.prev1_over, 0) ELSE 0 END
            + CASE WHEN r.prev2_bust_over IS NOT NULL THEN COALESCE(r.prev2_over, 0) ELSE 0 END;
    v_bust := COALESCE(r.after_bust_over_budget, 0) + COALESCE(r.prev1_bust_over, 0) + COALESCE(r.prev2_bust_over, 0);
    v_move := COALESCE(r.after_seat_move_over_budget, 0) + COALESCE(r.prev1_move_over, 0) + COALESCE(r.prev2_move_over, 0);
    v_both := COALESCE(r.after_bust_and_seat_move_over_budget, 0) + COALESCE(r.prev1_both_over, 0) + COALESCE(r.prev2_both_over, 0);
    v_attr := CASE WHEN v_split_windows > 0 AND v_over > 0 THEN format(
      'Over budget in %s min: %s hands; %s%% after a bust, %s%% after a tournament seat move, %s%% both. Latest 5 min p95 %s after a bust, %s after neither.',
      v_split_windows * c_minutes, v_over,
      round(100.0 * v_bust / v_over)::int, round(100.0 * v_move / v_over)::int, round(100.0 * v_both / v_over)::int,
      COALESCE(CASE WHEN r.after_bust_unintended_p95_ms >= 0 THEN '+' ELSE '' END || r.after_bust_unintended_p95_ms || ' ms', 'n/a'),
      COALESCE(CASE WHEN r.neither_unintended_p95_ms >= 0 THEN '+' ELSE '' END || r.neither_unintended_p95_ms || ' ms', 'n/a'))
    END;

    -- Extract top offending table, tournament, and dominant slow engine phase.
    v_worst_entry := v_worst_by_key->(r.kind || ':' || r.shape);
    v_worst_hands := CASE
      WHEN jsonb_typeof(v_worst_entry->'worst_hands') = 'array' THEN v_worst_entry->'worst_hands'
      ELSE '[]'::jsonb
    END;
    v_unintended_max_ms := CASE
      WHEN (v_worst_entry->>'unintended_max_ms') ~ '^-?\d+$' THEN (v_worst_entry->>'unintended_max_ms')::int
      ELSE NULL
    END;
    v_top_hand_uuid := NULL;
    v_top_table_uuid := NULL;
    v_top_tournament_uuid := NULL;
    v_top_hand_created_at := NULL;
    v_top_table_id := NULL;
    v_top_table_name := NULL;
    v_top_tournament_id := NULL;
    v_top_tournament_name := NULL;
    v_top_phase := NULL;
    v_top_phase_ms := NULL;

    IF jsonb_array_length(v_worst_hands) > 0 THEN
      IF (v_worst_hands->0->>'table_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_top_table_uuid := (v_worst_hands->0->>'table_id')::uuid;
        v_top_table_id := v_top_table_uuid::text;
      END IF;
      IF (v_worst_hands->0->>'hand_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_top_hand_uuid := (v_worst_hands->0->>'hand_id')::uuid;
      END IF;
    END IF;

    IF v_top_hand_uuid IS NOT NULL THEN
      SELECT hh.tournament_id, hh.created_at
        INTO v_top_tournament_uuid, v_top_hand_created_at
        FROM public.hand_history hh
       WHERE hh.id = v_top_hand_uuid;
    END IF;

    IF v_top_table_uuid IS NOT NULL THEN
      SELECT NULLIF(btrim(tb.name), ''), COALESCE(v_top_tournament_uuid, tb.tournament_id)
        INTO v_top_table_name, v_top_tournament_uuid
        FROM public.tables tb
       WHERE tb.id = v_top_table_uuid;
    END IF;

    IF v_top_tournament_uuid IS NOT NULL THEN
      v_top_tournament_id := v_top_tournament_uuid::text;
      SELECT NULLIF(btrim(trn.name), '')
        INTO v_top_tournament_name
        FROM public.tournaments trn
       WHERE trn.id = v_top_tournament_uuid;
    END IF;

    -- 1) Prefer per-hand cadence.top_phase stamped on the successor hand on that table.
    IF v_top_table_uuid IS NOT NULL AND v_top_hand_created_at IS NOT NULL THEN
      SELECT NULLIF(btrim(nx.cadence->>'top_phase'), ''),
             CASE WHEN (nx.cadence->>'top_phase_ms') ~ '^\d+$' THEN (nx.cadence->>'top_phase_ms')::int END
        INTO v_top_phase, v_top_phase_ms
        FROM public.hand_history nx
       WHERE nx.table_id = v_top_table_uuid
         AND nx.created_at > v_top_hand_created_at
         AND nx.created_at <= v_end + interval '1 minute'
       ORDER BY nx.created_at ASC
       LIMIT 1;
    END IF;

    -- 2) Fallback to ClubArenaFleetNextHandGapPhaseSlow in operational_alert_events.
    IF v_top_phase IS NULL THEN
      SELECT NULLIF(btrim(COALESCE(e.payload->'alert'->'labels'->>'phase', e.payload->'labels'->>'phase')), '')
        INTO v_top_phase
        FROM public.operational_alert_events e
       WHERE e.source = 'alertmanager'
         AND e.alertname = 'ClubArenaFleetNextHandGapPhaseSlow'
         AND e.last_received_at >= v_prev2 - interval '5 minutes'
         AND e.last_received_at <= v_end + interval '1 minute'
         AND COALESCE(e.payload->'alert'->'labels'->>'mode', e.payload->'labels'->>'mode') = r.kind
       ORDER BY (e.status = 'firing') DESC, e.last_received_at DESC
       LIMIT 1;
    END IF;

    v_entity_suffix := concat_ws(' ',
      CASE
        WHEN v_top_tournament_name IS NOT NULL THEN format('Top tournament: %s.', v_top_tournament_name)
        WHEN v_top_table_name IS NOT NULL THEN format('Top table: %s.', v_top_table_name)
      END,
      CASE
        WHEN v_top_phase IS NOT NULL AND v_top_phase_ms IS NOT NULL
          THEN format('Slowest phase: %s (%s ms).', initcap(replace(v_top_phase, '_', ' ')), v_top_phase_ms)
        WHEN v_top_phase IS NOT NULL
          THEN format('Slowest phase: %s.', initcap(replace(v_top_phase, '_', ' ')))
      END
    );
    IF v_entity_suffix <> '' THEN
      v_attr := concat_ws(' ', NULLIF(v_attr, ''), v_entity_suffix);
    END IF;

    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', c_source,
            'Unintended delay between hands: for three consecutive 5-minute windows (15 minutes), the p95 of the gap between hands beyond the beats the hand is owed is over the engine budget. Something the engine waits on between hands is not an intended animation or pause.',
            jsonb_build_object(
              'kind', r.kind, 'shape', r.shape, 'window_end', r.window_end, 'window_minutes', r.window_minutes,
              'consecutive_windows', c_windows, 'sustained_minutes', c_windows * c_minutes,
              'hands', r.hands, 'gap_p50_ms', r.gap_p50_ms, 'owed_p50_ms', r.owed_p50_ms,
              'unintended_p50_ms', r.unintended_p50_ms, 'unintended_p95_ms', r.unintended_p95_ms,
              'unintended_p99_ms', r.unintended_p99_ms, 'over_budget', r.over_budget,
              'budget_ms', r.budget_ms,
              'previous_window_p95_ms', r.prev1_p95_ms, 'previous_window_hands', r.prev1_hands,
              'two_windows_ago_p95_ms', r.prev2_p95_ms, 'two_windows_ago_hands', r.prev2_hands,
              'grade', 'scripts/sql/hand-gap-unintended-delay.sql',
              'history', 'ca_hand_gap_watch_history')
            || jsonb_build_object(
              'attribution', v_attr,
              'attribution_minutes', v_split_windows * c_minutes,
              'over_budget_attributed', v_over,
              'over_budget_after_bust', v_bust,
              'over_budget_after_seat_move', v_move,
              'over_budget_after_bust_and_seat_move', v_both,
              'after_bust', r.after_bust,
              'after_bust_unintended_p95_ms', r.after_bust_unintended_p95_ms,
              'after_seat_move', r.after_seat_move,
              'after_seat_move_unintended_p95_ms', r.after_seat_move_unintended_p95_ms,
              'neither_unintended_p95_ms', r.neither_unintended_p95_ms)
            || jsonb_strip_nulls(jsonb_build_object(
              'table_id', v_top_table_id,
              'table_name', v_top_table_name,
              'tournament_id', v_top_tournament_id,
              'tournament_name', v_top_tournament_name,
              'top_phase', v_top_phase,
              'top_phase_ms', v_top_phase_ms,
              'unintended_max_ms', v_unintended_max_ms,
              'worst_hands', CASE WHEN jsonb_array_length(v_worst_hands) > 0 THEN v_worst_hands END,
              'releaseSha', v_release_sha,
              'engine_release', v_release_sha)))
    RETURNING id INTO v_alert_id;
    v_new := v_new + 1;

  END LOOP;

  DELETE FROM public.ca_hand_gap_watch_history WHERE window_end < v_end - c_keep;

  RETURN jsonb_build_object(
    'window_end', v_end, 'recorded', v_recorded, 'breaching', v_breaching,
    'opened', v_new, 'resolved', v_resolved,
    'paged_via', 'operational_alert_events',
    'checked_at', now());
END
$f$;

REVOKE ALL ON FUNCTION public.fn_ca_hand_gap_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_gap_watch(timestamptz) TO service_role;

-- @probe-for: public.fn_ca_hand_gap_watch
DO $probe_gap_watch$
DECLARE
  v_watch_res jsonb;
BEGIN
  v_watch_res := public.fn_ca_hand_gap_watch('2099-01-01 00:00:00+00'::timestamptz);
  IF v_watch_res->>'paged_via' <> 'operational_alert_events' THEN
    RAISE EXCEPTION 'fn_ca_hand_gap_watch probe returned unexpected payload: %', v_watch_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
END;
$probe_gap_watch$;

-- ---------------------------------------------------------------------------
-- 4. De-Collide sp_prune_hand_history_10m & Stagger :00 Maintenance Crons
-- ---------------------------------------------------------------------------
DO $stagger$
DECLARE
  v_pair record;
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('sp_prune_hand_history_10m', '1-51/10 * * * *'),
        ('promo-principal-product-expiry', '5,20,35,50 * * * *'),
        ('host-heartbeat-check', '2-57/5 * * * *'),
        ('cleanup-hole-cards', '23 */6 * * *'),
        ('home-view-log-prune', '11 3 * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active IS TRUE
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END;
$stagger$;

COMMIT;
