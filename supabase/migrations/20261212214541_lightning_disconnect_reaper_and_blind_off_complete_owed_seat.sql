-- 20261212214541_lightning_disconnect_reaper_and_blind_off_complete_owed_seat.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (2026-12-12, solrac719 stranded Lightning seat):
--
--   1. fn_lightning_reap_expired_disconnects: previously called
--      fn_lightning_hands_owed(s.id, s.stop_requested_at IS NULL OR coalesce(s.rg_refused, false)),
--      ignoring owed Hit-and-Run hands whenever hr_blind_off was still false.
--      - For an expired disconnect owing hands (solrac719 on 2026-12-12), it
--        closed the pool session ('disconnect_expired') instead of entering
--        blind-off and letting the pool deal out the owed hands.
--      - For a responsible-gaming-excluded player owing unconfirmed hands, it
--        closed the pool session without calling fn_lightning_blind_off_waive,
--        leaving the anchor seat locked behind an unplayable obligation.
--      Now checks fn_lightning_hands_owed(s.id, false): an expired disconnect
--      owing hands transitions cash_player_session.hr_blind_off = true (when
--      not platform-frozen) and ensures an open pool slot so the matcher deals
--      the blind-off immediately; a non-expired stop_requested_at still only
--      clears stop_requested_at so a live player keeps their Stay/Leave choice;
--      an RG-excluded player always waives owed hands on the record before
--      exiting.
--
--   2. fn_lightning_blind_off_waive: previously required cs.hr_blind_off = true,
--      refusing to waive an RG-excluded player's unconfirmed owed hands. Now
--      permits p_reason = 'rg_limit' to waive an unconfirmed obligation too.
--
--   3. fn_cash_session_set_blind_off: when turning blind-off ON at a Lightning
--      anchor whose table_seats row is sitting out (and not leave_pending),
--      acquires tables FOR NO KEY UPDATE before table_seats FOR UPDATE
--      (canonical 20261123024034 lock order so zz_note_human_seat_seen never
--      deadlocks), clears is_sitting_out = false and status = 'active', and
--      re-enters the pool via fn_lightning_pool_enter so a sat-out eviction
--      that owes Hit-and-Run hands is dealable instead of deadlocking on
--      SITTING_OUT.
--
--   4. fn_lightning_request_room_departure: acquires tables FOR NO KEY UPDATE
--      before table_seats FOR UPDATE (same canonical lock order as
--      fn_cash_seat_sitout and fn_cash_session_set_blind_off), and treats an
--      already-confirmed hr_blind_off = true row on the open cash session as
--      idempotently confirmed (e.g. when the disconnect reaper already flipped
--      hr_blind_off = true before a reconnecting client confirms Leave).
--
-- No existing seat or money row is modified by installation. Single bounded
-- transaction (1s lock_timeout, 5s statement_timeout). Zero horse branches.
-- @live-proof: (md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure)) = '9a4f520e526e798228b67e504071107b' AND md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure)) = 'f2093cab9c8d670f0235db6795b3d43c' AND md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure)) = '4b3dca348ecb107fedb9f135b1930d23' AND md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure)) = 'a9b2dff015562f77a0cc470427b032f3')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM 'b67cfe644e7b263135dadc90d37e2d03' THEN
    RAISE EXCEPTION 'LIGHTNING_EVICTION_PREIMAGE_DRIFTED: fn_lightning_reap_expired_disconnects';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM 'f9a7f27112b3ff85eb4ed9e390184e1f' THEN
    RAISE EXCEPTION 'LIGHTNING_EVICTION_PREIMAGE_DRIFTED: fn_lightning_blind_off_waive';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM 'b77ea955a7a7051e8dc66bcfc21412ea' THEN
    RAISE EXCEPTION 'LIGHTNING_EVICTION_PREIMAGE_DRIFTED: fn_cash_session_set_blind_off';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '0922d5637131d513b9699a40ab60e68d' THEN
    RAISE EXCEPTION 'LIGHTNING_EVICTION_PREIMAGE_DRIFTED: fn_lightning_request_room_departure';
  END IF;
END $pre_images$;

CREATE OR REPLACE FUNCTION public.fn_lightning_blind_off_waive(
  p_player_id uuid,
  p_table_id uuid,
  p_cluster_id uuid,
  p_reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE w record; v_epoch integer;
BEGIN
  IF (public.fn_cash_leave_check(p_player_id, p_table_id) ->> 'hands_remaining')::integer
       IS NOT DISTINCT FROM 0 THEN
    RETURN false;
  END IF;
  UPDATE public.cash_player_session cs
     SET hr_completed = true,
         hr_big_win_played = greatest(cs.hr_big_win_played, cs.hr_big_win_required)
   WHERE cs.player_id = p_player_id AND cs.scope_type = 'table' AND cs.scope_id = p_table_id
     AND cs.closed_at IS NULL
     AND (cs.hr_blind_off
          OR (p_reason = 'rg_limit'
              AND (public.fn_rg_require_not_excluded(p_player_id) ->> 'ok')::boolean IS DISTINCT FROM true))
     AND (NOT cs.hr_completed OR cs.hr_big_win_required > cs.hr_big_win_played)
  RETURNING cs.id, cs.hr_hands_required, cs.hr_hands_played, cs.hr_big_win_required INTO w;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT cg.cluster_epoch INTO v_epoch FROM public.cash_games cg WHERE cg.id = p_cluster_id;
  INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
  VALUES (p_cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
    'cluster_id', p_cluster_id, 'player_id', p_player_id, 'cash_player_session_id', w.id,
    'hands_required', w.hr_hands_required, 'hands_played', w.hr_hands_played,
    'big_win_hands_required', w.hr_big_win_required,
    'reason', p_reason, 'at', clock_timestamp()), coalesce(v_epoch, 0));
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_reap_expired_disconnects(
  p_cluster_id uuid DEFAULT NULL::uuid,
  p_now timestamp with time zone DEFAULT clock_timestamp(),
  p_limit integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s                    record;
  v_exited             integer := 0;
  v_rows               jsonb := '[]'::jsonb;
  v_skipped            jsonb := '[]'::jsonb;
  v_errors             jsonb := '[]'::jsonb;
  v_expired            jsonb;
  v_seat               record;
  v_stack              numeric;
  v_owed               integer;
  v_disconnect_expired boolean;
  v_sqlstate           text;
  v_message            text;
  c                    record;
BEGIN
  -- NEVER REAP BY A CLOCK THAT HAS NOT ARRIVED (the formation reaper's rule):
  -- a future p_now would expire a disconnect that has not yet stood its time.
  p_now := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());

  -- CANONICAL MULTI-ROW LOCK ORDER (20261123024428, 20261212214541):
  -- The inner subquery locks up to p_limit rows in disconnect-time fairness
  -- order (FOR UPDATE OF ps SKIP LOCKED) so ALL lightning_pool_session locks
  -- are held before ANY cash_player_session update; the outer ORDER BY
  -- batch.player_id, batch.id then delivers the already-locked batch in
  -- ascending player_id order so multi-row cash_player_session updates match
  -- fn_cash_session_evaluate's lock order and cannot deadlock (40P01).
  FOR s IN
    SELECT *
      FROM (
        SELECT ps.id, ps.cluster_id, ps.cluster_epoch, ps.player_id, ps.anchor_seat_id,
               ps.cash_player_session_id,
               ps.disconnected_at, ps.stop_requested_at, cfg.timeout_ms, rg.refused AS rg_refused
          FROM public.lightning_pool_session ps
          JOIN LATERAL (SELECT (public.fn_lightning_config(ps.cluster_id) ->> 'disconnect_timeout_ms')::integer
                          AS timeout_ms) cfg ON true
          -- LIGHTNING PHASE 12 (20261009143757): RESPONSIBLE GAMING ENDS THE
          -- SESSION, NOT ONLY THE NEXT DEAL. The SAME helper every Lightning door
          -- consults (fn_rg_require_not_excluded: self-exclusion, cooling-off);
          -- the EXISTS on its own primary key only spares the call for a player
          -- with no limits row, whom the helper answers ok by construction.
          JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl
                                        WHERE rgl.user_id = ps.player_id)
                               AND (public.fn_rg_require_not_excluded(ps.player_id) ->> 'ok')::boolean IS DISTINCT FROM true
                          AS refused) rg ON true
         WHERE ps.exited_at IS NULL
           AND (p_cluster_id IS NULL OR ps.cluster_id = p_cluster_id)
           -- LIGHTNING PHASE 9 REMEDIATION (20261008142857), FINDING 6: A FROZEN
           -- CLUSTER IS EVIDENCE. cluster_mode 'frozen'
           -- (fn_lightning_settlement_freeze) marks a Cluster under forensic
           -- investigation, and its pool-session rows are not mutated here: not
           -- a timed-out disconnect, and not a standing Stop Playing request
           -- either - an idle stopper waits out the freeze (consistency beats
           -- speed). fn_cash_cluster_unfreeze owns the frozen Cluster's recovery
           -- and exits its sessions itself ('cluster_unfrozen'); a Cluster
           -- thawed any other way is reaped on the next pass. The formation
           -- reaper's "recovery during the break" doctrine covers buried
           -- instances, never session exits.
           AND NOT EXISTS (SELECT 1 FROM public.cash_games fz
                            WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen')
           -- LIGHTNING PHASE 10 (20261008111425): the worklist is a disconnect
           -- past its timeout OR a standing Stop Playing request, which owes
           -- nobody a timeout - it exits the moment the hand lets go.
           AND ((ps.disconnected_at IS NOT NULL
                 AND ps.disconnected_at + make_interval(secs => cfg.timeout_ms / 1000.0) <= p_now)
                OR ps.stop_requested_at IS NOT NULL
                -- LIGHTNING PHASE 12: a player responsible gaming refuses is
                -- finished like a stopper, the moment the hand lets go.
                OR rg.refused)
         ORDER BY coalesce(LEAST(coalesce(ps.disconnected_at, ps.stop_requested_at),
                                 coalesce(ps.stop_requested_at, ps.disconnected_at)), ps.entered_at), ps.id
         -- FINDING 3 (20261008142857): an upper clamp too - one pass can never
         -- lock more than 2000 sessions however large p_limit comes in.
         LIMIT LEAST(GREATEST(1, coalesce(p_limit, 200)), 2000)
           FOR UPDATE OF ps SKIP LOCKED
      ) batch
     ORDER BY batch.player_id, batch.id
  LOOP
    BEGIN
      -- RELEASE NOTHING IN-HAND. A player in a live hand - or holding any
      -- live reservation on the way into one - is never expired here: the
      -- hand's own clock, fold rules and settlement own them, and the
      -- formation reaper owns a reservation nothing vouches for. The next
      -- pass expires them once the hand lets go.
      IF public.fn_lightning_player_live_hand(s.player_id, s.cluster_id) IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.lightning_reservation r
                     WHERE r.cluster_id = s.cluster_id AND r.player_id = s.player_id
                       AND r.state IN ('pending', 'committed')) THEN
        v_skipped := v_skipped || jsonb_build_object(
          'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
          'reason', 'in_hand_or_reserved');
        CONTINUE;
      END IF;

      -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717, hardened
      -- 20261212214541). Check ALL owed hands (confirmed or unconfirmed).
      --   - An expired disconnect owing hands transitions directly to
      --     hr_blind_off = true and keeps the pool session and slot open so
      --     the pool immediately deals and completes the obligation.
      --   - A non-expired stop_requested_at only withdraws the stop mark so
      --     the live player retains their Stay/Leave confirmation choice.
      --   - Responsible gaming ALWAYS waives owed hands on the record (even
      --     if unconfirmed) and ends the session so the anchor seat can cash out.
      v_owed := public.fn_lightning_hands_owed(s.id, false);
      v_disconnect_expired := s.disconnected_at IS NOT NULL
        AND s.disconnected_at + make_interval(secs => s.timeout_ms / 1000.0) <= p_now;
      IF v_owed > 0 AND NOT coalesce(s.rg_refused, false) THEN
        IF s.stop_requested_at IS NOT NULL THEN
          UPDATE public.lightning_pool_session ps
             SET stop_requested_at = NULL, updated_at = p_now
           WHERE ps.id = s.id AND ps.exited_at IS NULL;
        END IF;
        IF v_disconnect_expired AND NOT public.fn_platform_frozen() THEN
          UPDATE public.cash_player_session cs
             SET hr_blind_off = true
           WHERE cs.id = s.cash_player_session_id
             AND cs.player_id = s.player_id
             AND cs.closed_at IS NULL
             AND NOT coalesce(cs.hr_blind_off, false);
          PERFORM public.fn_lightning_pool_slot_open(s.id, p_now);
        END IF;
        v_skipped := v_skipped || jsonb_build_object(
          'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
          'reason', 'blind_off_hands_owed', 'hands_owed', v_owed);
        CONTINUE;
      END IF;
      IF v_owed > 0 THEN
        PERFORM public.fn_lightning_blind_off_waive(s.player_id,
          (SELECT ts.table_id FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id),
          s.cluster_id, 'rg_limit');
      END IF;

      UPDATE public.lightning_pool_session ps
         SET exited_at = GREATEST(p_now, ps.entered_at),
             exit_reason = CASE WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
                                WHEN s.rg_refused THEN 'rg_limit'
                                ELSE 'disconnect_expired' END,
             state = 'closed',
             ending_stack = public.fn_lightning_pool_stack(ps.id),
             updated_at = p_now
       WHERE ps.id = s.id AND ps.exited_at IS NULL
      RETURNING ps.ending_stack INTO v_stack;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      UPDATE public.lightning_pool_slot sl
         SET closed_at = GREATEST(p_now, sl.opened_at),
             close_reason = 'pool_session_exited',
             updated_at = p_now
       WHERE sl.pool_session_id = s.id AND sl.closed_at IS NULL;

      SELECT ts.table_id INTO v_seat FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id;

      -- EVERY EXIT PATH SAYS pool_player_left, this one included, in the
      -- anchor-seat trigger's own payload shape.
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (s.cluster_id, v_seat.table_id, 'pool_player_left', jsonb_build_object(
        'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch, 'player_id', s.player_id,
        'pool_session_id', s.id, 'anchor_seat_id', s.anchor_seat_id,
        'reason', CASE WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
                       WHEN s.rg_refused THEN 'rg_limit'
                       ELSE 'disconnect_expired' END,
        'ending_stack', v_stack, 'at', p_now), s.cluster_epoch);

      v_exited := v_exited + 1;
      v_rows := v_rows || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch,
        'player_id', s.player_id, 'disconnected_at', s.disconnected_at,
        'stopped', s.stop_requested_at IS NOT NULL,
        'rg_limit', s.stop_requested_at IS NULL AND coalesce(s.rg_refused, false),
        'timeout_ms', s.timeout_ms);
    EXCEPTION WHEN OTHERS THEN
      -- PER-ITEM ISOLATION: one session's failure is a row, not the reap's.
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
        'sqlstate', v_sqlstate, 'message', v_message);
    END;
  END LOOP;

  -- ONE player_expired EVENT PER CLUSTER PER CALL, carrying that Cluster's
  -- expired players, after the loop so an isolated failure cannot double it.
  FOR c IN
    SELECT (x ->> 'cluster_id')::uuid AS cluster_id,
           max((x ->> 'cluster_epoch')::integer) AS cluster_epoch,
           jsonb_agg(x - 'cluster_id' - 'cluster_epoch' - 'stopped' - 'rg_limit' ORDER BY x ->> 'player_id') AS players
      FROM jsonb_array_elements(v_rows) x
     -- A stopped session left of its own will is not an expired disconnect.
     WHERE (x ->> 'stopped')::boolean IS NOT TRUE
     -- Nor is a session responsible gaming ended (Phase 12).
       AND (x ->> 'rg_limit')::boolean IS NOT TRUE
     GROUP BY 1
  LOOP
    v_expired := c.players;
    INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch)
    VALUES (c.cluster_id, 'player_expired', jsonb_build_object(
      'cluster_id', c.cluster_id, 'cluster_epoch', c.cluster_epoch,
      'players', v_expired, 'at', p_now), c.cluster_epoch);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'expired', v_exited,
    'rows', v_rows, 'skipped', v_skipped, 'errors', v_errors);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_reap_expired_disconnects(uuid, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_reap_expired_disconnects(uuid, timestamp with time zone, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_session_set_blind_off(
  p_table_id uuid,
  p_user_id uuid,
  p_on boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_n                 integer;
  v_seat              record;
  v_is_lightning_seat boolean := false;
  v_ps                uuid;
  v_now               timestamptz := clock_timestamp();
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_cash_session_set_blind_off is engine-only' USING ERRCODE = '42501';
  END IF;

  -- CANONICAL LOCK ORDER (20261123024034, 20261212214541): when turning
  -- blind-off ON at a Lightning anchor, take tables FOR NO KEY UPDATE before
  -- table_seats FOR UPDATE and cash_player_session so clearing is_sitting_out
  -- (which fires zz_note_human_seat_seen -> UPDATE tables) never cycles with
  -- hand lanes, fn_cash_seat_sitout or fn_lightning_request_room_departure.
  IF coalesce(p_on, false) AND NOT public.fn_platform_frozen()
     AND EXISTS (
       SELECT 1
         FROM public.tables tb
         JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
        WHERE tb.id = p_table_id
     ) THEN
    PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;
    SELECT ts.id, tb.cluster_id,
           coalesce(ts.is_sitting_out, false) AS is_sitting_out,
           coalesce(ts.leave_pending, false) AS leave_pending
      INTO v_seat
      FROM public.table_seats ts
      JOIN public.tables tb ON tb.id = ts.table_id
      JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
     WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
     FOR UPDATE OF ts
     LIMIT 1;
    v_is_lightning_seat := FOUND;
    -- Acquire open lightning_pool_session lock BEFORE cash_player_session so
    -- every multi-table path obeys one strict total lock order:
    --   tables -> table_seats -> lightning_pool_session -> cash_player_session
    -- preventing AB/BA deadlock (40P01) against fn_lightning_reap_expired_disconnects.
    IF v_is_lightning_seat THEN
      PERFORM 1
        FROM public.lightning_pool_session ps
       WHERE ps.cluster_id = v_seat.cluster_id
         AND ps.player_id = p_user_id
         AND ps.exited_at IS NULL
       ORDER BY ps.id
       FOR UPDATE;
    END IF;
  END IF;

  UPDATE public.cash_player_session
     SET hr_blind_off = coalesce(p_on, false)
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
     AND closed_at IS NULL AND hr_blind_off IS DISTINCT FROM coalesce(p_on, false);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717, hardened
  -- 20261212214541). A blind off at a Lightning anchor is played in the pool,
  -- so the confirmation makes sure the anchor seat is not sitting out (the
  -- matcher refuses SITTING_OUT before checking hr_blind_off) and the pool
  -- session is open to be dealt: a standing stop mark is withdrawn and a
  -- session an earlier stop or disconnect closed is re-entered through the
  -- pool's own door. Only when an open cash session is actually blinded off
  -- (newly set or already hr_blind_off = true). Where responsible gaming
  -- refuses that door the owed hands are waived. Never during the platform freeze.
  IF v_is_lightning_seat
     AND (v_n > 0 OR EXISTS (
       SELECT 1
         FROM public.cash_player_session cs
        WHERE cs.player_id = p_user_id
          AND cs.scope_type = 'table'
          AND cs.scope_id = p_table_id
          AND cs.closed_at IS NULL
          AND cs.hr_blind_off
     )) THEN
    IF v_seat.is_sitting_out AND NOT v_seat.leave_pending THEN
      UPDATE public.table_seats
         SET is_sitting_out = false, status = 'active'
       WHERE id = v_seat.id AND left_at IS NULL AND coalesce(is_sitting_out, false) = true;
    END IF;
    UPDATE public.lightning_pool_session ps
       SET stop_requested_at = NULL, updated_at = v_now
     WHERE ps.cluster_id = v_seat.cluster_id AND ps.player_id = p_user_id
       AND ps.exited_at IS NULL AND ps.stop_requested_at IS NOT NULL;
    v_ps := public.fn_lightning_pool_enter(v_seat.id, v_now);
    IF v_ps IS NULL
       AND (public.fn_rg_require_not_excluded(p_user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
      PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_seat.cluster_id, 'rg_limit');
    END IF;
  END IF;
  RETURN v_n > 0;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_session_set_blind_off(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_session_set_blind_off(uuid, uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_lightning_request_room_departure(
  p_pool_session_id uuid,
  p_user_id uuid,
  p_table_id uuid,
  p_seat_number integer,
  p_occupancy_id uuid,
  p_confirm_hand_count boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  anchor record;
  latest record;
  obligation jsonb;
  owed integer;
  accepted jsonb;
BEGIN
  IF public.fn_caller_is_engine() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Engine authority required' USING ERRCODE='42501';
  END IF;
  IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'reason','FROZEN'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:'||p_user_id::text,0));
  -- Canonical lock order (tables -> table_seats) so fn_cash_session_set_blind_off
  -- clearing is_sitting_out never inverts the lock order against hand lanes.
  PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
  SELECT ts.id,t.cluster_id INTO anchor FROM public.table_seats ts
    JOIN public.tables t ON t.id=ts.table_id
   WHERE ts.table_id=p_table_id AND ts.seat_number=p_seat_number AND ts.occupancy_id=p_occupancy_id
     AND ts.user_id=p_user_id AND ts.left_at IS NULL AND t.tournament_id IS NULL FOR UPDATE OF ts;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','STALE_OCCUPANCY'); END IF;
  SELECT ps.id,ps.anchor_seat_id INTO latest FROM public.lightning_pool_session ps
   WHERE ps.cluster_id=anchor.cluster_id AND ps.player_id=p_user_id
   ORDER BY ps.entered_at DESC,ps.id LIMIT 1;
  IF NOT FOUND OR latest.id IS DISTINCT FROM p_pool_session_id OR latest.anchor_seat_id IS DISTINCT FROM anchor.id THEN
    RETURN jsonb_build_object('ok',false,'reason','STALE_OCCUPANCY');
  END IF;
  obligation := public.fn_cash_leave_check(p_user_id,p_table_id);
  IF obligation->>'allowed' IS NULL THEN RAISE EXCEPTION 'Leave rule unavailable'; END IF;
  owed := (obligation->>'hands_remaining')::integer;
  IF (obligation->>'allowed')::boolean IS NOT TRUE THEN
    IF owed IS NULL OR owed <= 0 THEN RAISE EXCEPTION 'Leave rule unavailable'; END IF;
    IF p_confirm_hand_count IS NOT TRUE THEN
      RETURN jsonb_build_object('ok',false,'reason','LEAVE_LOCKED','hands_remaining',owed);
    END IF;
    IF public.fn_cash_session_set_blind_off(p_table_id,p_user_id,true) IS DISTINCT FROM true
       AND NOT EXISTS (
         SELECT 1 FROM public.cash_player_session cs
          WHERE cs.player_id=p_user_id AND cs.scope_type='table' AND cs.scope_id=p_table_id
            AND cs.closed_at IS NULL AND cs.hr_blind_off
       ) THEN
      RAISE EXCEPTION 'Blind off not confirmed';
    END IF;
    RETURN jsonb_build_object('ok',true,'blind_off',true,'hands_remaining',owed);
  END IF;
  accepted := public.fn_request_seat_departure(p_user_id,p_table_id,p_seat_number,p_occupancy_id,'voluntary');
  IF accepted->>'accepted' IS DISTINCT FROM 'true' OR accepted->>'occupancy_id' IS DISTINCT FROM p_occupancy_id::text THEN
    RAISE EXCEPTION 'Scoped departure not confirmed';
  END IF;
  RETURN jsonb_build_object('ok',true,'blind_off',false);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_request_room_departure(uuid, uuid, uuid, integer, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_request_room_departure(uuid, uuid, uuid, integer, uuid, boolean) TO service_role;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM '9a4f520e526e798228b67e504071107b' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM 'f2093cab9c8d670f0235db6795b3d43c' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '4b3dca348ecb107fedb9f135b1930d23' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_session_set_blind_off(uuid,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM 'a9b2dff015562f77a0cc470427b032f3' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)';
  END IF;
END $post_images$;

-- @probe-for: public.fn_lightning_blind_off_waive
DO $probe$
BEGIN
  PERFORM public.fn_lightning_blind_off_waive(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'rg_limit');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_reap_expired_disconnects
DO $probe$
BEGIN
  PERFORM public.fn_lightning_reap_expired_disconnects(gen_random_uuid(), clock_timestamp(), 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_session_set_blind_off
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_set_blind_off(gen_random_uuid(), gen_random_uuid(), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_request_room_departure
DO $probe$
BEGIN
  PERFORM public.fn_lightning_request_room_departure(
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid(), true
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
