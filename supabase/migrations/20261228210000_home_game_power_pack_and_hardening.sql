-- Home Games Power Pack: multi-season league archives & trophies, non-cash host chip ledger,
-- atomic player-to-player seat swaps, host-only reliability signals, mutual-regular trust counts,
-- k-anonymous local demand radar & source attribution, 1-tap roll-call reply, and admin launch telemetry.
-- Non-engine migration: touches zero Club Arena poker engine tables or functions.
-- 100% free ($0), zero rake, zero escrow, zero real-money movement.
-- @live-proof: to_regclass('public.commander_home_season_archives') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_trophies') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_chip_ledger') IS NOT NULL
-- @live-proof: to_regclass('public.commander_home_attribution_events') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_archive_season(uuid,text,date,date,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_chip_ledger(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_seat_swap(uuid,text,jsonb)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_member_reliability(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_mutual_regulars(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_local_demand_radar(uuid)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_roll_call_reply(uuid,text)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_admin_launch_telemetry(integer)') IS NOT NULL
-- @live-proof: to_regprocedure('public.hg_admin_merge_duplicate_group(uuid,uuid,uuid,text)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

-- 1. Multi-season league archives & permanent player trophy badges
CREATE TABLE IF NOT EXISTS public.commander_home_season_archives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  season_name text NOT NULL CHECK (char_length(trim(season_name)) BETWEEN 1 AND 80),
  first_day date NOT NULL,
  last_day date NOT NULL CHECK (last_day >= first_day),
  champion_user_id uuid,
  champion_name text,
  standings jsonb NOT NULL DEFAULT '[]'::jsonb,
  archived_by uuid NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_season_archives_group ON public.commander_home_season_archives (group_id, archived_at DESC);
ALTER TABLE public.commander_home_season_archives ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_season_archives FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_season_archives TO service_role;

CREATE TABLE IF NOT EXISTS public.commander_home_trophies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  badge_key text NOT NULL CHECK (badge_key IN ('season_champion', 'ironman_10', 'host_academy', 'founding_regular')),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 80),
  season_name text NOT NULL DEFAULT '',
  awarded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id, badge_key, season_name)
);
CREATE INDEX IF NOT EXISTS idx_home_trophies_user ON public.commander_home_trophies (user_id, awarded_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_trophies_group ON public.commander_home_trophies (group_id);
ALTER TABLE public.commander_home_trophies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_trophies FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_trophies TO service_role;

-- 2. Non-cash host chip & rebuy ledger (friendly chip-count reconciliation only)
CREATE TABLE IF NOT EXISTS public.commander_home_chip_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES public.commander_home_games(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  player_name text NOT NULL DEFAULT 'Player',
  starting_chips integer NOT NULL DEFAULT 0 CHECK (starting_chips BETWEEN 0 AND 10000000),
  rebuy_count integer NOT NULL DEFAULT 0 CHECK (rebuy_count BETWEEN 0 AND 50),
  rebuy_chips integer NOT NULL DEFAULT 0 CHECK (rebuy_chips BETWEEN 0 AND 10000000),
  final_chips integer NOT NULL DEFAULT 0 CHECK (final_chips BETWEEN 0 AND 20000000),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_home_chip_ledger_game ON public.commander_home_chip_ledger (game_id);
CREATE INDEX IF NOT EXISTS idx_home_chip_ledger_group ON public.commander_home_chip_ledger (group_id);
ALTER TABLE public.commander_home_chip_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.commander_home_chip_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_chip_ledger TO service_role;

-- 3. Privacy-safe first-party source-to-seat attribution
CREATE TABLE IF NOT EXISTS public.commander_home_attribution_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.commander_home_groups(id) ON DELETE CASCADE,
  game_id uuid REFERENCES public.commander_home_games(id) ON DELETE SET NULL,
  user_id uuid,
  source text NOT NULL CHECK (source IN ('pnm_directory', 'saved_search_alert', 'qr_poster', 'promo_flyer', 'invite_link', 'social_page', 'direct')),
  stage text NOT NULL CHECK (stage IN ('view', 'join', 'rsvp', 'checkin')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_home_attr_group_created ON public.commander_home_attribution_events (group_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_attr_game ON public.commander_home_attribution_events (game_id);
ALTER TABLE public.commander_home_attribution_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commander_home_attribution_events SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01);
REVOKE ALL ON TABLE public.commander_home_attribution_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.commander_home_attribution_events TO service_role;

-- Helper: verify caller is owner or approved admin co-host of a group
CREATE OR REPLACE FUNCTION smarter_private.hg_is_group_staff(p_group uuid, p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.commander_home_groups g
    WHERE g.id = p_group AND g.owner_id = p_uid
  ) OR EXISTS (
    SELECT 1 FROM public.commander_home_members m
    WHERE m.group_id = p_group
      AND m.user_id = p_uid
      AND m.role IN ('owner', 'admin')
      AND m.status = 'approved'
      AND m.banned_at IS NULL
  );
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_is_group_staff(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- RPC 1: Archive a completed season and award Champion trophy
CREATE OR REPLACE FUNCTION public.hg_archive_season(
  p_group uuid,
  p_season_name text,
  p_first_day date,
  p_last_day date,
  p_standings jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := trim(coalesce(p_season_name, ''));
  v_rows jsonb := CASE WHEN jsonb_typeof(p_standings) = 'array' THEN p_standings ELSE '[]'::jsonb END;
  v_top jsonb;
  v_champ_id uuid;
  v_champ_name text;
  v_archive_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT smarter_private.hg_is_group_staff(p_group, v_uid) THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN RAISE EXCEPTION 'INVALID_SEASON_NAME'; END IF;
  IF p_first_day IS NULL OR p_last_day IS NULL OR p_last_day < p_first_day THEN RAISE EXCEPTION 'INVALID_SEASON_DATES'; END IF;

  IF jsonb_array_length(v_rows) > 0 THEN
    v_top := v_rows->0;
    IF coalesce(v_top->>'user_id', '') ~* '^[0-9a-f-]{36}$' THEN
      v_champ_id := (v_top->>'user_id')::uuid;
    END IF;
    v_champ_name := left(trim(coalesce(v_top->>'name', v_top->>'person', '')), 80);
  END IF;

  INSERT INTO public.commander_home_season_archives (
    group_id, season_name, first_day, last_day, champion_user_id, champion_name, standings, archived_by
  )
  VALUES (p_group, v_name, p_first_day, p_last_day, v_champ_id, nullif(v_champ_name, ''), v_rows, v_uid)
  RETURNING id INTO v_archive_id;

  IF v_champ_id IS NOT NULL THEN
    INSERT INTO public.commander_home_trophies (group_id, user_id, badge_key, title, season_name)
    VALUES (p_group, v_champ_id, 'season_champion', v_name || ' Champion', v_name)
    ON CONFLICT (group_id, user_id, badge_key, season_name) DO NOTHING;
  END IF;

  INSERT INTO public.commander_home_audit_log (group_id, actor_id, target_type, target_id, action, metadata)
  VALUES (p_group, v_uid, 'season', v_archive_id, 'season.archived', jsonb_build_object('season_name', v_name));

  RETURN jsonb_build_object('ok', true, 'archive_id', v_archive_id, 'champion_user_id', v_champ_id);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_archive_season(uuid, text, date, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_archive_season(uuid, text, date, date, jsonb) TO authenticated, service_role;

-- RPC 2: List archived seasons & trophies for a group
CREATE OR REPLACE FUNCTION public.hg_list_season_history(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_allowed boolean;
  v_seasons jsonb;
  v_trophies jsonb;
BEGIN
  SELECT (
    NOT coalesce(g.is_private, true)
    OR g.owner_id = v_uid
    OR EXISTS (
      SELECT 1 FROM public.commander_home_members m
      WHERE m.group_id = g.id AND m.user_id = v_uid AND m.status = 'approved' AND m.banned_at IS NULL
    )
  ) INTO v_allowed
  FROM public.commander_home_groups g WHERE g.id = p_group;

  IF NOT coalesce(v_allowed, false) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'season_name', a.season_name,
    'first_day', a.first_day,
    'last_day', a.last_day,
    'champion_name', a.champion_name,
    'standings', a.standings,
    'archived_at', a.archived_at
  ) ORDER BY a.archived_at DESC), '[]'::jsonb)
  INTO v_seasons
  FROM (SELECT * FROM public.commander_home_season_archives WHERE group_id = p_group ORDER BY archived_at DESC LIMIT 20) a;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'badge_key', t.badge_key,
    'title', t.title,
    'season_name', t.season_name,
    'awarded_at', t.awarded_at
  ) ORDER BY t.awarded_at DESC), '[]'::jsonb)
  INTO v_trophies
  FROM (SELECT * FROM public.commander_home_trophies WHERE group_id = p_group ORDER BY awarded_at DESC LIMIT 50) t;

  RETURN jsonb_build_object('ok', true, 'seasons', v_seasons, 'trophies', v_trophies);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_list_season_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_list_season_history(uuid) TO authenticated, service_role;

-- RPC 3: List earned Home Games trophies for a player
CREATE OR REPLACE FUNCTION public.hg_player_trophies(p_user uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_target uuid := coalesce(p_user, auth.uid());
  v_rows jsonb;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF v_target IS NULL THEN RETURN jsonb_build_object('ok', true, 'trophies', '[]'::jsonb); END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'group_id', t.group_id,
    'group_name', g.name,
    'badge_key', t.badge_key,
    'title', t.title,
    'season_name', t.season_name,
    'awarded_at', t.awarded_at
  ) ORDER BY t.awarded_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM public.commander_home_trophies t
  JOIN public.commander_home_groups g ON g.id = t.group_id
  WHERE t.user_id = v_target;

  RETURN jsonb_build_object('ok', true, 'trophies', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_player_trophies(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_player_trophies(uuid) TO authenticated, service_role;

-- RPC 4: Non-cash host chip & rebuy ledger
CREATE OR REPLACE FUNCTION public.hg_chip_ledger(
  p_game uuid,
  p_action text DEFAULT 'read',
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_group uuid;
  v_host uuid;
  v_is_staff boolean;
  v_target uuid;
  v_start int;
  v_rebuy_n int;
  v_rebuy_c int;
  v_final int;
  v_name text;
  v_rows jsonb;
  v_total_in bigint;
  v_total_out bigint;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT e.group_id, e.host_id INTO v_group, v_host
  FROM public.commander_home_games e WHERE e.id = p_game;
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_NOT_FOUND'; END IF;

  v_is_staff := (v_uid = v_host) OR smarter_private.hg_is_group_staff(v_group, v_uid);

  IF p_action = 'upsert' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
    v_target := nullif(p_data->>'user_id', '')::uuid;
    IF v_target IS NULL THEN RAISE EXCEPTION 'INVALID_PLAYER'; END IF;
    v_start := greatest(0, least(10000000, coalesce((p_data->>'starting_chips')::int, 0)));
    v_rebuy_n := greatest(0, least(50, coalesce((p_data->>'rebuy_count')::int, 0)));
    v_rebuy_c := greatest(0, least(10000000, coalesce((p_data->>'rebuy_chips')::int, 0)));
    v_final := greatest(0, least(20000000, coalesce((p_data->>'final_chips')::int, 0)));
    v_name := left(coalesce(nullif(trim(p_data->>'player_name'), ''), 'Player'), 80);

    INSERT INTO public.commander_home_chip_ledger (
      game_id, group_id, user_id, player_name, starting_chips, rebuy_count, rebuy_chips, final_chips, updated_by, updated_at
    )
    VALUES (p_game, v_group, v_target, v_name, v_start, v_rebuy_n, v_rebuy_c, v_final, v_uid, now())
    ON CONFLICT (game_id, user_id) DO UPDATE SET
      player_name = EXCLUDED.player_name,
      starting_chips = EXCLUDED.starting_chips,
      rebuy_count = EXCLUDED.rebuy_count,
      rebuy_chips = EXCLUDED.rebuy_chips,
      final_chips = EXCLUDED.final_chips,
      updated_by = v_uid,
      updated_at = now();
  ELSIF p_action = 'remove' THEN
    IF NOT v_is_staff THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;
    v_target := nullif(p_data->>'user_id', '')::uuid;
    DELETE FROM public.commander_home_chip_ledger WHERE game_id = p_game AND user_id = v_target;
  ELSIF p_action <> 'read' THEN
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;

  IF NOT v_is_staff THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commander_home_members m
      WHERE m.group_id = v_group AND m.user_id = v_uid AND m.status = 'approved' AND m.banned_at IS NULL
    ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;

  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'user_id', l.user_id,
      'player_name', l.player_name,
      'starting_chips', l.starting_chips,
      'rebuy_count', l.rebuy_count,
      'rebuy_chips', l.rebuy_chips,
      'final_chips', l.final_chips,
      'net_chips', l.final_chips - (l.starting_chips + l.rebuy_chips),
      'updated_at', l.updated_at
    ) ORDER BY l.player_name), '[]'::jsonb),
    coalesce(sum(l.starting_chips::bigint + l.rebuy_chips::bigint), 0),
    coalesce(sum(l.final_chips::bigint), 0)
  INTO v_rows, v_total_in, v_total_out
  FROM public.commander_home_chip_ledger l
  WHERE l.game_id = p_game
    AND (v_is_staff OR l.user_id = v_uid);

  RETURN jsonb_build_object(
    'ok', true,
    'staff', v_is_staff,
    'entries', v_rows,
    'total_in', v_total_in,
    'total_out', v_total_out,
    'discrepancy', v_total_out - v_total_in
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_chip_ledger(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_chip_ledger(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 5: Atomic player-to-player seat swap using hg_exchange
CREATE OR REPLACE FUNCTION public.hg_seat_swap(
  p_game uuid,
  p_action text,
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_group uuid;
  v_mine record;
  v_theirs record;
  v_ex record;
  v_ex_id uuid;
  v_target_res uuid;
  v_list jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT group_id INTO v_group FROM public.commander_home_games WHERE id = p_game AND status IN ('scheduled', 'confirmed', 'in_progress');
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;

  IF p_action = 'list' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id,
      'initiator', x.initiator,
      'recipient', x.recipient,
      'old_seat', x.old_seat,
      'new_seat', x.new_seat,
      'state', x.state,
      'incoming', (r2.user_id = v_uid),
      'created_at', x.created_at
    ) ORDER BY x.created_at DESC), '[]'::jsonb)
    INTO v_list
    FROM public.hg_exchange x
    JOIN public.commander_home_seat_reservations r1 ON r1.id = x.initiator
    JOIN public.commander_home_seat_reservations r2 ON r2.id = x.recipient
    WHERE x.game_id = p_game AND x.state = 'pending'
      AND (r1.user_id = v_uid OR r2.user_id = v_uid);
    RETURN jsonb_build_object('ok', true, 'swaps', v_list);

  ELSIF p_action = 'request' THEN
    v_target_res := nullif(p_data->>'target_reservation', '')::uuid;
    SELECT id, table_id, seat_number, user_id INTO v_mine
    FROM public.commander_home_seat_reservations
    WHERE seat_event_id = p_game AND user_id = v_uid AND status IN ('reserved', 'seated') AND NOT coalesce(is_guest, false)
    LIMIT 1;
    IF v_mine.id IS NULL THEN RAISE EXCEPTION 'NO_ACTIVE_SEAT'; END IF;

    SELECT id, table_id, seat_number, user_id INTO v_theirs
    FROM public.commander_home_seat_reservations
    WHERE id = v_target_res AND seat_event_id = p_game AND status IN ('reserved', 'seated') AND NOT coalesce(is_guest, false);
    IF v_theirs.id IS NULL OR v_theirs.user_id = v_uid THEN RAISE EXCEPTION 'SWAP_TARGET_INVALID'; END IF;

    UPDATE public.hg_exchange SET state = 'cancelled'
    WHERE game_id = p_game AND state = 'pending' AND initiator = v_mine.id;

    INSERT INTO public.hg_exchange (game_id, initiator, recipient, old_table, new_table, old_seat, new_seat, state)
    VALUES (p_game, v_mine.id, v_theirs.id, v_mine.table_id, v_theirs.table_id, v_mine.seat_number, v_theirs.seat_number, 'pending')
    RETURNING id INTO v_ex_id;

    PERFORM public.fn_emit_home_notification(
      v_theirs.user_id, 'home_game_seat_swap', 'Seat Swap Request',
      'A Player Offered To Swap Seat ' || v_mine.seat_number || ' For Your Seat ' || v_theirs.seat_number || '.',
      '/hub/my-poker-nights', jsonb_build_object('game_id', p_game, 'swap_id', v_ex_id), 'high'
    );
    PERFORM smarter_private.hg_board_signal(v_group);
    RETURN jsonb_build_object('ok', true, 'swap_id', v_ex_id);

  ELSIF p_action = 'accept' THEN
    v_ex_id := nullif(p_data->>'swap_id', '')::uuid;
    SELECT * INTO v_ex FROM public.hg_exchange WHERE id = v_ex_id AND game_id = p_game AND state = 'pending' FOR UPDATE;
    IF v_ex.id IS NULL THEN RAISE EXCEPTION 'SWAP_CHANGED'; END IF;

    -- Lock both reservation rows in deterministic UUID order to avoid deadlocks
    PERFORM 1 FROM public.commander_home_seat_reservations
    WHERE id IN (v_ex.initiator, v_ex.recipient) ORDER BY id FOR UPDATE;

    SELECT id, table_id, seat_number, user_id, status INTO v_mine
    FROM public.commander_home_seat_reservations WHERE id = v_ex.initiator;
    SELECT id, table_id, seat_number, user_id, status INTO v_theirs
    FROM public.commander_home_seat_reservations WHERE id = v_ex.recipient;

    IF v_theirs.user_id <> v_uid THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF v_mine.status NOT IN ('reserved', 'seated') OR v_theirs.status NOT IN ('reserved', 'seated')
       OR v_mine.table_id <> v_ex.old_table OR v_mine.seat_number <> v_ex.old_seat
       OR v_theirs.table_id <> v_ex.new_table OR v_theirs.seat_number <> v_ex.new_seat THEN
      UPDATE public.hg_exchange SET state = 'expired' WHERE id = v_ex.id;
      RAISE EXCEPTION 'SWAP_CHANGED';
    END IF;

    -- Mark exchange moving while swapping so allocation trigger allows it
    UPDATE public.hg_exchange SET state = 'moving' WHERE id = v_ex.id;
    -- Use temporary negative seat to avoid unique (table_id, seat_number) collision during swap
    UPDATE public.commander_home_seat_reservations SET seat_number = -v_mine.seat_number WHERE id = v_mine.id;
    UPDATE public.commander_home_seat_reservations SET table_id = v_ex.old_table, seat_number = v_ex.old_seat WHERE id = v_theirs.id;
    UPDATE public.commander_home_seat_reservations SET table_id = v_ex.new_table, seat_number = v_ex.new_seat WHERE id = v_mine.id;
    UPDATE public.commander_home_rsvps SET seat_number = v_ex.new_seat WHERE game_id = p_game AND user_id = v_mine.user_id;
    UPDATE public.commander_home_rsvps SET seat_number = v_ex.old_seat WHERE game_id = p_game AND user_id = v_theirs.user_id;
    UPDATE public.hg_exchange SET state = 'accepted' WHERE id = v_ex.id;

    PERFORM smarter_private.hg_board_signal(v_group);
    RETURN jsonb_build_object('ok', true, 'swapped', true);

  ELSIF p_action IN ('decline', 'cancel') THEN
    v_ex_id := nullif(p_data->>'swap_id', '')::uuid;
    UPDATE public.hg_exchange x SET state = CASE WHEN p_action = 'decline' THEN 'declined' ELSE 'cancelled' END
    FROM public.commander_home_seat_reservations r1, public.commander_home_seat_reservations r2
    WHERE x.id = v_ex_id AND x.game_id = p_game AND x.state = 'pending'
      AND r1.id = x.initiator AND r2.id = x.recipient
      AND (r1.user_id = v_uid OR r2.user_id = v_uid);
    PERFORM smarter_private.hg_board_signal(v_group);
    RETURN jsonb_build_object('ok', true);
  ELSE
    RAISE EXCEPTION 'UNKNOWN_ACTION';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hg_seat_swap(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_seat_swap(uuid, text, jsonb) TO authenticated, service_role;

-- RPC 6: Host-only member attendance reliability signal (never exposed to ordinary members)
CREATE OR REPLACE FUNCTION public.hg_member_reliability(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT smarter_private.hg_is_group_staff(p_group, v_uid) THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'user_id', s.user_id,
    'confirmed', s.confirmed_count,
    'attended', s.attended_count,
    'no_shows', s.no_show_count,
    'reliability_pct', CASE WHEN s.confirmed_count > 0 THEN round((s.attended_count::numeric / s.confirmed_count::numeric) * 100)::int ELSE NULL END
  )), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      r.user_id,
      count(*) FILTER (WHERE r.response = 'yes' AND coalesce(r.is_confirmed, true)) AS confirmed_count,
      count(*) FILTER (WHERE r.checked_in_at IS NOT NULL) AS attended_count,
      count(*) FILTER (WHERE r.response = 'yes' AND coalesce(r.is_confirmed, true) AND r.checked_in_at IS NULL AND g.status = 'completed') AS no_show_count
    FROM public.commander_home_rsvps r
    JOIN public.commander_home_games g ON g.id = r.game_id
    WHERE g.group_id = p_group
      AND g.status IN ('completed', 'in_progress')
    GROUP BY r.user_id
  ) s;

  RETURN jsonb_build_object('ok', true, 'members', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_member_reliability(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_member_reliability(uuid) TO authenticated, service_role;

-- RPC 7: Mutual-connection regular count for public home-game profile (count only, zero PII)
CREATE OR REPLACE FUNCTION public.hg_mutual_regulars(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_public boolean;
  v_count int;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', true, 'mutual_count', 0); END IF;
  SELECT NOT coalesce(is_private, true) AND coalesce(is_active, true) INTO v_public
  FROM public.commander_home_groups WHERE id = p_group;
  IF NOT coalesce(v_public, false) THEN RETURN jsonb_build_object('ok', true, 'mutual_count', 0); END IF;

  SELECT count(DISTINCT target_m.user_id)::int INTO v_count
  FROM public.commander_home_members target_m
  JOIN public.commander_home_members shared_m
    ON shared_m.user_id = target_m.user_id
   AND shared_m.group_id <> p_group
   AND shared_m.status = 'approved'
   AND shared_m.banned_at IS NULL
  JOIN public.commander_home_members my_m
    ON my_m.group_id = shared_m.group_id
   AND my_m.user_id = v_uid
   AND my_m.status = 'approved'
   AND my_m.banned_at IS NULL
  WHERE target_m.group_id = p_group
    AND target_m.user_id <> v_uid
    AND target_m.status = 'approved'
    AND target_m.banned_at IS NULL;

  RETURN jsonb_build_object('ok', true, 'mutual_count', coalesce(v_count, 0));
END;
$$;
REVOKE ALL ON FUNCTION public.hg_mutual_regulars(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_mutual_regulars(uuid) TO authenticated, service_role;

-- RPC 8: First-party source-to-seat attribution recorder
CREATE OR REPLACE FUNCTION public.hg_record_attribution(
  p_group uuid,
  p_source text,
  p_stage text,
  p_game uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF p_source NOT IN ('pnm_directory', 'saved_search_alert', 'qr_poster', 'promo_flyer', 'invite_link', 'social_page', 'direct') THEN
    RAISE EXCEPTION 'INVALID_SOURCE';
  END IF;
  IF p_stage NOT IN ('view', 'join', 'rsvp', 'checkin') THEN
    RAISE EXCEPTION 'INVALID_STAGE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_group) THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND';
  END IF;

  INSERT INTO public.commander_home_attribution_events (group_id, game_id, user_id, source, stage)
  VALUES (p_group, p_game, v_uid, p_source, p_stage);

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_record_attribution(uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_record_attribution(uuid, text, text, uuid) TO authenticated, service_role;

-- RPC 9: Local Area Player Demand Radar (k >= 3 k-anonymity floor) + 90-day attribution funnel
CREATE OR REPLACE FUNCTION public.hg_local_demand_radar(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_state text;
  v_city text;
  v_demand jsonb := '[]'::jsonb;
  v_funnel jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT smarter_private.hg_is_group_staff(p_group, v_uid) THEN RAISE EXCEPTION 'HOST_ONLY'; END IF;

  SELECT state, city INTO v_state, v_city FROM public.commander_home_groups WHERE id = p_group;

  IF to_regclass('public.hg_saved_searches') IS NOT NULL AND v_state IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'game_type', b.game_type,
        'interested_players', b.cnt
      ) ORDER BY b.cnt DESC), '[]'::jsonb)
      FROM (
        SELECT coalesce(nullif(lower(trim(value->>'game_type')), ''), 'any') AS game_type,
               count(DISTINCT user_id)::int AS cnt
        FROM public.hg_saved_searches
        WHERE alerts = true
          AND upper(coalesce(value->>'state', '')) = upper($1)
        GROUP BY 1
        HAVING count(DISTINCT user_id) >= 3
      ) b
    $q$ INTO v_demand USING v_state;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'source', f.source,
    'views', f.views,
    'joins', f.joins,
    'rsvps', f.rsvps,
    'checkins', f.checkins
  ) ORDER BY f.checkins DESC, f.rsvps DESC, f.views DESC), '[]'::jsonb)
  INTO v_funnel
  FROM (
    SELECT
      source,
      count(*) FILTER (WHERE stage = 'view')::int AS views,
      count(*) FILTER (WHERE stage = 'join')::int AS joins,
      count(*) FILTER (WHERE stage = 'rsvp')::int AS rsvps,
      count(*) FILTER (WHERE stage = 'checkin')::int AS checkins
    FROM public.commander_home_attribution_events
    WHERE group_id = p_group AND created_at >= now() - interval '90 days'
    GROUP BY source
  ) f;

  RETURN jsonb_build_object(
    'ok', true,
    'state', v_state,
    'city', v_city,
    'k_threshold', 3,
    'demand', coalesce(v_demand, '[]'::jsonb),
    'attribution', coalesce(v_funnel, '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_local_demand_radar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_local_demand_radar(uuid) TO authenticated, service_role;

-- RPC 10: 1-tap Pre-Game Roll Call Reply ('still_coming' or 'release_seat')
CREATE OR REPLACE FUNCTION public.hg_roll_call_reply(p_game uuid, p_decision text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_group uuid;
  v_res_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF p_decision NOT IN ('still_coming', 'release_seat') THEN RAISE EXCEPTION 'INVALID_DECISION'; END IF;

  SELECT group_id INTO v_group FROM public.commander_home_games
  WHERE id = p_game AND status IN ('scheduled', 'confirmed');
  IF v_group IS NULL THEN RAISE EXCEPTION 'GAME_UNAVAILABLE'; END IF;

  SELECT id INTO v_res_id FROM public.commander_home_seat_reservations
  WHERE seat_event_id = p_game AND user_id = v_uid AND status = 'reserved' AND NOT coalesce(is_guest, false)
  LIMIT 1;

  IF p_decision = 'still_coming' THEN
    UPDATE public.commander_home_rsvps SET is_confirmed = true WHERE game_id = p_game AND user_id = v_uid AND response = 'yes';
    IF v_res_id IS NOT NULL THEN
      INSERT INTO public.hg_ticket (reservation, confirmed) VALUES (v_res_id, now())
      ON CONFLICT (reservation) DO UPDATE SET confirmed = now();
    END IF;
    PERFORM smarter_private.hg_board_signal(v_group);
    RETURN jsonb_build_object('ok', true, 'decision', 'still_coming');
  ELSE
    UPDATE public.commander_home_rsvps SET response = 'no', seat_number = NULL WHERE game_id = p_game AND user_id = v_uid;
    UPDATE public.commander_home_seat_reservations SET status = 'released', released_at = now()
    WHERE seat_event_id = p_game AND user_id = v_uid AND status = 'reserved';
    PERFORM public.hg_refresh_offers(p_game);
    PERFORM smarter_private.hg_board_signal(v_group);
    RETURN jsonb_build_object('ok', true, 'decision', 'release_seat', 'released', true);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.hg_roll_call_reply(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hg_roll_call_reply(uuid, text) TO authenticated, service_role;

-- RPC 11: Admin Launch-Week Funnel & Health Telemetry (service_role only)
CREATE OR REPLACE FUNCTION public.hg_admin_launch_telemetry(p_days int DEFAULT 14)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_days int := greatest(1, least(90, coalesce(p_days, 14)));
  v_since timestamptz := now() - make_interval(days => v_days);
  v_groups_created int;
  v_active_public int;
  v_games_published int;
  v_rsvps_confirmed int;
  v_checkins int;
  v_settings_edits int;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'SERVICE_ROLE_ONLY'; END IF;

  SELECT count(*)::int INTO v_groups_created FROM public.commander_home_groups WHERE created_at >= v_since;
  SELECT count(*)::int INTO v_active_public FROM public.commander_home_groups WHERE coalesce(is_active, true) AND NOT coalesce(is_private, true);
  SELECT count(*)::int INTO v_games_published FROM public.commander_home_games WHERE status <> 'cancelled' AND scheduled_date >= (now() - make_interval(days => v_days))::date;
  SELECT
    count(*) FILTER (WHERE r.response = 'yes' AND coalesce(r.is_confirmed, true))::int,
    count(*) FILTER (WHERE r.checked_in_at IS NOT NULL)::int
  INTO v_rsvps_confirmed, v_checkins
  FROM public.commander_home_rsvps r
  JOIN public.commander_home_games g ON g.id = r.game_id
  WHERE g.scheduled_date >= (now() - make_interval(days => v_days))::date;
  SELECT count(*)::int INTO v_settings_edits FROM public.commander_home_audit_log WHERE action = 'group.settings_changed' AND created_at >= v_since;

  RETURN jsonb_build_object(
    'ok', true,
    'window_days', v_days,
    'groups_created', v_groups_created,
    'active_public_groups', v_active_public,
    'games_published', v_games_published,
    'rsvps_confirmed', v_rsvps_confirmed,
    'checkins_completed', v_checkins,
    'checkin_rate_pct', CASE WHEN v_rsvps_confirmed > 0 THEN round((v_checkins::numeric / v_rsvps_confirmed::numeric) * 100)::int ELSE NULL END,
    'settings_edits', v_settings_edits
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hg_admin_launch_telemetry(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_admin_launch_telemetry(int) TO service_role;

-- RPC 12: Audited Admin Duplicate-Group Merge (service_role only)
CREATE OR REPLACE FUNCTION public.hg_admin_merge_duplicate_group(
  p_source_group uuid,
  p_target_group uuid,
  p_staff uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_reason text := trim(coalesce(p_reason, ''));
  v_moved int := 0;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'SERVICE_ROLE_ONLY'; END IF;
  IF p_source_group IS NULL OR p_target_group IS NULL OR p_source_group = p_target_group THEN RAISE EXCEPTION 'INVALID_GROUP_PAIR'; END IF;
  IF char_length(v_reason) < 5 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_source_group)
     OR NOT EXISTS (SELECT 1 FROM public.commander_home_groups WHERE id = p_target_group) THEN
    RAISE EXCEPTION 'GROUP_NOT_FOUND';
  END IF;

  INSERT INTO public.commander_home_members (group_id, user_id, role, status, display_name, joined_at)
  SELECT p_target_group, m.user_id, 'member', m.status, m.display_name, m.joined_at
  FROM public.commander_home_members m
  WHERE m.group_id = p_source_group
    AND m.status = 'approved'
    AND m.banned_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.commander_home_members t
      WHERE t.group_id = p_target_group AND t.user_id = m.user_id
    );
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  UPDATE public.commander_home_groups SET is_active = false, updated_at = now() WHERE id = p_source_group;

  INSERT INTO public.commander_home_audit_log (group_id, actor_id, target_type, target_id, action, metadata)
  VALUES (
    p_target_group, p_staff, 'group', p_source_group, 'group.duplicate_merged',
    jsonb_build_object('source_group_id', p_source_group, 'members_moved', v_moved, 'reason', v_reason)
  );

  RETURN jsonb_build_object('ok', true, 'archived_source', p_source_group, 'target_group', p_target_group, 'members_moved', v_moved);
END;
$$;
REVOKE ALL ON FUNCTION public.hg_admin_merge_duplicate_group(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_admin_merge_duplicate_group(uuid, uuid, uuid, text) TO service_role;

-- @probe-for: public.hg_archive_season
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_archive_season('00000000-0000-0000-0000-000000000000'::uuid, 'Probe Season', CURRENT_DATE, CURRENT_DATE, '[]'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'HOST_ONLY') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_list_season_history
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_list_season_history('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FORBIDDEN' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_player_trophies
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_player_trophies('00000000-0000-0000-0000-000000000000'::uuid);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'UNAUTHORIZED' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_chip_ledger
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_chip_ledger('00000000-0000-0000-0000-000000000000'::uuid, 'read', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_seat_swap
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_seat_swap('00000000-0000-0000-0000-000000000000'::uuid, 'list', '{}'::jsonb);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_UNAVAILABLE') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_member_reliability
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_member_reliability('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'HOST_ONLY') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_mutual_regulars
DO $probe$
BEGIN
  PERFORM public.hg_mutual_regulars('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_record_attribution
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_record_attribution('00000000-0000-0000-0000-000000000000'::uuid, 'direct', 'view', NULL);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'GROUP_NOT_FOUND' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_local_demand_radar
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_local_demand_radar('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'HOST_ONLY') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_roll_call_reply
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_roll_call_reply('00000000-0000-0000-0000-000000000000'::uuid, 'still_coming');
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('UNAUTHORIZED', 'GAME_UNAVAILABLE') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_admin_launch_telemetry
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_admin_launch_telemetry(14);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'SERVICE_ROLE_ONLY' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.hg_admin_merge_duplicate_group
DO $probe$
BEGIN
  BEGIN
    PERFORM public.hg_admin_merge_duplicate_group('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000002'::uuid, 'probe reason');
    RAISE EXCEPTION 'probe unexpectedly succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT IN ('SERVICE_ROLE_ONLY', 'GROUP_NOT_FOUND') THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
