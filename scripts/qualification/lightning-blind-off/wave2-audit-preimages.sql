-- Exact live production function definitions (read-only from kuklfnapbkmacvwxktbh
-- on 2026-12-13T10:53Z) for the Wave 2 Lightning Audit pre-image set not
-- already installed at exact live pre-image after Wave 1 (20261213053925).

-- fn_union_overseer_of_record.sql
CREATE OR REPLACE FUNCTION public.fn_union_overseer_of_record(p_union_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_union_id IS NOT NULL AND p_user_id IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.union_id = p_union_id AND a.user_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.clubs c
                WHERE c.id = p_union_id AND COALESCE(c.is_union, false) AND c.owner_id = p_user_id)
    OR EXISTS (SELECT 1 FROM public.club_members m
                WHERE m.club_id = p_union_id AND m.user_id = p_user_id
                  AND m.role IN ('owner','co_owner','admin')
                  AND m.status IN ('active','approved'))
  );
$function$;

-- atomic_seat_cashout_locked.sql
CREATE OR REPLACE FUNCTION public.atomic_seat_cashout_locked(p_user_id uuid, p_table_id uuid, p_seat_number integer DEFAULT NULL::integer, p_leave_mode text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_seat      record;
  v_stack     numeric;
  v_key       text;
  v_credited  boolean := false;
  v_seat_rows integer;
  v_tournament uuid;
  v_engine    boolean;
  v_mode      text;
  v_admin_forced boolean;
  v_enforce   boolean;
  v_chk       jsonb;
  v_receipt   jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    RETURN public.fn_poker_diamond_cashout(p_user_id,p_table_id,p_seat_number);
  END IF;
  v_engine := coalesce(public.fn_caller_is_engine(),false);
  -- H6: the mode is one of two words or nothing. 'vpip_evicted' (Dan
  -- 2026-09-05) is a system exit for the clock (a forced one) that closes
  -- the session with its own reason, so the two-hour bar is written.
  v_mode := CASE WHEN p_leave_mode IN ('voluntary', 'forced') THEN p_leave_mode
                 WHEN p_leave_mode = 'vpip_evicted' THEN 'forced' ELSE NULL END;
  -- H2: a club admin's kick, marked by fn_admin_kick_player in THIS transaction
  -- only, after is_club_admin() passed. A browser cannot set a GUC through
  -- PostgREST; one request is one function call in one transaction.
  v_admin_forced := (v_mode = 'forced')
                    AND COALESCE(current_setting('app.cash_exit_authority', true), '') = 'club_admin';

  IF NOT v_engine AND NOT v_admin_forced
     AND (auth.uid() IS NULL OR ( auth.uid() <> p_user_id)) THEN
    RAISE EXCEPTION 'Cannot cash out for another user';
  END IF;

  -- H1: the same lock atomic_table_buyin holds while it reads the floor, taken
  -- BEFORE the seat row so the two functions lock in one order.
  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text, 0));

  /* THE GAME BEFORE THE SEAT (20260906). A seat change on a seat-first game
     (spin, SNG, heads-up) fires trg_seat_change_syncs_seat_first_count, which
     writes tournaments.current_players - a lock on the game's row taken AFTER
     the seat row. The engine finishing that same game does the reverse: its
     UPDATE tournaments ... status holds the game row and its trigger
     fn_clear_seats_on_game_end then locks every seat. 131 deadlocks a day,
     every one this pair, every one at the end of a spin or heads-up. Parent
     before child: take the game row first, in the mode the trigger's UPDATE
     needs, so a cashout racing a finish waits for it instead of dying.
     Cash tables have no game row and skip this. */
  SELECT t.tournament_id INTO v_tournament FROM tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CASHOUT_TABLE_NOT_FOUND' USING ERRCODE = '22023';
  END IF;
  IF v_tournament IS NOT NULL THEN
    PERFORM 1 FROM tournaments WHERE id = v_tournament FOR NO KEY UPDATE;
  ELSE
    /* THE TABLE BEFORE THE SEAT (20261123024433). A cash table's row is
       locked here, parent before child, in the mode the current_players
       UPDATE below takes, before the seat, the credit and the session close.
       Taken last it deadlocked with the dealt manifest and a buy-in, which
       both hold the table and then want the seat or the table's reporting
       row this exit holds (2026-11-22 21:04 and 22:35 UTC). */
    PERFORM 1 FROM tables WHERE id = p_table_id FOR NO KEY UPDATE;
  END IF;

  IF p_seat_number IS NOT NULL THEN
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id
       AND seat_number = p_seat_number AND left_at IS NULL
     FOR UPDATE;
  ELSE
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL
     ORDER BY joined_at DESC
     LIMIT 1
     FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'stack', 0, 'reason', 'no_active_seat');
  END IF;

  -- Cash amounts must be valid BEFORE the credit, idempotency record and
  -- seat exit. A receipt rejected after commit cannot roll those writes back.
  -- Tournament stacks are play chips and still return zero below.
  IF v_tournament IS NULL AND (
    v_seat.stack IS NULL OR
    v_seat.stack::text IN ('NaN', 'Infinity', '-Infinity') OR
    v_seat.stack < 0 OR v_seat.stack <> trunc(v_seat.stack, 2)
  ) THEN
    RAISE EXCEPTION 'CASHOUT_INVALID_STACK' USING ERRCODE = '22003';
  END IF;
  v_stack := v_seat.stack;

  /* CHIP CONTINUITY (OPORD 1.3 s6.4 / I5). A browser caller is always checked
     unless it is a club admin's kick (H2); the engine is checked when it says
     the exit is the player's own choice. Raised BEFORE any credit. */
  v_enforce := v_tournament IS NULL
               AND ((NOT v_engine AND NOT v_admin_forced) OR (v_engine AND v_mode = 'voluntary'));
  IF v_enforce THEN
    v_chk := public.fn_cash_leave_check(p_user_id, p_table_id);
    IF NOT COALESCE((v_chk->>'allowed')::boolean, true) THEN
      RAISE EXCEPTION 'LEAVE_LOCKED:%', COALESCE(v_chk->>'stay_remaining_ms', '0')
        USING HINT = 'Leave available when the stay clock reaches zero';
    END IF;
  END IF;

  -- The database renews this identity on every new occupancy, even when
  -- a physical row or seniority timestamp is reused.
  v_key := 'cashout:occupancy:' || v_seat.occupancy_id::text;

  /* ZERO-DRIFT (2026-09-01): a tournament-table stack is play chips. */
  IF v_tournament IS NOT NULL THEN
    v_stack := 0;
    v_credited := false;
  ELSIF v_stack > 0 THEN
    PERFORM public.atomic_credit_wallet_and_log(
      p_user_id, v_stack, 'cashout', 'Cash-out from table',
      p_table_id, NULL, NULL, v_key
    );
    v_credited := true;
  END IF;

  UPDATE table_seats
     SET left_at = NOW(), leave_pending = false
   WHERE table_id = p_table_id AND user_id = p_user_id
     AND seat_number = v_seat.seat_number AND left_at IS NULL;
  GET DIAGNOSTICS v_seat_rows = ROW_COUNT;

  IF v_seat_rows = 0 THEN
    RAISE EXCEPTION
      'Cash-out could not vacate the locked seat (table %, player %, seat %)',
      p_table_id, p_user_id, v_seat.seat_number;
  END IF;

  IF v_tournament IS NULL THEN
    PERFORM public.fn_cash_session_close(
      p_user_id, p_table_id, v_stack,
      CASE WHEN v_mode = 'voluntary' THEN 'voluntary'
           WHEN p_leave_mode = 'vpip_evicted' THEN 'vpip_evicted'
           WHEN v_admin_forced THEN 'kicked'
           ELSE 'system' END);
  END IF;

  UPDATE tables
     SET current_players = (
       SELECT count(*) FROM table_seats
        WHERE table_id = p_table_id AND left_at IS NULL)
   WHERE id = p_table_id;

  v_receipt := jsonb_build_object(
    'ok', true, 'stack', v_stack, 'credited', v_credited,
    'seat_number', v_seat.seat_number, 'idempotency_key', v_key,
    'tournament_table', v_tournament IS NOT NULL,
    'occupancy_id',v_seat.occupancy_id,'user_id',p_user_id,'table_id',p_table_id);
  -- Every ingress, including an older engine during adoption, records the
  -- original outcome in the transaction that moves the money and exits the seat.
  INSERT INTO public.seat_cashout_receipts
    (occupancy_id,user_id,table_id,seat_id,seat_number,receipt)
  VALUES(v_seat.occupancy_id,p_user_id,p_table_id,v_seat.id,v_seat.seat_number,v_receipt);
  RETURN v_receipt;
END;
$function$;

-- fn_lightning_owed_leave_returns_to_pool.sql
CREATE OR REPLACE FUNCTION public.fn_lightning_owed_leave_returns_to_pool(p_user_id uuid, p_table_id uuid, p_seat_number integer, p_occupancy_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_seat    record;
  v_cluster uuid;
  v_mode    text;
  v_owed    integer;
BEGIN
  IF NOT coalesce(public.fn_caller_is_engine(), false) THEN
    RAISE EXCEPTION 'fn_lightning_owed_leave_returns_to_pool is engine-only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_table_id IS NULL OR p_seat_number IS NULL OR p_occupancy_id IS NULL THEN
    RAISE EXCEPTION 'DEPARTURE_IDENTITY_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'platform_frozen');
  END IF;

  /* THE TABLE BEFORE THE SEAT (20261123072823). The table row, parent of
     the chair, is locked before the chair, in the mode the human-chair
     trigger's UPDATE of tables (fired by the leave_pending change below)
     takes. A cash-out, a sit-out and a departure request all take the table
     first; taken after the seat, this return deadlocks with each of them. */
  PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;

  SELECT ts.id, ts.leave_pending, tb.cluster_id
    INTO v_seat
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE ts.occupancy_id = p_occupancy_id AND ts.user_id = p_user_id
     AND ts.table_id = p_table_id AND ts.seat_number = p_seat_number
     AND ts.left_at IS NULL
   FOR UPDATE OF ts;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'stale_occupancy');
  END IF;
  IF NOT coalesce(v_seat.leave_pending, false) THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'not_pending');
  END IF;

  SELECT g.id INTO v_cluster
    FROM public.cash_games g
   WHERE g.id = v_seat.cluster_id AND g.cluster_mode = 'lightning';
  IF v_cluster IS NULL THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'not_lightning');
  END IF;

  SELECT d.leave_mode INTO v_mode
    FROM public.seat_departure_requests d
   WHERE d.occupancy_id = p_occupancy_id AND d.user_id = p_user_id
     AND d.table_id = p_table_id AND d.seat_number = p_seat_number
   FOR UPDATE;
  IF v_mode IS DISTINCT FROM 'voluntary' THEN
    RETURN jsonb_build_object('returned', false,
      'reason', CASE WHEN v_mode IS NULL THEN 'no_request' ELSE 'forced' END);
  END IF;

  IF public.fn_lightning_player_live_hand(p_user_id, v_cluster) IS NOT NULL THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'in_hand');
  END IF;

  -- The leave door itself decides what is owed, exactly as it refuses the
  -- cash-out (and fn_lightning_hands_owed asks the same question).
  v_owed := coalesce((public.fn_cash_leave_check(p_user_id, p_table_id) ->> 'hands_remaining')::integer, 0);
  IF v_owed <= 0 THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'not_owed');
  END IF;

  DELETE FROM public.seat_departure_requests d
   WHERE d.occupancy_id = p_occupancy_id AND d.user_id = p_user_id
     AND d.table_id = p_table_id AND d.seat_number = p_seat_number
     AND d.leave_mode = 'voluntary';

  UPDATE public.table_seats
     SET leave_pending = false,
         is_sitting_out = false,
         status = 'active'
   WHERE id = v_seat.id;

  UPDATE public.cash_player_session
     SET hr_blind_off = true
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
     AND closed_at IS NULL;

  RETURN jsonb_build_object('returned', true, 'hands_remaining', v_owed,
    'cluster_id', v_cluster, 'occupancy_id', p_occupancy_id);
END;
$function$;

-- fn_lightning_settle_hand.sql
CREATE OR REPLACE FUNCTION public.fn_lightning_settle_hand(p_hand_id uuid, p_request_id uuid, p_host_table_id uuid, p_lease_instance text, p_lease_generation uuid, p_results jsonb, p_rake numeric, p_bbj numeric, p_hand_row jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_instance uuid;
  v_cluster  uuid;
  h          record;
  i          record;
  l          record;
  t          record;
  a          record;
  s          record;
  v_now      timestamptz := clock_timestamp();
  v_rake     numeric := round(coalesce(p_rake, 0), 2);
  v_bbj      numeric := round(coalesce(p_bbj, 0), 2);
  v_row_in   jsonb := coalesce(p_hand_row, '{}'::jsonb);
  v_results  jsonb;
  v_hash     text;
  v_p        jsonb;
  v_n        integer;
  v_before   numeric;
  v_after    numeric;
  v_why      text;
  v_stacks   jsonb := '[]'::jsonb;
  v_banks    jsonb := '[]'::jsonb;
  v_contrib  jsonb;
  v_returned jsonb;
  v_promo    jsonb;
  v_players  jsonb;
  v_pot      numeric;
  v_bb       numeric;
  v_sb       numeric;
  v_max_buy  numeric;
  v_row      jsonb;
  v_env      jsonb;
  v_res      jsonb;
  v_hh       uuid;
  v_deltas   jsonb;
  v_receipt  jsonb;
  v_msg      text;
  v_detail   text;
  v_mode     text;
BEGIN
  -- 0. THE SHAPE. Nothing is read or locked for a call that cannot settle.
  IF p_hand_id IS NULL OR p_request_id IS NULL OR p_host_table_id IS NULL
     OR nullif(btrim(coalesce(p_lease_instance, '')), '') IS NULL OR p_lease_generation IS NULL
     OR jsonb_typeof(p_results) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_row_in) IS DISTINCT FROM 'object'
     OR coalesce(p_rake, 0) < 0 OR coalesce(p_bbj, 0) < 0
     OR coalesce(p_rake, 0) <> v_rake OR coalesce(p_bbj, 0) <> v_bbj THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_arguments');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_results) x
              WHERE jsonb_typeof(x) IS DISTINCT FROM 'object'
                 OR jsonb_typeof(x -> 'player_id') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(x -> 'stack_after') IS DISTINCT FROM 'number'
                 OR jsonb_typeof(x -> 'contributed') IS DISTINCT FROM 'number'
                 OR jsonb_typeof(x -> 'won') IS DISTINCT FROM 'number'
                 OR jsonb_typeof(x -> 'showed') IS DISTINCT FROM 'boolean'
                 OR coalesce(x ->> 'fold_type', '') NOT IN ('none', 'normal', 'fast', 'fold_watch')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_results');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_results) x
              WHERE NOT pg_input_is_valid(x ->> 'player_id', 'uuid')
                 OR (x ->> 'stack_after')::numeric < 0
                 OR (x ->> 'stack_after')::numeric <> round((x ->> 'stack_after')::numeric, 2)
                 OR (x ->> 'contributed')::numeric < 0
                 OR (x ->> 'won')::numeric < 0)
     OR (SELECT count(DISTINCT (x ->> 'player_id')::uuid) FROM jsonb_array_elements(p_results) x)
        IS DISTINCT FROM jsonb_array_length(p_results)::bigint THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_results');
  END IF;
  IF v_row_in ? 'returned_uncalled'
     AND (jsonb_typeof(v_row_in -> 'returned_uncalled') IS DISTINCT FROM 'object'
          OR EXISTS (SELECT 1 FROM jsonb_each(v_row_in -> 'returned_uncalled') e
                      WHERE NOT pg_input_is_valid(e.key, 'uuid') OR jsonb_typeof(e.value) IS DISTINCT FROM 'number')
          OR EXISTS (SELECT 1 FROM jsonb_each(v_row_in -> 'returned_uncalled') e
                      WHERE jsonb_typeof(e.value) = 'number' AND (e.value::text)::numeric < 0)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_returned_uncalled');
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
           'player_id', (x ->> 'player_id')::uuid,
           'stack_after', round((x ->> 'stack_after')::numeric, 2),
           'contributed', round((x ->> 'contributed')::numeric, 2),
           'won', round((x ->> 'won')::numeric, 2),
           'fold_type', x ->> 'fold_type',
           'showed', (x ->> 'showed')::boolean) ORDER BY (x ->> 'player_id')::uuid)
    INTO v_results FROM jsonb_array_elements(p_results) x;
  -- The request: everything that decides the outcome. The lease is not in it,
  -- so a retry after a renewal still answers the stored receipt.
  v_hash := encode(sha256(convert_to(jsonb_build_object(
              'hand_id', p_hand_id, 'request_id', p_request_id, 'host_table_id', p_host_table_id,
              'results', v_results, 'rake', v_rake, 'bbj', v_bbj, 'hand_row', v_row_in)::text, 'UTF8')), 'hex');

  -- 1. THE INSTANCE, LOCKED, as every door that changes a live hand takes it.
  SELECT lh.lightning_instance_id, lh.cluster_id INTO v_instance, v_cluster FROM public.lightning_hand lh WHERE lh.hand_id = p_hand_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hand_not_found');
  END IF;
  -- A matcher retains anchors across every group in its transaction. Join
  -- its pass gate before any instance/anchor/slot lock; settlers share it.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('lightning_matcher:' || v_cluster::text, 0));
  SELECT li.id, li.state, li.started_at, li.abandon_reason, li.cluster_id, li.cluster_epoch
    INTO i FROM public.lightning_instance li WHERE li.id = v_instance FOR UPDATE;
  SELECT lh.hand_id, lh.cluster_id, lh.cluster_epoch, lh.hand_number, lh.host_table_id,
         lh.settle_request_hash, lh.settle_receipt, lh.hand_history_id
    INTO h FROM public.lightning_hand lh WHERE lh.hand_id = p_hand_id;

  IF i.state = 'complete' THEN
    IF h.settle_request_hash IS NOT DISTINCT FROM v_hash AND h.settle_receipt IS NOT NULL THEN
      RETURN h.settle_receipt || jsonb_build_object('ok', true, 'replay', true,
        'accepted_lease_generation', (SELECT c.post_commit_payload #> '{accepted_hand_facts,horse_journal_identity,lease_generation}'
          FROM public.hand_atomic_commits c WHERE c.hand_id = h.hand_history_id AND c.table_id = h.host_table_id));
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'already_settled', 'hand_id', p_hand_id,
                              'hand_history_id', h.hand_history_id);
  END IF;
  IF i.state = 'abandoned' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'instance_abandoned', 'abandon_reason', i.abandon_reason);
  END IF;
  IF i.state IS DISTINCT FROM 'dealing' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'instance_not_dealing', 'state', i.state);
  END IF;
  -- LIGHTNING PHASE 6 REMEDIATION (20261001201216): A FROZEN CLUSTER SETTLES
  -- NOTHING. A freeze answers an impossible state; a hand still dealing when
  -- it lands must not move a chip afterwards. Refused here, before the
  -- marker, a seat or the hand row is written, so the engine abandons the
  -- instance and every anchor stack stays as it was. A hand settled before
  -- the freeze is answered above with its receipt. Read without a row lock:
  -- a lock would queue every settlement behind the matcher's and the tick's
  -- holds on the Cluster row, and a hand that passes this while a freeze is
  -- still uncommitted is held to its own conservation check below.
  SELECT cg.cluster_mode INTO v_mode FROM public.cash_games cg WHERE cg.id = i.cluster_id;
  IF v_mode IS NOT DISTINCT FROM 'frozen' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'cluster_frozen', 'retry', false,
                              'hand_id', p_hand_id, 'cluster_id', i.cluster_id);
  END IF;
  IF h.hand_number IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hand_number_not_bound');
  END IF;
  IF h.host_table_id IS DISTINCT FROM p_host_table_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'host_table_mismatch', 'host_table_id', h.host_table_id);
  END IF;

  -- 2. THE HOST LEASE, by the predicate the physical door fences with
  --    (fn_ca_commit_hand_settlement_exact_before_obligations), read-only so a
  --    stale engine is refused before anything is locked. The door re-checks
  --    it under its own lock.
  SELECT el.instance_id, el.lease_generation, el.protocol_version, el.heartbeat_at
    INTO l FROM public.engine_table_leases el WHERE el.table_id = p_host_table_id;
  IF NOT FOUND
     OR l.protocol_version IS DISTINCT FROM 2
     OR l.instance_id IS DISTINCT FROM p_lease_instance
     OR l.lease_generation IS DISTINCT FROM p_lease_generation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hand_lease_lost');
  END IF;
  IF l.heartbeat_at < clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds()) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'hand_lease_stale');
  END IF;

  SELECT tb.id, tb.club_id, tb.tournament_id, tb.small_blind, tb.big_blind, tb.max_buy_in,
         tb.game_variant, tb.cluster_id, coalesce(cl.asset, 'chips') AS asset
    INTO t FROM public.tables tb LEFT JOIN public.clubs cl ON cl.id = tb.club_id
   WHERE tb.id = p_host_table_id;
  IF NOT FOUND OR t.cluster_id IS DISTINCT FROM h.cluster_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'host_table_not_in_cluster');
  END IF;
  IF t.tournament_id IS NOT NULL OR t.club_id IS NULL OR t.asset IS DISTINCT FROM 'chips' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'host_table_cannot_record_a_chip_cash_hand');
  END IF;

  -- 3. EVERY PARTICIPANT, NAMED ONCE, with the result the engine reports.
  SELECT jsonb_agg(jsonb_build_object(
           'player_id', hp.player_id, 'pool_slot_id', hp.pool_slot_id,
           'pool_session_id', sl.pool_session_id, 'anchor_seat_id', ps.anchor_seat_id,
           'seat', hp.seat, 'stack_before', hp.stack_before,
           'recorded_fold', hp.fold_type, 'folded_at', hp.folded_at,
           'committed_at_fold', hp.committed_at_fold,
           'stack_after', rr.r -> 'stack_after', 'contributed', rr.r -> 'contributed',
           'won', rr.r -> 'won', 'fold_type', rr.r -> 'fold_type', 'showed', rr.r -> 'showed',
           'has_result', rr.r IS NOT NULL) ORDER BY hp.player_id),
         count(*)
    INTO v_p, v_n
    FROM public.lightning_hand_player hp
    JOIN public.lightning_pool_slot sl ON sl.id = hp.pool_slot_id
    JOIN public.lightning_pool_session ps ON ps.id = sl.pool_session_id
    LEFT JOIN LATERAL (SELECT x AS r FROM jsonb_array_elements(v_results) x
                        WHERE (x ->> 'player_id')::uuid = hp.player_id) rr ON true
   WHERE hp.hand_id = p_hand_id;
  IF coalesce(v_n, 0) < 2
     OR v_n IS DISTINCT FROM jsonb_array_length(v_results)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x WHERE (x ->> 'has_result')::boolean IS DISTINCT FROM true) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'results_do_not_name_every_participant',
                              'participants', v_n, 'results', jsonb_array_length(v_results));
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x
              WHERE x ->> 'recorded_fold' <> 'none' AND x ->> 'fold_type' IS DISTINCT FROM x ->> 'recorded_fold') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'fold_type_disagrees_with_the_recorded_fold');
  END IF;

  -- 4. THE MONEY. Any disagreement is an impossible state: the Cluster
  --    freezes and the hand is answered frozen, never raised (a raise would
  --    roll the freeze back with it).
  SELECT sum((x ->> 'stack_before')::numeric), sum((x ->> 'stack_after')::numeric)
    INTO v_before, v_after FROM jsonb_array_elements(v_p) x;
  v_why := CASE
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x WHERE jsonb_typeof(x -> 'stack_before') IS DISTINCT FROM 'number')
      THEN 'stack_before_missing'
    WHEN round(v_before, 2) IS DISTINCT FROM round(v_after + v_rake + v_bbj, 2)
      THEN 'conservation'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x
                  WHERE jsonb_typeof(x -> 'committed_at_fold') = 'number'
                    AND (
                      (x ->> 'won')::numeric IS DISTINCT FROM 0::numeric
                      OR (x ->> 'contributed')::numeric
                           + coalesce((v_row_in -> 'returned_uncalled' ->> (x ->> 'player_id'))::numeric, 0)
                         IS DISTINCT FROM (x ->> 'committed_at_fold')::numeric
                      OR (x ->> 'stack_after')::numeric
                         IS DISTINCT FROM (x ->> 'stack_before')::numeric - (x ->> 'committed_at_fold')::numeric
                           + coalesce((v_row_in -> 'returned_uncalled' ->> (x ->> 'player_id'))::numeric, 0)
                    ))
      THEN 'fold_commitment'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x
                  WHERE x ->> 'recorded_fold' IN ('fast', 'normal')
                    AND (x ->> 'stack_after')::numeric > (x ->> 'stack_before')::numeric)
      THEN 'released_folder_gained'
  END;
  IF v_why IS NOT NULL THEN
    RETURN public.fn_lightning_settlement_freeze(h.cluster_id, h.cluster_epoch, p_hand_id, i.id, p_request_id, v_why,
      jsonb_build_object('stack_before_total', v_before, 'stack_after_total', v_after,
                         'rake', v_rake, 'bbj', v_bbj, 'participants', v_p));
  END IF;

  BEGIN
    -- THE HOST TABLE BEFORE ANY ANCHOR (20261126233138). The commit core
    -- (fn_ca_commit_hand_settlement_exact_before_obligations) takes this
    -- row FOR UPDATE; a cash-out or sit-out takes it before its seat. Taken
    -- here, in the same mode, the anchors below never hold a seat while a
    -- table writer waits for it (deadlocks 2026-11-25 23:09, 11-26 02:54
    -- and 21:29).
    PERFORM 1 FROM public.tables WHERE id = p_host_table_id FOR UPDATE;

    -- 5. THE ANCHORS, FOR UPDATE, IN SEAT ORDER, each named in the marker
    --    for this transaction. Anchors before pool slots and sessions: the
    --    formation barrier's own order.
    FOR a IN SELECT (x ->> 'player_id')::uuid AS player_id, (x ->> 'anchor_seat_id')::uuid AS seat_id,
                    round((x ->> 'stack_after')::numeric - (x ->> 'stack_before')::numeric, 2) AS delta,
                    x AS item
               FROM jsonb_array_elements(v_p) x
              ORDER BY (x ->> 'anchor_seat_id')::uuid LOOP
      SELECT ts.id, ts.table_id, ts.user_id, ts.left_at, ts.joined_at, ts.stack,
             ts.time_bank_uses_remaining, ts.time_bank_remaining
        INTO s FROM public.table_seats ts WHERE ts.id = a.seat_id FOR UPDATE;
      IF NOT FOUND OR s.left_at IS NOT NULL OR s.user_id IS DISTINCT FROM a.player_id OR s.joined_at IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'PLT04', MESSAGE = 'anchor_not_live',
          DETAIL = jsonb_build_object('player_id', a.player_id, 'seat_id', a.seat_id)::text;
      END IF;
      IF coalesce(s.stack, 0) + a.delta < 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'PLT04', MESSAGE = 'anchor_would_go_negative',
          DETAIL = jsonb_build_object('player_id', a.player_id, 'seat_id', a.seat_id,
                                      'stack', s.stack, 'delta', a.delta)::text;
      END IF;
      INSERT INTO public.lightning_settlement_marker
        (txid, seat_id, anchor_table_id, player_id, hand_id, host_table_id, hand_number)
      VALUES (pg_current_xact_id(), s.id, s.table_id, a.player_id, p_hand_id, p_host_table_id, h.hand_number);
      v_stacks := v_stacks || jsonb_build_array(jsonb_build_object(
        'user_id', a.player_id, 'seat_id', s.id, 'seat_joined_at', to_jsonb(s.joined_at) #>> '{}',
        'stack', a.item -> 'stack_after', 'stack_before', a.item -> 'stack_before'));
      -- The time banks are carried as they stand: a Lightning hand does not
      -- spend the anchor table's bank.
      v_banks := v_banks || jsonb_build_array(jsonb_build_object(
        'user_id', a.player_id, 'seat_id', s.id, 'seat_joined_at', to_jsonb(s.joined_at) #>> '{}',
        'uses_remaining', GREATEST(coalesce(s.time_bank_uses_remaining, 4), 0),
        'seconds_remaining', GREATEST(coalesce(s.time_bank_remaining, 30), 0)));
    END LOOP;

    -- 6. THE PHYSICAL RECORD AND ITS POST-COMMIT ENVELOPE, built exactly as the
    --    engine builds them for a physical hand at the host table.
    -- The accepted-hand envelope counts every dealt player, including zero payers.
    -- Promo playthrough below remains restricted to positive contributions.
    SELECT coalesce(jsonb_object_agg(x ->> 'player_id', (x ->> 'contributed')::numeric), '{}'::jsonb)
      INTO v_contrib FROM jsonb_array_elements(v_p) x;
    SELECT coalesce(jsonb_object_agg(lower(e.key), e.value), '{}'::jsonb)
      INTO v_returned FROM jsonb_each(coalesce(v_row_in -> 'returned_uncalled', '{}'::jsonb)) e;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_returned) k
                WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p) x WHERE x ->> 'player_id' = k)) THEN
      RAISE EXCEPTION USING ERRCODE = 'PLT03', MESSAGE = 'returned_uncalled_names_a_stranger';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('club_id', t.club_id, 'user_id', e.key, 'wagered', e.value)
                              ORDER BY e.key), '[]'::jsonb)
      INTO v_promo FROM jsonb_each(v_contrib) e WHERE (e.value::text)::numeric > 0;
    v_pot := CASE WHEN jsonb_typeof(v_row_in -> 'pot_size') = 'number' THEN (v_row_in ->> 'pot_size')::numeric
                  ELSE (SELECT coalesce(sum((x ->> 'contributed')::numeric), 0) FROM jsonb_array_elements(v_p) x) END;
    v_bb := CASE WHEN jsonb_typeof(v_row_in -> 'big_blind') = 'number' AND (v_row_in ->> 'big_blind')::numeric > 0
                 THEN (v_row_in ->> 'big_blind')::numeric ELSE t.big_blind END;
    v_sb := CASE WHEN jsonb_typeof(v_row_in -> 'small_blind') = 'number'
                 THEN (v_row_in ->> 'small_blind')::numeric ELSE t.small_blind END;
    v_max_buy := round(coalesce(nullif(t.max_buy_in, 0), coalesce(v_bb, 2) * 200), 2);
    v_players := CASE WHEN jsonb_typeof(v_row_in -> 'players') = 'array' THEN v_row_in -> 'players'
                      ELSE (SELECT jsonb_agg(jsonb_build_object('userId', x ->> 'player_id', 'seat', (x ->> 'seat')::integer,
                                                                'stack', x -> 'stack_after') ORDER BY (x ->> 'seat')::integer)
                              FROM jsonb_array_elements(v_p) x) END;
    v_row := (v_row_in - ARRAY['id', 'created_at', 'reported', 'reported_at', '_accepted_post_commit_facts',
                               'returned_uncalled', 'table_id', 'hand_number', 'tournament_id'])
             || jsonb_build_object(
                  'table_id', p_host_table_id, 'hand_number', h.hand_number, 'tournament_id', NULL,
                  'pot_size', v_pot, 'big_blind', v_bb, 'small_blind', v_sb,
                  'game_variant', coalesce(v_row_in ->> 'game_variant', t.game_variant, 'nlh'),
                  'rake_amount', v_rake, 'bbj_amount', v_bbj,
                  'started_at', coalesce(v_row_in -> 'started_at', to_jsonb(i.started_at)),
                  'ended_at', coalesce(v_row_in -> 'ended_at', to_jsonb(v_now)),
                  'players', v_players,
                  '_accepted_post_commit_facts', jsonb_build_object(
                    'contributions', v_contrib, 'returned_uncalled', v_returned, 'insurance', '[]'::jsonb,
                    'horse_journal_identity', jsonb_build_object('version', 1, 'lease_generation', p_lease_generation))
                    -- A LIGHTNING HAND IS A HAND IN THE STATS (20261025000729): the
                    -- engine's private per-hand facts, kept only when they name exactly
                    -- this hand, host table and club; the row then takes this hand's id
                    -- so the facts and the row agree. Otherwise dropped, as before.
                    || public.fn_lightning_hand_stats_facts(v_row_in, p_hand_id, p_host_table_id, t.club_id))
             || CASE WHEN public.fn_lightning_hand_stats_facts(v_row_in, p_hand_id, p_host_table_id, t.club_id) = '{}'::jsonb
                     THEN '{}'::jsonb ELSE jsonb_build_object('id', p_hand_id) END;
    v_env := jsonb_build_object(
      'version', 1,
      'time_banks', v_banks,
      'rake', CASE WHEN v_rake > 0 THEN jsonb_build_object(
                'club_id', t.club_id, 'amount', v_rake, 'bbj', v_bbj, 'pot', v_pot,
                -- EVERY PARTICIPANT DEALT IN, NOT EVERY PAYER (2026-10-15). The
                -- rake law prices a hand by how many were dealt; a fast-folder
                -- who never put a chip in is still dealt, and v_contrib leaves
                -- him out. v_n is this hand's lightning_hand_player count.
                'num_players', v_n,
                'contributions', v_contrib, 'returned_uncalled', v_returned,
                'tournament_id', NULL, 'method', 'WEIGHTED_CONTRIBUTED') ELSE 'null'::jsonb END,
      'bbj_contribution', CASE WHEN v_bbj > 0 THEN jsonb_build_object(
                'club_id', t.club_id, 'amount', v_bbj, 'big_blind', v_bb) ELSE 'null'::jsonb END,
      'promo_playthrough', v_promo,
      'insurance', '[]'::jsonb,
      'pending_addons', jsonb_build_object('enabled', true, 'max_buy_in', v_max_buy));

    -- THE UNCHANGED PHYSICAL DOOR: lease fence, idempotency key, ca_settlements,
    -- the delta-mode stack write and its conservation identity (through the
    -- adapter, at each anchor), hand_history, hand_projection_outbox,
    -- hand_atomic_commits with the envelope, the provenance receipt.
    v_res := public.fn_ca_commit_hand_settlement(
      p_host_table_id, h.hand_number, v_stacks, v_rake, v_bbj, 'lightning:' || p_hand_id::text,
      0::numeric, v_row, '[]'::jsonb, p_lease_instance, p_lease_generation, v_env);
    IF coalesce((v_res ->> 'replay')::boolean, false) THEN
      RAISE EXCEPTION USING ERRCODE = 'PLT03', MESSAGE = 'physical_hand_already_committed', DETAIL = v_res::text;
    END IF;
    IF coalesce((v_res ->> 'success')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'atomic_hand_commit')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'post_commit_obligations')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'PLT03', MESSAGE = coalesce(v_res ->> 'reason', 'physical_settlement_refused'),
        DETAIL = v_res::text;
    END IF;
    v_hh := (v_res ->> 'history_id')::uuid;
    DELETE FROM public.lightning_settlement_marker m WHERE m.txid = pg_current_xact_id();

    -- 7. THE LIGHTNING RECORD.
    UPDATE public.lightning_hand_player hp
       SET stack_after = (x ->> 'stack_after')::numeric,
           net_result = (x ->> 'stack_after')::numeric - (x ->> 'stack_before')::numeric,
           showed = (x ->> 'showed')::boolean,
           fold_type = CASE WHEN hp.fold_type = 'none' THEN x ->> 'fold_type' ELSE hp.fold_type END,
           folded_at = CASE WHEN hp.folded_at IS NULL AND x ->> 'fold_type' <> 'none' THEN v_now ELSE hp.folded_at END
      FROM jsonb_array_elements(v_p) x
     WHERE hp.hand_id = p_hand_id AND hp.player_id = (x ->> 'player_id')::uuid;

    UPDATE public.lightning_pool_session ps
       SET hands = ps.hands + 1,
           fast_folds = ps.fast_folds + (q.fold = 'fast')::integer,
           normal_folds = ps.normal_folds + (q.fold = 'normal')::integer,
           fold_and_watch = ps.fold_and_watch + (q.fold = 'fold_watch')::integer,
           showdowns = ps.showdowns + q.showed::integer,
           net_result = ps.net_result + q.net,
           updated_at = clock_timestamp()
      FROM (SELECT (x ->> 'pool_session_id')::uuid AS sid, x ->> 'fold_type' AS fold,
                   (x ->> 'showed')::boolean AS showed,
                   (x ->> 'stack_after')::numeric - (x ->> 'stack_before')::numeric AS net
              FROM jsonb_array_elements(v_p) x) q
     WHERE ps.id = q.sid;
    UPDATE public.lightning_pool_slot sl
       SET hands = sl.hands + 1,
           fast_folds = sl.fast_folds + (q.fold = 'fast')::integer,
           normal_folds = sl.normal_folds + (q.fold = 'normal')::integer,
           fold_and_watch = sl.fold_and_watch + (q.fold = 'fold_watch')::integer,
           showdowns = sl.showdowns + q.showed::integer,
           updated_at = clock_timestamp()
      FROM (SELECT (x ->> 'pool_slot_id')::uuid AS slot_id, x ->> 'fold_type' AS fold,
                   (x ->> 'showed')::boolean AS showed
              FROM jsonb_array_elements(v_p) x) q
     WHERE sl.id = q.slot_id;

    SELECT jsonb_object_agg(x ->> 'player_id',
                            round((x ->> 'stack_after')::numeric - (x ->> 'stack_before')::numeric, 2))
      INTO v_deltas FROM jsonb_array_elements(v_p) x;
    v_receipt := jsonb_build_object(
      'ok', true, 'hand_id', p_hand_id, 'hand_history_id', v_hh, 'hand_number', h.hand_number,
      'host_table_id', p_host_table_id, 'deltas', v_deltas, 'rake', v_rake, 'bbj', v_bbj,
      'request_id', p_request_id, 'request_hash', v_hash,
      'commit_hash', v_res ->> 'commit_hash', 'post_commit_payload_hash', v_res ->> 'post_commit_payload_hash');
    v_receipt := v_receipt || jsonb_build_object(
      'receipt_hash', encode(sha256(convert_to(v_receipt::text, 'UTF8')), 'hex'));
    UPDATE public.lightning_hand
       SET settled_at = v_now, settle_request_id = p_request_id, settle_request_hash = v_hash,
           hand_history_id = v_hh, settle_receipt = v_receipt
     WHERE hand_id = p_hand_id;

    -- dealing -> settling -> complete, through the discipline trigger; the
    -- release trigger hands back every reservation still held (the players
    -- who played on, and fold-and-watch) and emits instance_completed.
    UPDATE public.lightning_instance SET state = 'settling' WHERE id = i.id;
    UPDATE public.lightning_instance
       SET state = 'complete', completed_at = GREATEST(clock_timestamp(), i.started_at)
     WHERE id = i.id;

    INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
    VALUES (h.cluster_id, 'hand_settled', jsonb_build_object(
      'cluster_id', h.cluster_id, 'cluster_epoch', h.cluster_epoch, 'hand_id', p_hand_id,
      'hand_number', h.hand_number, 'host_table_id', p_host_table_id, 'hand_history_id', v_hh,
      'deltas', v_deltas, 'rake', v_rake, 'bbj', v_bbj, 'players', v_n, 'at', v_now),
      h.cluster_epoch, p_request_id);
  EXCEPTION
    WHEN SQLSTATE 'PLT03' THEN
      -- A definite refusal by the physical path: everything since the block
      -- opened, the marker included, is rolled back and nothing moved.
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
      RETURN jsonb_build_object('ok', false, 'reason', v_msg,
                                'detail', CASE WHEN pg_input_is_valid(v_detail, 'jsonb') THEN v_detail::jsonb END);
    WHEN SQLSTATE 'PLT04' THEN
      -- An anchor the guard should have held is not where the hand left it.
      -- The block is rolled back and its seat locks released before the
      -- Cluster freezes.
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
      RETURN public.fn_lightning_settlement_freeze(h.cluster_id, h.cluster_epoch, p_hand_id, i.id, p_request_id, v_msg,
        CASE WHEN pg_input_is_valid(v_detail, 'jsonb') THEN v_detail::jsonb END);
    WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
      IF v_msg LIKE 'atomic hand commit refused%' THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'physical_settlement_refused', 'detail', to_jsonb(v_msg));
      END IF;
      RAISE;
  END;

  RETURN v_receipt || jsonb_build_object('accepted_lease_generation',
    (SELECT c.post_commit_payload #> '{accepted_hand_facts,horse_journal_identity,lease_generation}'
       FROM public.hand_atomic_commits c WHERE c.hand_id = v_hh AND c.table_id = p_host_table_id));
END
$function$;

-- fn_lightning_alert_raise.sql
CREATE OR REPLACE FUNCTION public.fn_lightning_alert_raise(p_check text, p_cluster_id uuid, p_key text, p_severity text, p_message text, p_context jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
END
$function$;

-- fn_cash_cluster_commit_lightning.sql
CREATE OR REPLACE FUNCTION public.fn_cash_cluster_commit_lightning(p_game_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g          record;
  v_conv     record;
  v_state    jsonb;
  v_inflight integer;
  v_before   numeric;
  v_after    numeric;
  v_locked_seats uuid[];
  v_seated   integer;
  v_pool     integer;
  v_orphan   integer;
  v_stranded integer;
  v_epoch    integer;
  v_unobserved        integer;
  v_unobserved_tables jsonb;
  v_stragglers        integer;
BEGIN
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'platform_frozen');
  END IF;

  -- LIGHTNING PHASE 7 REMEDIATION (20261007222717): THE HAND BOUNDARY IS
  -- POLLED BEFORE THE LOCK. The tick asks this every pass while the member
  -- tables finish their hands, and the cheap not-ready answer does not need,
  -- and no longer takes, the Cluster row every formation, tick and conversion
  -- serialises on. The authoritative count below still runs under the lock.
  SELECT count(*)::integer INTO v_inflight
    FROM public.hand_state_snapshots h
    JOIN public.tables tb ON tb.id = h.table_id
   WHERE tb.cluster_id = p_game_id
     AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND h.is_complete = false
     AND h.updated_at > clock_timestamp() - interval '6 hours';
  IF v_inflight > 0 THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'hands_in_flight',
      'hands_in_flight', v_inflight);
  END IF;

  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'not_found');
  END IF;

  SELECT * INTO v_conv FROM public.cash_cluster_conversion
   WHERE cluster_id = g.id AND conversion_request_id = p_request_id;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.cash_cluster_conversion
                WHERE conversion_request_id = p_request_id) THEN
      RETURN jsonb_build_object('ok', false, 'converted', false,
        'reason', 'request_id_belongs_to_another_cluster');
    END IF;
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'no_such_conversion');
  END IF;

  -- F13, the half a lock cannot give you. A retry of a request that already
  -- committed is answered with what happened, not refused: a worker that is
  -- told "no" retries, and a worker that is told "committed at epoch 3"
  -- stops.
  IF v_conv.status = 'committed' THEN
    -- converted IS READ OFF THE CLUSTER, NOT OFF THE RECORD. An earlier cut
    -- asserted converted: true from v_conv.status alone, before any test of
    -- the mode. The record says what this conversion DID; the mode says what
    -- the Cluster IS, and Phase 10's revert will make those two different by
    -- design - a Cluster back in must_move whose conversion row still says
    -- committed. Answering converted: true about it would be the same defect
    -- begin_pending_on carried: the truth in the payload and the boolean
    -- wrong. ok stays true because the request did succeed; converted says
    -- whether the Cluster is Lightning now.
    RETURN jsonb_build_object('ok', true,
      'converted', g.cluster_mode = 'lightning',
      'reason', 'already_committed',
      'conversion_id', v_conv.id, 'epoch_after', v_conv.epoch_after,
      'cluster_mode', g.cluster_mode);
  END IF;
  IF v_conv.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'converted', false,
      'reason', 'conversion_already_closed',
      'status', v_conv.status, 'abort_reason', v_conv.abort_reason,
      'cluster_mode', g.cluster_mode);
  END IF;
  IF g.cluster_mode <> 'pending_on' THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'wrong_state',
      'cluster_mode', g.cluster_mode);
  END IF;

  -- Step 9.
  SELECT count(*)::integer INTO v_inflight
    FROM public.hand_state_snapshots h
    JOIN public.tables tb ON tb.id = h.table_id
   WHERE tb.cluster_id = g.id
     -- THE SAME TABLE FILTERS THE REST OF THIS FILE CARRIES. Without them an
     -- abandoned ended_at IS NULL row on a CLOSED or soft-deleted table blocks
     -- the conversion for six hours and no operator can clear it, because
     -- nothing will ever end a hand at a table that is gone. That is the exact
     -- wedge the six-hour window was chosen to prevent, arriving by a
     -- different door.
     AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND h.is_complete = false
     AND h.updated_at > clock_timestamp() - interval '6 hours';
  IF v_inflight > 0 THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'hands_in_flight',
      'hands_in_flight', v_inflight);
  END IF;

  -- THE HALT IS A STOP ONLY ONCE THE ENGINE HAS SEEN IT (2026-09-26). A member
  -- table that is not halted at all is halted now; then every live member
  -- table an engine holds an unexpired lease on must have observed its halt.
  UPDATE public.tables tb
     SET dealing_halted_at = clock_timestamp(), dealing_halted_reason = 'lightning_pending_on'
   WHERE tb.cluster_id = g.id
     AND tb.dealing_halted_at IS NULL
     AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed';
  GET DIAGNOSTICS v_stragglers = ROW_COUNT;

  SELECT count(*)::integer, coalesce(jsonb_agg(tb.id ORDER BY tb.id), '[]'::jsonb)
    INTO v_unobserved, v_unobserved_tables
    FROM public.tables tb
    JOIN public.engine_table_leases l ON l.table_id = tb.id
   WHERE tb.cluster_id = g.id
     AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND l.heartbeat_at >= clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds())
     AND (tb.dealing_halted_at IS NULL
          OR tb.dealing_halt_observed_at IS NULL
          OR tb.dealing_halt_observed_at < tb.dealing_halted_at);
  IF v_unobserved > 0 OR v_stragglers > 0 THEN
    RETURN jsonb_build_object('ok', false, 'converted', false, 'reason', 'halt_not_observed',
      'tables_not_observed', v_unobserved, 'tables', v_unobserved_tables,
      'tables_newly_halted', v_stragglers);
  END IF;

  -- Steps 10 and 11.
  v_state := public.fn_cash_cluster_lightning_state(g.id);
  IF NOT EXISTS(SELECT 1 FROM public.cash_games policy
 WHERE policy.id=g.id AND policy.enabled AND policy.closed_at IS NULL
 AND policy.must_move AND policy.lightning_enabled AND policy.handedness=6
 AND policy.template_name IN ('action','madness')
 AND policy.ruleset_snapshot#>'{lightning,always_on}'='true'::jsonb
 AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d
   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL)) AND NOT coalesce((v_state -> 'verdict' ->> 'would_turn_on')::boolean, false) THEN
    -- 'converted' EXISTS BECAUSE 'ok' CANNOT CARRY THIS. A successful abort is
    -- ok: the function did exactly what it should. But a caller that branches
    -- on ok alone would read a self-abort as a conversion, so the one question
    -- a caller actually has - did this Cluster become Lightning - is answered
    -- by its own boolean rather than by reading a reason string.
    RETURN public.fn_cash_cluster_abort_pending_on(
      g.id, p_request_id, 'population_fell_below_on_threshold_at_boundary')
      || jsonb_build_object('ok', false, 'converted', false);
  END IF;

  -- A pool session MUST name a cash session; the column is NOT NULL, and the
  -- subordination is the point: "Entering/exiting Lightning does not create a
  -- new cash session." So a seated eligible player with no open Cluster
  -- session cannot enter the pool, and this refuses the whole conversion
  -- rather than converting around them - leaving an eligible player seated at
  -- a table that has stopped dealing, in a Cluster that believes it is a pool,
  -- is the stranding the specification forbids.
  --
  -- Measured before this was written: on the busiest live Cluster, all 34
  -- eligible players carry an open session with cluster_id set, and the estate
  -- has 174 open Cluster sessions against 169 live Cluster chairs. This is
  -- therefore a refusal that should never fire, which is exactly the kind that
  -- must be counted rather than assumed.
  -- PER PLAYER, NOT PER SEAT, AND ASKING THE INSERT'S OWN QUESTION. An earlier
  -- cut counted seat ROWS, so a player seated on two member boards whose only
  -- open session was scoped to one of them was counted an orphan against the
  -- other seat - and refused the whole Cluster's conversion while the INSERT
  -- would happily have found their session. Both now ask: does this PLAYER
  -- have an open session reachable from ANY of their seats in this Cluster.
  SELECT count(*)::integer INTO v_orphan FROM (
    SELECT ts.user_id
      FROM public.table_seats ts
      JOIN public.tables tb ON tb.id = ts.table_id
     WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
       AND coalesce(tb.lifecycle, '') <> 'closed'
       AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
       AND coalesce(ts.is_sitting_out, false) = false
       AND coalesce(ts.leave_pending, false) = false
       AND coalesce(ts.stack, 0) > 0
     GROUP BY ts.user_id
    HAVING NOT EXISTS (
       SELECT 1 FROM public.cash_player_session s
        WHERE s.player_id = ts.user_id AND s.closed_at IS NULL
          AND (s.cluster_id = g.id
               OR s.scope_id IN (SELECT id FROM public.tables WHERE cluster_id = g.id)
               OR s.table_id IN (SELECT id FROM public.tables WHERE cluster_id = g.id)))
  ) o;
  IF v_orphan > 0 THEN
    RETURN public.fn_cash_cluster_abort_pending_on(
      g.id, p_request_id, format('%s eligible seated player(s) have no open cash session', v_orphan))
      || jsonb_build_object('ok', false, 'converted', false);
  END IF;

  -- A CONVERSION LOCKS THE SEATS IT ENTERS (2026-10-09, Phase 12 load and
  -- chaos): the live seats FOR SHARE in seat-id order, the order
  -- fn_cash_cluster_commit_must_move takes, before anything below reads
  -- them. A player standing up at this moment either finishes first (and is
  -- then no longer live here) or waits for this commit (and the seat
  -- trigger then closes the pool session it can now see). Without it the
  -- departing seat entered the pool after its own trigger had run, and the
  -- ghost session refused every later reversion. The chip total is taken
  -- over exactly the seats locked here (and any row this transaction wrote),
  -- so an arrival committing in between is not mistaken for moved money.
  SELECT coalesce(array_agg(x.id ORDER BY x.id), ARRAY[]::uuid[]) INTO v_locked_seats FROM (
    SELECT ts.id FROM public.table_seats ts
     WHERE ts.left_at IS NULL
       AND ts.table_id IN (SELECT tb.id FROM public.tables tb WHERE tb.cluster_id = g.id)
     ORDER BY ts.id
       FOR SHARE) x;

  -- THE MODE CHANGES UNDER THE CLUSTER'S MODE LOCK (2026-10-15, Lightning
  -- Phase 12 load and chaos): EXCLUSIVE, after the seat FOR SHARE above (a
  -- seat writer holds its row until its commit, where its deferred trigger
  -- asks for this lock SHARED; waiting for a seat while holding this would
  -- deadlock with it) and before anything below reads the seats into the
  -- pool. Every arrival whose seat trigger got in first has committed by the
  -- time this returns, and each statement below takes a fresh snapshot, so
  -- the pool INSERT enters it; every arrival after waits for this commit and
  -- reads 'lightning' itself. Nothing below takes a seat row lock.
  PERFORM pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lightning_cluster_mode:' || g.id::text, 0));

  -- Step 12, first half.
  SELECT coalesce(sum(ts.stack), 0) INTO v_before
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND ts.left_at IS NULL
     AND (ts.id = ANY (v_locked_seats) OR ts.xmin = pg_current_xact_id()::xid);

  -- Step 13. ca.epoch_reason is read by fn_cash_cluster_epoch_follows_its_game
  -- for cash_cluster_epoch.started_by; without it the row records 'unstated',
  -- and an epoch nobody can explain is an epoch nobody can audit.
  PERFORM set_config('ca.epoch_reason', 'lightning_on', true);
  -- The epoch writer records cluster_epoch_started with this request.
  PERFORM set_config('ca.request_id', p_request_id::text, true);
  v_epoch := g.cluster_epoch + 1;
  -- 20261008043021: A STALE DWELL SIGHTING DOES NOT SURVIVE RE-CONVERSION.
  -- A sighting recorded in a previous Lightning epoch would otherwise let the
  -- new epoch open PENDING_OFF on one observation.
  UPDATE public.cash_games
     SET cluster_mode = 'lightning', cluster_epoch = v_epoch, lightning_off_condition_since = NULL, updated_at = now()
   WHERE id = g.id;

  -- Steps 14 to 19. THE ONLY WRITE THAT CREATES ANYTHING FOR A PLAYER, AND IT
  -- POINTS AT WHAT THEY ALREADY HAD. cash_player_session_id is the player's
  -- EXISTING open session - not a new one. "A Lightning Pool Session is
  -- subordinate to the continuous Cash Player Session. Entering/exiting
  -- Lightning does not create a new cash session."
  --
  -- The eligibility predicate is fn_cash_cluster_live_eligible's seated half,
  -- restated here because that function returns a COUNT and this needs the
  -- SET. They must agree exactly: a player counted toward the threshold who
  -- did not enter the pool is a player the conversion left behind, and one who
  -- entered without being counted is a player who arrived from nowhere. The
  -- read-back asserts the two agree rather than trusting that they do.
  --
  -- NO is_horse ANYWHERE. Law 10.5: a horse counts exactly like a human, and
  -- is pinned twice in TheTablesOpenAndCloseThemselves.law.test.ts against the
  -- worklist and the balancer. A horse over the threshold enters the pool like
  -- anyone else.
  INSERT INTO public.lightning_pool_session (
    cluster_id, cluster_epoch, player_id, cash_player_session_id,
    state, entered_at, starting_stack, anchor_seat_id)
  SELECT DISTINCT ON (ts.user_id)
         g.id, v_epoch, ts.user_id,
         (SELECT s.id FROM public.cash_player_session s
           WHERE s.player_id = ts.user_id AND s.closed_at IS NULL
             AND (s.cluster_id = g.id
                  OR s.scope_id IN (SELECT id FROM public.tables WHERE cluster_id = g.id)
                  OR s.table_id IN (SELECT id FROM public.tables WHERE cluster_id = g.id))
           -- coalesce, NOT a bare boolean DESC. cash_player_session.cluster_id
           -- is a nullable added column, so for a session matched only by its
           -- table scope the key is NULL - and DESC implies NULLS FIRST, which
           -- put exactly the session this ORDER BY exists to deprioritise at
           -- the top. A player holding both an open cluster-scoped session and
           -- an open table-scoped one - a shape cash_player_session_one_open
           -- explicitly permits - got the wrong parent on their pool session.
           ORDER BY coalesce(s.cluster_id = g.id, false) DESC, s.opened_at DESC, s.id LIMIT 1),
         'active', clock_timestamp(), ts.stack, ts.id
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL
     AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0
   ORDER BY ts.user_id, ts.joined_at, ts.id;
  GET DIAGNOSTICS v_pool = ROW_COUNT;

  -- pool_player_joined, one per player the conversion entered (2026-09-26).
  INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
  SELECT g.id, 'pool_player_joined', jsonb_build_object(
           'cluster_id', g.id, 'cluster_epoch', v_epoch, 'player_id', ps.player_id,
           'pool_session_id', ps.id, 'anchor_seat_id', ps.anchor_seat_id,
           'starting_stack', ps.starting_stack, 'cash_player_session_id', ps.cash_player_session_id,
           'via', 'fn_cash_cluster_commit_lightning', 'conversion_id', v_conv.id, 'at', ps.entered_at),
         v_epoch, p_request_id
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = g.id AND ps.cluster_epoch = v_epoch AND ps.exited_at IS NULL
   ORDER BY ps.entered_at, ps.id;

  -- The halt is re-stamped rather than lifted. The tables are still not
  -- dealing, and now they are not dealing because the Cluster IS Lightning
  -- rather than because it is deciding - which is the difference Phase 10's
  -- revert will match on.
  --
  -- IT ALSO CATCHES A TABLE THAT ARRIVED AFTER step 6. An earlier cut matched
  -- only rows already carrying 'lightning_pending_on', so a table opened
  -- between PENDING_ON and here would have joined a Lightning Cluster and gone
  -- on dealing. The stood-down tick should make that unreachable; "should be
  -- unreachable" is the reason a guard is cheap, not the reason to omit it.
  UPDATE public.tables
     SET dealing_halted_at = coalesce(dealing_halted_at, clock_timestamp()),
         dealing_halted_reason = 'lightning'
   WHERE cluster_id = g.id
     AND coalesce(is_deleted, false) = false
     AND coalesce(lifecycle, '') <> 'closed'
     -- ONLY A HALT THIS CONVERSION PLACED, OR NO HALT AT ALL. `IS DISTINCT FROM
     -- 'lightning'` alone would rewrite a halt somebody else put there into
     -- one of ours, and Phase 10's revert - which matches on the reason -
     -- would then lift it. begin_pending_on already leaves a foreign halt
     -- alone and abort_pending_on already lifts only its own; this is the
     -- third of the three and it was the one that did not.
     AND (dealing_halted_at IS NULL OR dealing_halted_reason = 'lightning_pending_on');

  -- A LIGHTNING CONVERSION PROMOTES OPENING FEEDERS TO LIVE (20261202174000).
  UPDATE public.tables
     SET lifecycle = 'live',
         live_at = coalesce(live_at, clock_timestamp())
   WHERE cluster_id = g.id
     AND coalesce(is_deleted, false) = false
     AND lifecycle = 'opening';

  -- Step 12, second half. This cannot fail as written; it is here so that it
  -- starts failing the day somebody adds a write to table_seats above it.
  SELECT coalesce(sum(ts.stack), 0) INTO v_after
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND ts.left_at IS NULL
     AND (ts.id = ANY (v_locked_seats) OR ts.xmin = pg_current_xact_id()::xid);
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'LIGHTNING_CONVERSION_MOVED_MONEY: cluster % chip total went from % to %, and a mode change is a seating transition, not an economic transaction',
      g.id, v_before, v_after USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(DISTINCT ts.user_id)::integer INTO v_seated
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0;

  -- Nobody eligible may be left behind. This is the F15 half that a count
  -- cannot see: a Fast Fold storm at the threshold changes who is eligible,
  -- and the set that entered the pool must be the set that was counted.
  IF v_pool <> v_seated THEN
    RAISE EXCEPTION 'LIGHTNING_CONVERSION_LEFT_SOMEBODY_BEHIND: cluster % counted % eligible seated players and created % pool sessions',
      g.id, v_seated, v_pool USING ERRCODE = 'check_violation';
  END IF;

  -- AND THE ASSERTION THAT COUNTING CANNOT MAKE. v_pool and v_seated share a
  -- predicate, so a predicate that wrongly EXCLUDES a table makes both numbers
  -- smaller and they still agree - which is exactly how the nullable
  -- tables.lifecycle nearly stranded people here: the halt coalesced the NULL
  -- and the player-set queries did not, so a NULL-lifecycle table was stopped
  -- while its seated players were left out of the pool, at a table that was no
  -- longer dealing, in a Cluster that believed it owned them.
  --
  -- This asks the question from the OTHER side, over the tables this
  -- conversion actually halted, and it cannot be satisfied by a filter that
  -- narrows: if we stopped a table, every eligible player sitting at it must
  -- have somewhere to play.
  SELECT count(DISTINCT ts.user_id)::integer INTO v_stranded
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id
     AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND tb.dealing_halted_at IS NOT NULL
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0
     AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session s
                      WHERE s.cluster_id = g.id AND s.player_id = ts.user_id
                        AND s.cluster_epoch = v_epoch AND s.exited_at IS NULL);
  IF v_stranded > 0 THEN
    RAISE EXCEPTION 'LIGHTNING_CONVERSION_STRANDED_A_PLAYER: cluster % stopped a table with % eligible player(s) on it who have no pool session',
      g.id, v_stranded USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.cash_cluster_conversion
     SET status = 'committed', epoch_after = v_epoch, closed_at = clock_timestamp(),
         chips_at_commit = v_before
   WHERE id = v_conv.id;

  -- THE PLAYER IS TOLD THE ROOM IS OPEN (20261025025154). One private
  -- signal per pool session this conversion opened, on the owner-only
  -- profile-account:<player> Broadcast topic that every signed-in tab already
  -- holds (ProfileAccountSync). It is written inside this transaction, so it
  -- is delivered only if the conversion commits, and it carries no row
  -- value: the client answers it by re-reading fn_lightning_my_session.
  -- Every pool session is told, whoever holds it (CLAUDE.md 10.5).
  PERFORM realtime.send(
           jsonb_build_object('user_id', ps.player_id, 'cluster_id', g.id,
             'reason', 'lightning_room_opened', 'domains', '[]'::jsonb),
           'account_changed', 'profile-account:' || ps.player_id::text, true)
     FROM public.lightning_pool_session ps
    WHERE ps.cluster_id = g.id AND ps.cluster_epoch = v_epoch AND ps.exited_at IS NULL
    ORDER BY ps.entered_at, ps.id;

  -- Step 22.
  INSERT INTO public.cash_cluster_events (game_id, kind, payload, request_id)
  VALUES (g.id, 'lightning_on', jsonb_build_object(
    'conversion_id', v_conv.id, 'conversion_request_id', p_request_id,
    'from_mode', 'must_move', 'to_mode', 'lightning',
    'trigger_population', coalesce((v_state -> 'verdict' ->> 'live_eligible')::integer, 0),
    'on_threshold', coalesce((v_state -> 'thresholds' ->> 'on')::integer, 0),
    'off_threshold', coalesce((v_state -> 'thresholds' ->> 'off')::integer, 0),
    'epoch_before', g.cluster_epoch, 'epoch_after', v_epoch,
    'pool_sessions', v_pool, 'chip_total', v_before), p_request_id);

  RETURN jsonb_build_object('ok', true, 'converted', true, 'reason', 'lightning',
    'conversion_id', v_conv.id, 'cluster_mode', 'lightning',
    'epoch_before', g.cluster_epoch, 'epoch_after', v_epoch,
    'pool_sessions', v_pool, 'chip_total', v_before,
    'trigger_population', coalesce((v_state -> 'verdict' ->> 'live_eligible')::integer, 0));
END;
$function$;

-- fn_cash_seat_sitout.sql
CREATE OR REPLACE FUNCTION public.fn_cash_seat_sitout(p_table_id uuid, p_user_id uuid, p_occupancy_id uuid, p_sitting_out boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE seat public.table_seats%ROWTYPE; pool_id uuid; cluster uuid; owed integer := 0; blind boolean := false;
BEGIN
  IF public.fn_caller_is_engine() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Engine authority required' USING ERRCODE='42501'; END IF;
  IF public.fn_platform_frozen() THEN RAISE EXCEPTION 'PLATFORM_FROZEN' USING ERRCODE='55006'; END IF;
  IF p_sitting_out IS NULL THEN RAISE EXCEPTION 'Sit out intention required' USING ERRCODE='22023'; END IF;
  -- THE TABLE BEFORE THE SEAT (20261123024034). The seat UPDATE below fires
  -- zz_note_human_seat_seen, which writes this table row. Taken here, in the
  -- mode that write needs, the order is the hand lanes' own (table row, then
  -- seats), so a hand lane and this sit-out never wait on each other in a cycle.
  PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
  SELECT * INTO seat FROM public.table_seats ts WHERE ts.table_id=p_table_id AND ts.user_id=p_user_id
    AND ts.occupancy_id=p_occupancy_id AND ts.left_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF seat.leave_pending THEN RETURN NULL; END IF;
  SELECT g.id INTO cluster FROM public.tables t
    JOIN public.cash_games g ON g.id=t.cluster_id AND g.cluster_mode='lightning'
    WHERE t.id=seat.table_id;
  SELECT ps.id INTO pool_id FROM public.lightning_pool_session ps
    WHERE ps.cluster_id=cluster AND ps.anchor_seat_id=seat.id AND ps.player_id=p_user_id
      AND ps.exited_at IS NULL;
  IF cluster IS NOT NULL AND p_sitting_out THEN
    owed := (public.fn_cash_leave_check(p_user_id,p_table_id)->>'hands_remaining')::integer;
    IF owed IS NULL THEN RAISE EXCEPTION 'Hand count unavailable'; END IF;
    blind := owed > 0;
  END IF;
  IF cluster IS NOT NULL AND NOT p_sitting_out THEN
    IF pool_id IS NULL THEN RAISE EXCEPTION 'SESSION_CHANGED' USING ERRCODE='P2S02'; END IF;
    IF (public.fn_rg_require_not_excluded(p_user_id)->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RG_LIMIT' USING ERRCODE='P2S01';
    END IF;
    -- I'm Back withdraws an unconfirmed next-hand stop in the SAME original
    -- transition. A confirmed departure is already refused by leave_pending.
    UPDATE public.lightning_pool_session SET stop_requested_at=NULL,updated_at=clock_timestamp()
      WHERE id=pool_id AND player_id=p_user_id AND exited_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_CHANGED' USING ERRCODE='P2S02'; END IF;
  END IF;
  UPDATE public.table_seats SET is_sitting_out=p_sitting_out AND NOT blind
    WHERE id=seat.id RETURNING * INTO seat;
  IF cluster IS NOT NULL THEN
    -- The original owner also re-enters an earlier stopped pool when an
    -- obligation still stands. Classification must not depend on an open pool.
    PERFORM public.fn_cash_session_set_blind_off(p_table_id,p_user_id,blind);
    SELECT ps.id INTO pool_id FROM public.lightning_pool_session ps
      WHERE ps.cluster_id=cluster AND ps.anchor_seat_id=seat.id AND ps.player_id=p_user_id
        AND ps.exited_at IS NULL;
    IF NOT EXISTS (SELECT 1 FROM public.cash_player_session cs
      WHERE cs.player_id=p_user_id AND cs.scope_type='table' AND cs.scope_id=p_table_id
        AND cs.closed_at IS NULL AND cs.hr_blind_off IS NOT DISTINCT FROM blind) THEN
      RAISE EXCEPTION 'Blind off transition unconfirmed';
    END IF;
    -- Responsible gaming can waive the obligation in the existing owner.
    -- Never re-admit an excluded player or replace that owner's decision.
    IF blind THEN
      IF pool_id IS NOT NULL THEN owed := public.fn_lightning_hands_owed(pool_id,true);
      ELSE owed := (public.fn_cash_leave_check(p_user_id,p_table_id)->>'hands_remaining')::integer;
      END IF;
      IF owed IS NULL THEN RAISE EXCEPTION 'Hand count unavailable'; END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('seat',to_jsonb(seat),'pool_session_id',pool_id,'cluster_id',cluster,
    'sitting_out',p_sitting_out,'blind_off',blind,'hands_remaining',owed);
END
$function$;

-- fn_union_oversees_club.sql
CREATE OR REPLACE FUNCTION public.fn_union_oversees_club(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p_club_id IS NOT NULL AND p_user_id IS NOT NULL
     AND (public.fn_caller_is_engine() OR auth.uid() IS NOT DISTINCT FROM p_user_id)
     AND public.fn_union_overseer_of_record(
    COALESCE(
      (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1),
      (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id)
    ),
    p_user_id
  );
$function$;
