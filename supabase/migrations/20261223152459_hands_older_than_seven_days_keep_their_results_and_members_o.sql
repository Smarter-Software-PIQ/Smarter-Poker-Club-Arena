-- 20261223152459_hands_older_than_seven_days_keep_their_results_and_members_o.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The wall in the VIP document: hand history is free for the last 7 days; older
-- hands open for members, passes and the free week. Nothing decides that today.
-- The browser reads every hand it played in, at any age, through
-- hand_history_for_viewer, the ca_own_* readers and the table itself.
--
-- WHAT CLOSES: one column. For a hand older than 7 days, `actions` (the street
-- by street log a replay, a tracker export and a clip are built from) comes back
-- as a receipt, {"locked":"full_hand_history","settled":{...}}, when
-- fn_vip_entitlement says the caller does not have full_hand_history.
--
-- WHAT NEVER CLOSES, at any age, for anybody: the hand is still listed, with its
-- date, table, number, stakes, players, board, shown cards, winners, pots, rake
-- and jackpot fee. The browser works out each seat's net from the log, so the
-- receipt carries every seat's invested, returned and net instead, from the
-- settlement record in ca_hand_facts. A hand with a seat missing from that record
-- is not locked: money is never hidden.
--
-- DISPUTES: a hand the caller has flagged opens in full, and flagging works at
-- any age (fn_ca_flag_hand is unchanged). Operators read hands through their own
-- door, which is unchanged.
--
-- NOTHING IS DELETED. Retention is unchanged. A membership opens every old hand.
--
-- THE SIDE DOOR: authenticated and anon hold SELECT on hand_history itself, so a
-- browser could read `actions` from the table. The table grant becomes a grant on
-- every column but that one. No client reads it there (both repositories read,
-- 2026-12-23). A column added later is not readable by a browser until granted.
--
-- ALSO CLOSED: ca_own_hand_history_separated_by_club returned rows without
-- fn_ca_hand_for_viewer, so an anonymous table's hand carried the other seats'
-- real ids. It now reads the way ca_own_hand_history_by_club does.
--
-- UNKNOWN IS NOT A WALL: only an explicit false locks.
--
-- ORDER: ship the client that reads the receipt first. An older tab works
-- the net out from the log and would show a wrong figure on a locked hand.
--
-- COST: the standing is read once per query, and the receipt only for old hands
-- of a caller without the feature. Hands inside 7 days do no new work.
--
-- LOCKS: the view, briefly. MONEY: none moves.
-- ROLLBACK: a new migration with the four pre-image bodies and the table grant.
--
-- @replaces-md5: public.fn_ca_hand_for_viewer(hand_history)=5be877b3c42de4d613b890542fcab329
-- @replaces-md5: public.fn_hand_clip_request(uuid,text)=9aaad6f454bed9ba0be33e798acc4e90
-- @replaces-md5: public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)=d460ee5aaad761050f9a3074a04849d0
-- @live-proof: COALESCE(NOT has_column_privilege('authenticated', 'public.hand_history', 'actions', 'SELECT') AND NOT has_column_privilege('anon', 'public.hand_history', 'actions', 'SELECT') AND has_column_privilege('authenticated', 'public.hand_history', 'players', 'SELECT'), false)
-- @live-proof: pg_get_viewdef('public.hand_history_for_viewer'::regclass) LIKE '%fn_ca_hand_receipt%'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_hand_for_viewer(public.hand_history)'::regprocedure)) <> '5be877b3c42de4d613b890542fcab329' THEN
    RAISE EXCEPTION 'pre-image moved: public.fn_ca_hand_for_viewer(public.hand_history)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_hand_clip_request(uuid,text)'::regprocedure)) <> '9aaad6f454bed9ba0be33e798acc4e90' THEN
    RAISE EXCEPTION 'pre-image moved: public.fn_hand_clip_request(uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)'::regprocedure)) <> 'd460ee5aaad761050f9a3074a04849d0' THEN
    RAISE EXCEPTION 'pre-image moved: public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)';
  END IF;
END $preimage$;

DO $preimage$
BEGIN
  IF md5(pg_get_viewdef('public.hand_history_for_viewer'::regclass)) <> 'f131961909d1b094953de312034b3471' THEN
    RAISE EXCEPTION 'pre-image moved: public.hand_history_for_viewer';
  END IF;
END $preimage$;

-- The one decision, about the caller only: it takes no player id. Unknown is open.
CREATE FUNCTION public.fn_my_full_hand_history()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_included text;
BEGIN
  IF auth.uid() IS NULL OR public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;
  SELECT e.features ->> 'full_hand_history' INTO v_included
    FROM public.fn_vip_entitlement(auth.uid()) e;
  RETURN v_included IS DISTINCT FROM 'false';
END
$function$;
REVOKE ALL ON FUNCTION public.fn_my_full_hand_history() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_full_hand_history() TO authenticated, service_role;

-- What an old hand shows in place of its log: every seat's money. NULL means the
-- log has to stay open: the caller flagged the hand, a seat is missing from the
-- settlement record, or the caller neither played nor watched it.
CREATE FUNCTION public.fn_ca_hand_receipt(p_hand_id uuid, p_players jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER COST 1000
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_viewer  uuid := auth.uid();
  v_settled jsonb;
BEGIN
  IF v_viewer IS NULL OR p_hand_id IS NULL OR jsonb_typeof(p_players) IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM public.ca_hand_flags g
                 WHERE g.hand_id = p_hand_id AND g.flagged_by = v_viewer) THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_object_agg(f.user_id::text, jsonb_build_object(
           'invested', f.invested, 'returned', f.returned, 'net', f.net))
    INTO v_settled
    FROM public.ca_hand_facts f
   WHERE f.hand_id = p_hand_id
     AND f.invested IS NOT NULL AND f.returned IS NOT NULL AND f.net IS NOT NULL;
  IF v_settled IS NULL
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_players) e
                 WHERE (v_settled ? (e ->> 'userId')) IS NOT TRUE)
     OR NOT (v_settled ? v_viewer::text OR EXISTS (
          SELECT 1 FROM public.ca_observed_hands o
           WHERE o.hand_id = p_hand_id AND o.viewer_id = v_viewer)) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('locked', 'full_hand_history', 'settled', v_settled);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_hand_receipt(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_receipt(uuid, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_hand_for_viewer(h hand_history)
 RETURNS hand_history
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER COST 1000
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r public.hand_history := h;
BEGIN
  -- 20261223152459: past the free days the action log is a member feature. The
  -- results, with every seat's own money, are not.
  IF h.id IS NOT NULL AND h.created_at < now() - interval '7 days'
     AND NOT public.fn_my_full_hand_history() THEN
    h.actions := COALESCE(public.fn_ca_hand_receipt(h.id, h.players), h.actions);
    r := h;
  END IF;
  IF h.id IS NULL OR public.fn_caller_is_engine()
     OR NOT public.fn_ca_hand_is_anonymous(h.players, h.table_id) THEN
    RETURN h;
  END IF;
  r.players := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.players);
  r.actions := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.actions);
  r.winners := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners);
  r.winners_by_board := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners_by_board);
  r.hole_cards := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.hole_cards);
  r.showdown := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.showdown);
  r.pots := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.pots);
  r.rit_boards := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.rit_boards);
  r.bomb_pot := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.bomb_pot);
  r.kill_pot := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.kill_pot);
  r.board := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.board);
  r.daily_mission_events := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.daily_mission_events);
  r.cash_rake_policy := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cash_rake_policy);
  r.public_memory_domain := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.public_memory_domain);
  r.cadence := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cadence);
  r.winner_name := NULL;
  r.summary := NULL;
  RETURN r;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_hand_clip_request(p_hand_id uuid, p_style text DEFAULT 'felt-720p'::text)
 RETURNS hand_clip_jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_style text := lower(btrim(COALESCE(p_style, 'felt-720p')));
  v_job public.hand_clip_jobs;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'fn_hand_clip_request requires an authenticated user';
  END IF;

  IF p_hand_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'a hand id is required';
  END IF;

  IF v_style <> 'felt-720p' THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'unknown clip style';
  END IF;

  -- The hand must exist and the caller must be one of its players: the same
  -- predicate as hand_history_authenticated_select. A horse is a player.
  IF NOT EXISTS (
    SELECT 1
      FROM public.hand_history h
     WHERE h.id = p_hand_id
       AND h.players @> jsonb_build_array(jsonb_build_object('userId', v_uid::text))
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'the hand does not exist or the caller is not a player of it';
  END IF;

  -- 20261223152459: a clip plays the action log, so it opens with the log.
  IF EXISTS (
    SELECT 1 FROM public.hand_history h
     WHERE h.id = p_hand_id
       AND h.created_at < now() - interval '7 days'
       AND NOT public.fn_my_full_hand_history()
       AND public.fn_ca_hand_receipt(h.id, h.players) IS NOT NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'FULL_HAND_HISTORY_REQUIRED';
  END IF;

  -- One row per hand, author and style. A failed row is re-queued by this
  -- explicit request; a queued, rendering, ready or published row comes back
  -- unchanged.
  INSERT INTO public.hand_clip_jobs (hand_id, author_id, kind, style, auto_publish, requested_by)
  VALUES (p_hand_id, v_uid, 'user', v_style, false, v_uid)
  ON CONFLICT (hand_id, author_id, style) DO UPDATE SET
    state        = CASE WHEN hand_clip_jobs.state = 'failed' THEN 'queued' ELSE hand_clip_jobs.state END,
    error        = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.error END,
    video_url    = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.video_url END,
    poster_url   = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.poster_url END,
    duration_ms  = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.duration_ms END,
    width        = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.width END,
    height       = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.height END,
    frames       = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.frames END,
    render_ms    = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.render_ms END,
    claimed_at   = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.claimed_at END,
    rendered_at  = CASE WHEN hand_clip_jobs.state = 'failed' THEN NULL ELSE hand_clip_jobs.rendered_at END,
    requested_by = CASE WHEN hand_clip_jobs.state = 'failed' THEN v_uid ELSE hand_clip_jobs.requested_by END,
    updated_at   = CASE WHEN hand_clip_jobs.state = 'failed' THEN now() ELSE hand_clip_jobs.updated_at END
  RETURNING * INTO v_job;

  RETURN v_job;
END
$function$;

CREATE OR REPLACE FUNCTION public.ca_own_hand_history_separated_by_club(p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_game_mode text DEFAULT 'cash'::text)
 RETURNS TABLE(hand jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF p_game_mode IS NULL OR p_game_mode NOT IN ('cash','tournament') THEN
    RAISE EXCEPTION 'invalid stats game mode' USING ERRCODE='22023';
  END IF;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires authentication' USING ERRCODE='42501';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires a club' USING ERRCODE='22023';
  END IF;
  IF COALESCE((public.fn_poker_arena_context(p_club_id::text)->>'member')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'not authorized for hand-history club' USING ERRCODE='42501';
  END IF;

  RETURN QUERY
  SELECT jsonb_build_object(
      'id',h.id,
      'created_at',h.created_at,
      'started_at',h.started_at,
      'table_id',h.table_id,
      'tournament_id',h.tournament_id,
      'hand_number',h.hand_number,
      'pot_size',h.pot_size,
      'community_cards',h.community_cards,
      'community_cards2',h.community_cards2,
      'community_cards3',h.community_cards3,
      'rit_boards',h.rit_boards,
      'players',h.players,
      'actions',h.actions,
      'winners',h.winners,
      'winners_by_board',h.winners_by_board,
      'game_variant',h.game_variant,
      'small_blind',h.small_blind,
      'big_blind',h.big_blind,
      'rake_amount',h.rake_amount,
      'bbj_amount',h.bbj_amount,
      'button_seat',h.button_seat,
      -- This is the same participant-visible showdown-only field selected by
      -- the prior query; private folded cards remain only in own fact rows.
      'hole_cards',h.hole_cards,
      'showdown',h.showdown,
      'pots',h.pots,
      'bomb_pot',h.bomb_pot,
      'kill_pot',h.kill_pot
    ) AS hand
    -- 20261223152459: the page is chosen first, then each row is read through
    -- fn_ca_hand_for_viewer, as ca_own_hand_history_by_club already does.
    FROM (
      SELECT v.*
        FROM (
          SELECT hh AS row, hh.hand_number
            FROM public.hand_history hh
           WHERE (hh.tournament_id IS NULL)=(p_game_mode='cash')
             AND (p_table_id IS NULL OR hh.table_id=p_table_id)
             AND EXISTS (
               SELECT 1
                 FROM public.ca_hand_facts f
                WHERE f.hand_id=hh.id
                  AND f.user_id=v_user
                  AND f.club_id=p_club_id
             )
           ORDER BY hh.hand_number DESC
           LIMIT LEAST(GREATEST(COALESCE(p_limit,50),1),200)
          OFFSET LEAST(GREATEST(COALESCE(p_offset,0),0),1000000)
        ) p
        CROSS JOIN LATERAL public.fn_ca_hand_for_viewer(p.row) v
    ) h
   ORDER BY h.hand_number DESC;
END
$function$;

-- The access these already have, restated: signed-in players and the service role.
REVOKE ALL ON FUNCTION public.fn_ca_hand_for_viewer(public.hand_history) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_for_viewer(public.hand_history) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_hand_clip_request(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_hand_clip_request(uuid,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text) TO authenticated, service_role;

CREATE OR REPLACE VIEW public.hand_history_for_viewer
 WITH (security_barrier = true, security_invoker = false) AS
 SELECT id,
        CASE
            WHEN fn_ca_hand_is_anonymous(players, table_id) THEN NULL::text
            ELSE winner_name
        END AS winner_name,
    pot_size,
    created_at,
    table_id,
    tournament_id,
    hand_number,
    game_variant,
    small_blind,
    big_blind,
    rake_amount,
    community_cards,
    fn_ca_hand_json_for_viewer(id, players, table_id, winners) AS winners,
    fn_ca_hand_json_for_viewer(id, players, table_id, players) AS players,
    fn_ca_hand_json_for_viewer(id, players, table_id,
        CASE
            WHEN created_at < now() - interval '7 days' AND NOT ( SELECT fn_my_full_hand_history())
            THEN COALESCE(fn_ca_hand_receipt(id, players), actions)
            ELSE actions
        END) AS actions,
        CASE
            WHEN fn_ca_hand_is_anonymous(players, table_id) THEN NULL::text
            ELSE summary
        END AS summary,
    bbj_amount,
    source,
    hand_name,
    seed,
    version,
    started_at,
    ended_at,
    fn_ca_hand_json_for_viewer(id, players, table_id, hole_cards) AS hole_cards,
    fn_ca_hand_json_for_viewer(id, players, table_id, board) AS board,
    reported,
    reported_at,
    button_seat,
    has_human,
    community_cards2,
    fn_ca_hand_json_for_viewer(id, players, table_id, pots) AS pots,
    fn_ca_hand_json_for_viewer(id, players, table_id, showdown) AS showdown,
    fn_ca_hand_json_for_viewer(id, players, table_id, rit_boards) AS rit_boards,
    community_cards3,
    fn_ca_hand_json_for_viewer(id, players, table_id, bomb_pot) AS bomb_pot,
    fn_ca_hand_json_for_viewer(id, players, table_id, daily_mission_events) AS daily_mission_events,
    fn_ca_hand_json_for_viewer(id, players, table_id, winners_by_board) AS winners_by_board,
    fn_ca_hand_json_for_viewer(id, players, table_id, kill_pot) AS kill_pot,
    fn_ca_hand_json_for_viewer(id, players, table_id, cash_rake_policy) AS cash_rake_policy,
    horse_exploit_recorded,
    horse_exploit_dealt_count,
    fn_ca_hand_json_for_viewer(id, players, table_id, public_memory_domain) AS public_memory_domain,
    fn_ca_hand_json_for_viewer(id, players, table_id, cadence) AS cadence,
    engine_build
   FROM hand_history h
  WHERE auth.uid() IS NOT NULL AND players @> jsonb_build_array(jsonb_build_object('userId', (SELECT auth.uid())::text));

REVOKE SELECT ON public.hand_history FROM anon, authenticated;
GRANT SELECT (id, winner_name, pot_size, created_at, table_id, tournament_id, hand_number, game_variant, small_blind, big_blind, rake_amount, community_cards, winners, players, summary, bbj_amount, source, hand_name, seed, version, started_at, ended_at, hole_cards, board, reported, reported_at, button_seat, has_human, community_cards2, pots, showdown, rit_boards, community_cards3, bomb_pot, daily_mission_events, winners_by_board, kill_pot, cash_rake_policy, horse_exploit_recorded, horse_exploit_dealt_count, public_memory_domain, cadence, engine_build)
  ON public.hand_history TO anon, authenticated;

-- @probe-for: public.fn_my_full_hand_history
-- @probe-for: public.fn_ca_hand_receipt
-- @probe-for: public.fn_ca_hand_for_viewer
-- @probe-for: public.fn_hand_clip_request
-- @probe-for: public.ca_own_hand_history_separated_by_club
DO $probe$
DECLARE
  v_sub  text := gen_random_uuid()::text;
  v_hand public.hand_history;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  IF NOT public.fn_my_full_hand_history() THEN
    RAISE EXCEPTION 'an unknown player was shown a wall';
  END IF;
  IF public.fn_ca_hand_receipt(gen_random_uuid(), '[{"seat":1}]'::jsonb) IS NOT NULL THEN
    RAISE EXCEPTION 'a hand that was never dealt has money on it';
  END IF;
  SELECT v.* INTO v_hand FROM public.fn_ca_hand_for_viewer(NULL::public.hand_history) v;
  IF v_hand.id IS NOT NULL THEN
    RAISE EXCEPTION 'a hand that was never dealt was returned';
  END IF;
  BEGIN
    PERFORM public.fn_hand_clip_request(gen_random_uuid());
    RAISE EXCEPTION 'a clip of a hand that was never dealt was queued';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.ca_own_hand_history_separated_by_club(gen_random_uuid(), NULL, 1, 0, 'cash');
    RAISE EXCEPTION 'a stranger read a club archive';
  EXCEPTION WHEN insufficient_privilege OR invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
