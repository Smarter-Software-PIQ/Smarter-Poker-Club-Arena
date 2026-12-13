-- 20261213111138_lightning_audit_sql_deadlocks_compliance_alerts_and_lobby_parity.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-13 11:11:38 UTC.
--
-- WHAT THIS CHANGES, AND WHY (2026-12-13, Wave C / Wave 2 Audit Hardening -
-- PostgreSQL 17 Deadlocks, Frozen-Cluster Immutability, Compliance Parity,
-- Alert Escalation, Lobby Enrichment, and Union Hub RLS):
--
--   1. Universal Deadlock Elimination (F1, F2, F3, F11):
--      - atomic_seat_cashout_locked (F1): pre-locks open lightning_pool_session
--        (ORDER BY id FOR UPDATE) and pending lightning_top_up_intents
--        (ORDER BY created_at, request_id FOR UPDATE) right after table_seats
--        FOR UPDATE and BEFORE fn_cash_session_close, establishing universal
--        lock order:
--          tables -> table_seats -> lightning_pool_session ->
--          lightning_top_up_intents -> cash_player_session.
--      - fn_lightning_owed_leave_returns_to_pool (F2): pre-locks open
--        lightning_pool_session (ORDER BY id FOR UPDATE) and cancels pending
--        top-up intents via lightning_top_up_finish(..., 'blind_off') BEFORE
--        locking cash_player_session; stamps stay_last_tick_at = clock_timestamp()
--        on hr_blind_off = true; applies RG / enforced cash restriction waiver
--        via fn_lightning_blind_off_waive and returns { returned: false,
--        waived: true, hands_remaining: 0 } without dropping leave_pending.
--      - fn_lightning_form_hand (F3): locks parent lightning_pool_session
--        FOR SHARE (ORDER BY ps.id) BEFORE child lightning_pool_slot FOR UPDATE
--        (ORDER BY sl.id), matching reaper and settlement.
--      - fn_lightning_presence_report & fn_lightning_settle_hand (F11):
--        pre-lock target lightning_pool_session rows in ascending id order
--        (and lightning_pool_slot in ascending id order in settle_hand) BEFORE
--        bulk UPDATEs so concurrent reports/settlements cannot AB/BA deadlock.
--
--   2. Frozen-Cluster Immutability, Sit-Out Parity, Split-Brain Guard,
--      Reaper Starvation & Multi-Session Binding (F5, F6, F7, F8, F9, F12, F13):
--      - fn_cash_session_set_blind_off & fn_lightning_blind_off_waive &
--        fn_cash_session_evaluate (F5, F13): refuse all mutations on frozen
--        clusters immediately; gate Classic Cash waiver branch on
--        coalesce(v_cluster_mode, '') NOT IN ('lightning','frozen','paused',
--        'pending_off','draining'); reset hr_blind_off = false on compliance
--        waiver across both waive and evaluate.
--      - fn_lightning_pool_enter & fn_cash_cluster_commit_lightning (F6, F9):
--        prefer the anchor's exact table cash_player_session; compute
--        confirmed blind-off owed status BEFORE rejecting is_sitting_out so
--        confirmed blind-off seats re-enter and convert without stranding.
--      - fn_lightning_reap_expired_disconnects (F7, F8, F12a): skip with
--        'leave_pending_in_flight' when anchor has leave_pending = true;
--        exclude already-transitioned blind-off sessions from the cursor so
--        they never starve newer evictions behind LIMIT p_limit; prioritize
--        rg_limit > restricted > stop_playing > disconnect_expired in exit
--        reason attribution and event payloads.
--      - fn_lightning_request_room_departure & fn_cash_seat_sitout (F12b):
--        re-check owed hands after fn_cash_session_set_blind_off so waived
--        0-owed departures fall through cleanly to fn_request_seat_departure
--        (blind_off: false, hands_remaining: 0) and waived sit-outs report
--        blind_off: false and preserve is_sitting_out = true; refuse
--        RESTRICTED return from sit-out with SQLSTATE P2S01 beside RG_LIMIT.
--
--   3. Alert Escalation, Conversion Epoch Clamping, Reliability Fingerprint,
--      Entity ID & Partial Index Alignment (F4, F10, Engine #4):
--      - fn_lightning_alert_raise: carry coalesce(p_cluster_id::text,
--        p_context ->> 'table_id') as entity_id; stamp 'scope_id' = p_key in
--        context so Reliability Controller assigns a distinct fingerprint per
--        check; supersede an unresolved warning with a new critical row on
--        escalation so trg_ca_financial_alert_incident fires.
--      - fn_lightning_alert_sweep: clamp stranded_anchor_seat since_at by
--        active cash_cluster_epoch.started_at, honor the 6-minute non-blind-off
--        sit-out grace window, push NOT EXISTS (open pool session) before
--        LATERAL max(exited_at), use ts.leave_pending IS TRUE in B9/Section C
--        to match the partial index, and align Section C stalled_blind_off
--        table-liveness and active-dealing predicates with B8.
--
--   4. Lobby Payload & Union Hub RLS (Client C1/C2 SQL half, F13):
--      - fn_cash_game_lobby: emit club_id & union_id on game, occupancy_id on
--        seats, honor asked_before_hr / asked_before_bw exemptions when
--        leave_pending IS TRUE, and emit hr_blind_off only while
--        hands_remaining > 0.
--      - fn_union_oversees_club: resolve union hub clubs (clubs.is_union IS
--        TRUE or unions.id = p_club_id) via fn_union_overseer_of_record so
--        pure union_admins can read union tables and seats cleanly.
--
-- Single bounded atomic transaction (1s lock_timeout, 5s statement_timeout).
-- Zero existing seat or money rows modified. Zero horse branches (Law 10.5).
-- @live-proof: (md5(pg_get_functiondef('public.atomic_seat_cashout_locked(uuid,uuid,integer,text)'::regprocedure)) = 'e52a76e764d64e30726f793cac62cc92' AND md5(pg_get_functiondef('public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)'::regprocedure)) = '44d67a9207bd3d30150b0c4e77df7267' AND md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure)) = 'f3a63f863063f1f38dc80c971d918716' AND md5(pg_get_functiondef('public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)'::regprocedure)) = '353342fb1d0c93d28126ddcaa2c40d1b' AND md5(pg_get_functiondef('public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)'::regprocedure)) = '7e0f57c0420f3ddc8d99ba854ab5b6c5' AND md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure)) = 'd9de3a68c04f27156747d5750bedc23c' AND md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure)) = 'acc803e6716136217404044717e06ca4' AND md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure)) = '00dd78ff6dc7406c566337d0d8fab5c7' AND md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure)) = '96210e4c4eddd3af55e9fb0ff2961bb1' AND md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure)) = 'fc8d0840e91c62acf6350bec53af5be7' AND md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure)) = '06e7a46998d41e36792f61bcf4b5066a' AND md5(pg_get_functiondef('public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure)) = 'b92bdcf51e65620eb7afa2e39fcba5a3' AND md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure)) = '5b175c890aa8cd08940baf41b4372f15' AND md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure)) = '7bff4fe8020f767aea5253b5e29d54a3' AND md5(pg_get_functiondef('public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure)) = 'd95782478bbc68e0ddbe7bef14202714' AND md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure)) = '84e691e70d43e333b11053473b032aa8' AND md5(pg_get_functiondef('public.fn_union_oversees_club(uuid,uuid)'::regprocedure)) = '446301cdbc66b1ca26fb6c440b0be855')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre_images$
BEGIN
  IF md5(pg_get_functiondef('public.atomic_seat_cashout_locked(uuid,uuid,integer,text)'::regprocedure))
       IS DISTINCT FROM '9015556503f3641fc303b8ccf1ef0cc4' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: atomic_seat_cashout_locked';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)'::regprocedure))
       IS DISTINCT FROM '70b55ca88d6de6d05412d292a9f206fb' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_owed_leave_returns_to_pool';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM '1c9ad5a5905372a8807f7ce8d7ae8885' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_form_hand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'eb29c7bc94990a06365061ed3c309613' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_presence_report';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)'::regprocedure))
       IS DISTINCT FROM '190995f1841c84ececd93b405887497d' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_settle_hand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM '6b0b195dac5a83d49c503e83e6afeac6' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_alert_raise';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'cc9429ddf1ce4d9c79f5fca5ce3df039' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_alert_sweep';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '40e87bbe416879987558db61ae9bc22f' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_cash_session_set_blind_off';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM '36ca8468c5ee55c623861f6e54f02365' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_blind_off_waive';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'c7739019f40ed86358ff4b4c60b7231e' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_cash_session_evaluate';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'ce08ecdc5514e572819999d98823fc1d' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_pool_enter';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'e2842f54e70d26b67e9c310393bf5089' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_cash_cluster_commit_lightning';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM '9076ac41b24afb562ce4f17074f32331' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_reap_expired_disconnects';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM 'a9b2dff015562f77a0cc470427b032f3' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_lightning_request_room_departure';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM 'bc2872837ed14e560495c3e39c7af454' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_cash_seat_sitout';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure))
       IS DISTINCT FROM 'a75d5fa328a88ca04c906075919962cb' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_cash_game_lobby';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_oversees_club(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '2ed531f458d444966db24ee271636acd' THEN
    RAISE EXCEPTION 'LIGHTNING_AUDIT_PREIMAGE_DRIFTED: fn_union_oversees_club';
  END IF;
END $pre_images$;

-- 1. atomic_seat_cashout_locked (F1): pre-lock open lightning_pool_session and
--    pending lightning_top_up_intents BEFORE fn_cash_session_close so cashout
--    obeys universal lock order:
--      tables -> table_seats -> lightning_pool_session ->
--      lightning_top_up_intents -> cash_player_session.
DO $patch_cashout$
DECLARE
  v_sig          constant regprocedure := 'public.atomic_seat_cashout_locked(uuid,uuid,integer,text)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_co$  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'stack', 0, 'reason', 'no_active_seat');
  END IF;

  -- Cash amounts must be valid BEFORE the credit, idempotency record and$o_co$;
  v_new          constant text := $n_co$  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'stack', 0, 'reason', 'no_active_seat');
  END IF;

  -- CANONICAL LOCK ORDER (20261213111138, F1): pre-lock any open Lightning
  -- pool session and any pending top-up intents for this seat BEFORE
  -- fn_cash_session_close locks cash_player_session, matching the deferred
  -- seat-exit trigger and preventing AB/BA deadlocks against the disconnect
  -- reaper and top-up completion.
  IF v_tournament IS NULL THEN
    PERFORM 1
      FROM public.lightning_pool_session ps
     WHERE ps.anchor_seat_id = v_seat.id
       AND ps.exited_at IS NULL
     ORDER BY ps.id
     FOR UPDATE;

    PERFORM 1
      FROM smarter_private.lightning_top_up_intents tui
     WHERE tui.table_id = p_table_id
       AND tui.user_id = p_user_id
       AND tui.status = 'pending'
     ORDER BY tui.created_at, tui.request_id
     FOR UPDATE;
  END IF;

  -- Cash amounts must be valid BEFORE the credit, idempotency record and$n_co$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'CASHOUT_LOCK_ORDER_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASHOUT_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_cashout$;

-- 2. fn_lightning_owed_leave_returns_to_pool (F2): pre-lock open
--    lightning_pool_session and cancel uncharged top-up intents BEFORE locking
--    cash_player_session, stamp stay_last_tick_at on hr_blind_off = true, and
--    honor RG / enforced cash restriction waivers without stranding the seat.
DO $patch_owed_leave$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_ol$  -- The leave door itself decides what is owed, exactly as it refuses the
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
    'cluster_id', v_cluster, 'occupancy_id', p_occupancy_id);$o_ol$;
  v_new          constant text := $n_ol$  -- The leave door itself decides what is owed, exactly as it refuses the
  -- cash-out (and fn_lightning_hands_owed asks the same question).
  v_owed := coalesce((public.fn_cash_leave_check(p_user_id, p_table_id) ->> 'hands_remaining')::integer, 0);
  IF v_owed <= 0 THEN
    RETURN jsonb_build_object('returned', false, 'reason', 'not_owed');
  END IF;

  -- CANONICAL LOCK ORDER (20261213111138, F2): pre-lock open
  -- lightning_pool_session and cancel uncharged top-up intents BEFORE locking
  -- cash_player_session (either via waiver or hr_blind_off update).
  PERFORM 1
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = v_cluster
     AND ps.player_id = p_user_id
     AND ps.exited_at IS NULL
   ORDER BY ps.id
   FOR UPDATE;

  PERFORM smarter_private.lightning_top_up_finish(p_table_id, p_user_id, 'blind_off');

  -- Compliance waiver parity: an RG-excluded or cash-restricted player cannot
  -- be dealt blind-off hands, so waive owed hands and leave their queued
  -- departure intact instead of stranding them out of the pool.
  IF (public.fn_rg_require_not_excluded(p_user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
    PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_cluster, 'rg_limit');
    v_owed := coalesce((public.fn_cash_leave_check(p_user_id, p_table_id) ->> 'hands_remaining')::integer, 0);
    IF v_owed <= 0 THEN
      RETURN jsonb_build_object('returned', false, 'waived', true, 'hands_remaining', 0,
        'reason', 'rg_limit', 'cluster_id', v_cluster, 'occupancy_id', p_occupancy_id);
    END IF;
  ELSIF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
        AND public.fn_ca_player_restricted(p_user_id, 'cash') THEN
    PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_cluster, 'restricted');
    v_owed := coalesce((public.fn_cash_leave_check(p_user_id, p_table_id) ->> 'hands_remaining')::integer, 0);
    IF v_owed <= 0 THEN
      RETURN jsonb_build_object('returned', false, 'waived', true, 'hands_remaining', 0,
        'reason', 'restricted', 'cluster_id', v_cluster, 'occupancy_id', p_occupancy_id);
    END IF;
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

  UPDATE public.lightning_pool_session ps
     SET stop_requested_at = NULL,
         updated_at = clock_timestamp()
   WHERE ps.cluster_id = v_cluster
     AND ps.player_id = p_user_id
     AND ps.exited_at IS NULL
     AND ps.stop_requested_at IS NOT NULL;

  UPDATE public.cash_player_session
     SET hr_blind_off = true,
         stay_last_tick_at = clock_timestamp()
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
     AND closed_at IS NULL;

  RETURN jsonb_build_object('returned', true, 'hands_remaining', v_owed,
    'cluster_id', v_cluster, 'occupancy_id', p_occupancy_id);$n_ol$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'OWED_LEAVE_RETURN_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'OWED_LEAVE_RETURN_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_owed_leave$;

-- 3. fn_lightning_form_hand (F3): lock parent lightning_pool_session FOR SHARE
--    (ORDER BY ps.id) BEFORE child lightning_pool_slot FOR UPDATE (ORDER BY
--    sl.id) so formation never deadlocks with reaper or settlement.
DO $patch_form_hand$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_fh$  -- BARRIER STEP 1, AND THE LOCK THAT MAKES IT MEAN SOMETHING. The slots are
  -- taken FOR UPDATE in player_id order - a fixed order, so two matchers
  -- racing for an overlapping candidate set queue rather than deadlock.
  PERFORM 1 FROM public.lightning_pool_slot sl
   WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
     AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand)
   ORDER BY sl.player_id
   FOR UPDATE;

  -- AND THEIR POOL SESSIONS, FOR SHARE (2026-09-26), in pool session id order
  -- and BEFORE a single stack is read. From here to commit no other
  -- transaction can change a candidate's starting_stack, net_result,
  -- ending_stack or exited_at, so the stack_before snapshotted below is the
  -- stack that is still there when the hand commits, and the money guard at the
  -- end measures what THIS transaction did and nothing else. A settlement
  -- writing to one of these players waits for the formation, which is
  -- milliseconds.
  PERFORM 1 FROM public.lightning_pool_session ps
   WHERE ps.id IN (SELECT sl.pool_session_id FROM public.lightning_pool_slot sl
                    WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
                      AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand))
   ORDER BY ps.id
   FOR SHARE;$o_fh$;
  v_new          constant text := $n_fh$  -- CANONICAL LOCK ORDER (20261213111138, F3): parent lightning_pool_session
  -- FOR SHARE (ORDER BY ps.id) BEFORE child lightning_pool_slot FOR UPDATE
  -- (ORDER BY sl.id), matching fn_lightning_reap_expired_disconnects and
  -- fn_lightning_settle_hand so formation never AB/BA deadlocks against them.
  -- From here to commit no other transaction can change a candidate's
  -- starting_stack, net_result, ending_stack or exited_at, so stack_before
  -- is snapshotted cleanly before a single stack is read.
  PERFORM 1 FROM public.lightning_pool_session ps
   WHERE ps.id IN (SELECT sl.pool_session_id FROM public.lightning_pool_slot sl
                    WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
                      AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand))
   ORDER BY ps.id
   FOR SHARE;

  -- BARRIER STEP 1, AND THE LOCK THAT MAKES IT MEAN SOMETHING. The slots are
  -- taken FOR UPDATE in ascending slot id order - matching settlement so
  -- concurrent matchers and settlers queue rather than deadlock.
  PERFORM 1 FROM public.lightning_pool_slot sl
   WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
     AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand)
   ORDER BY sl.id
   FOR UPDATE;$n_fh$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_FORM_HAND_LOCK_ORDER_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_FORM_HAND_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_form_hand$;

-- 4. fn_lightning_presence_report (F11): pre-lock all target open
--    lightning_pool_session rows in ascending id order BEFORE bulk UPDATEs.
DO $patch_presence$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_pr$  -- THE DISCONNECTS. Only an unstamped open session changes, so the original$o_pr$;
  v_new          constant text := $n_pr$  -- CANONICAL LOCK ORDER (20261213111138, F11): pre-lock all target open pool
  -- sessions in ascending id order BEFORE either bulk UPDATE so concurrent
  -- presence reports with reversed or overlapping player arrays never deadlock.
  PERFORM 1
    FROM public.lightning_pool_session s
   WHERE s.cluster_id = g.id
     AND s.exited_at IS NULL
     AND (s.player_id = ANY (coalesce(p_disconnected, ARRAY[]::uuid[]))
          OR s.player_id = ANY (coalesce(p_reconnected, ARRAY[]::uuid[])))
   ORDER BY s.id
   FOR UPDATE;

  -- THE DISCONNECTS. Only an unstamped open session changes, so the original$n_pr$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_PRESENCE_REPORT_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_PRESENCE_REPORT_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_presence$;

-- 5. fn_lightning_settle_hand (F11): pre-lock target lightning_pool_session
--    (ORDER BY ps.id FOR UPDATE) then lightning_pool_slot (ORDER BY sl.id FOR
--    UPDATE) right after Step 5 (table_seats FOR UPDATE) and BEFORE Step 6
--    (fn_ca_commit_hand_settlement, which may lock cash_player_session via
--    pending addons), guaranteeing universal total lock order:
--    tables -> table_seats -> lightning_pool_session -> lightning_pool_slot -> cash_player_session.
DO $patch_settle_hand$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_sh$    -- 6. THE PHYSICAL RECORD AND ITS POST-COMMIT ENVELOPE, built exactly as the$o_sh$;
  v_new          constant text := $n_sh$    -- CANONICAL LOCK ORDER (20261213111138, F11): lock parent pool sessions
    -- then child pool slots in ascending id order right after Step 5 anchor
    -- table_seats locks and BEFORE Step 6 (fn_ca_commit_hand_settlement, which
    -- can lock cash_player_session via pending addon resolution), preventing
    -- any 3-way deadlock cycle against reaper/blind-off/addon paths.
    PERFORM 1
      FROM public.lightning_pool_session ps
     WHERE ps.id IN (SELECT (x ->> 'pool_session_id')::uuid FROM jsonb_array_elements(v_p) x)
     ORDER BY ps.id
     FOR UPDATE;
    PERFORM 1
      FROM public.lightning_pool_slot sl
     WHERE sl.id IN (SELECT (x ->> 'pool_slot_id')::uuid FROM jsonb_array_elements(v_p) x)
     ORDER BY sl.id
     FOR UPDATE;

    -- 6. THE PHYSICAL RECORD AND ITS POST-COMMIT ENVELOPE, built exactly as the$n_sh$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_SETTLE_HAND_LOCK_ORDER_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_SETTLE_HAND_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_settle_hand$;

-- 6. fn_lightning_alert_raise (F4): populate entity_id for standalone Classic
--    Cash alerts, include scope_id in context for distinct Reliability
--    Controller fingerprints, and escalate unresolved warning alerts to a new
--    critical row so trg_ca_financial_alert_incident fires.
CREATE OR REPLACE FUNCTION public.fn_lightning_alert_raise(
  p_check text,
  p_cluster_id uuid,
  p_key text,
  p_severity text,
  p_message text,
  p_context jsonb
)
RETURNS text
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id        uuid;
  v_sev       text := lower(coalesce(p_severity, 'info'));
  v_entity_id text := coalesce(p_cluster_id::text, p_context ->> 'table_id');
  v_recent    integer;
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
  v_id := public.fn_raise_server_financial_alert(
    p_severity, 'lightning_alerts', p_message,
    coalesce(p_context, '{}'::jsonb) || jsonb_build_object(
      'check', p_check, 'cluster_id', p_cluster_id, 'scope_id', p_key),
    p_key, v_entity_id);
  RETURN CASE WHEN v_id IS NULL THEN 'rate_limited' ELSE 'raised' END;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_alert_raise(text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_raise(text, uuid, text, text, text, jsonb) TO service_role;

-- 7. fn_lightning_alert_sweep (F10, Engine #4): clamp stranded_anchor_seat
--    since_at by active cash_cluster_epoch.started_at, honor 6-minute sit-out
--    grace window, push NOT EXISTS (open pool session) before LATERAL
--    max(exited_at), use ts.leave_pending IS TRUE in B9/Section C for partial
--    index matching, and align Section C stalled_blind_off with B8.
DO $patch_alert_sweep$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_as1$            SELECT ts.id AS seat_id, ts.table_id, ts.user_id,
                   coalesce(ts.is_sitting_out, false) AS is_sitting_out,
                   coalesce(ts.leave_pending, false) AS leave_pending,
                   st.since_at,
                   row_number() OVER (ORDER BY st.since_at, ts.id) AS rn
              FROM public.tables tb
              JOIN public.table_seats ts
                ON ts.table_id = tb.id
               AND ts.left_at IS NULL
               AND ts.user_id IS NOT NULL
               AND coalesce(ts.stack, 0) > 0
               AND coalesce(ts.leave_pending, false) = false
              JOIN LATERAL (
                SELECT GREATEST(
                         ts.joined_at,
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = ts.id
                               AND ps.player_id = ts.user_id
                               AND ps.entered_at >= ts.joined_at
                               AND ps.exited_at IS NOT NULL),
                           ts.joined_at)) AS since_at
              ) st ON true
             WHERE tb.cluster_id = c.id
               AND coalesce(tb.is_deleted, false) = false
               AND coalesce(tb.lifecycle, '') <> 'closed'
               AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                WHERE ps.cluster_id = c.id
                                  AND ps.player_id = ts.user_id
                                  AND ps.exited_at IS NULL)
               AND st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(ts.user_id, c.id) IS NULL$o_as1$;
  v_n1           constant text := $n_as1$            SELECT cand.seat_id, cand.table_id, cand.user_id,
                   cand.is_sitting_out, cand.leave_pending,
                   st.since_at,
                   row_number() OVER (ORDER BY st.since_at, cand.seat_id) AS rn
              FROM (
                SELECT ts.id AS seat_id, ts.table_id, ts.user_id, ts.joined_at,
                       coalesce(ts.is_sitting_out, false) AS is_sitting_out,
                       coalesce(ts.leave_pending, false) AS leave_pending,
                       ce.started_at AS epoch_started_at
                  FROM public.tables tb
                  JOIN public.table_seats ts
                    ON ts.table_id = tb.id
                   AND ts.left_at IS NULL
                   AND ts.user_id IS NOT NULL
                   AND coalesce(ts.stack, 0) > 0
                   AND coalesce(ts.leave_pending, false) = false
                  LEFT JOIN public.cash_cluster_epoch ce
                    ON ce.cluster_id = c.id
                   AND ce.epoch = c.cluster_epoch
                   AND ce.ended_at IS NULL
                 WHERE tb.cluster_id = c.id
                   AND coalesce(tb.is_deleted, false) = false
                   AND coalesce(tb.lifecycle, '') <> 'closed'
                   AND (coalesce(ts.is_sitting_out, false) = false
                        OR EXISTS (SELECT 1 FROM public.cash_player_session cps
                                    WHERE cps.player_id = ts.user_id
                                      AND cps.scope_type = 'table'
                                      AND cps.scope_id = ts.table_id
                                      AND cps.closed_at IS NULL
                                      AND cps.hr_blind_off IS TRUE)
                        OR coalesce(ts.sit_out_at, ts.joined_at) <= v_now - interval '6 minutes')
                   AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                    WHERE ps.cluster_id = c.id
                                      AND ps.player_id = ts.user_id
                                      AND ps.exited_at IS NULL)
              ) cand
              JOIN LATERAL (
                SELECT GREATEST(
                         cand.joined_at,
                         coalesce(cand.epoch_started_at, cand.joined_at),
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = cand.seat_id
                               AND ps.player_id = cand.user_id
                               AND ps.entered_at >= cand.joined_at
                               AND ps.exited_at IS NOT NULL),
                           cand.joined_at)) AS since_at
              ) st ON true
             WHERE st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(cand.user_id, c.id) IS NULL$n_as1$;
  v_o2           constant text := $o_as2$       WHERE ts.left_at IS NULL
         AND coalesce(ts.leave_pending, false) = true
         AND coalesce(sdr.created_at, ts.joined_at) <= v_now - interval '5 minutes'$o_as2$;
  v_n2           constant text := $n_as2$       WHERE ts.left_at IS NULL
         AND ts.leave_pending IS TRUE
         AND coalesce(sdr.created_at, ts.joined_at) <= v_now - interval '5 minutes'$n_as2$;
  v_o3           constant text := $o_as3$      ELSIF a.context ->> 'check' = 'stranded_anchor_seat' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cluster_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.cash_games cg
              JOIN public.tables tb ON tb.cluster_id = cg.id
               AND coalesce(tb.is_deleted, false) = false AND coalesce(tb.lifecycle, '') <> 'closed'
              JOIN public.table_seats ts ON ts.table_id = tb.id
               AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
               AND coalesce(ts.stack, 0) > 0
               AND coalesce(ts.leave_pending, false) = false
              JOIN LATERAL (
                SELECT GREATEST(
                         ts.joined_at,
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = ts.id
                               AND ps.player_id = ts.user_id
                               AND ps.entered_at >= ts.joined_at
                               AND ps.exited_at IS NOT NULL),
                           ts.joined_at)) AS since_at
              ) st ON true
             WHERE cg.id = (a.context ->> 'cluster_id')::uuid
               AND cg.cluster_mode = 'lightning'
               AND coalesce(cg.lightning_enabled, false) = true
               AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                WHERE ps.cluster_id = cg.id AND ps.player_id = ts.user_id AND ps.exited_at IS NULL)
               AND st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(ts.user_id, cg.id) IS NULL));
      ELSIF a.context ->> 'check' = 'stalled_blind_off' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cash_player_session_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.cash_player_session cs
              JOIN public.table_seats ts
                ON ts.table_id = cs.table_id AND ts.user_id = cs.player_id AND ts.left_at IS NULL
              JOIN LATERAL (
                SELECT greatest(
                         public.fn_cash_hit_run_hands_remaining(
                           cs.hr_hands_required, cs.hr_hands_played, cs.hr_completed,
                           cs.hr_engine_ack, ts.stack, cs.baseline),
                         public.fn_cash_big_win_hands_remaining(
                           cs.hr_big_win_required, cs.hr_big_win_played,
                           cs.hr_engine_ack, ts.stack)) AS hands_owed,
                       GREATEST(
                         cs.opened_at,
                         coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                         coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                         coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz),
                         coalesce(
                           CASE WHEN pg_input_is_valid(cs.hr_last_hand_ref, 'uuid') THEN
                             coalesce(
                               (SELECT lh.settled_at FROM public.lightning_hand lh WHERE lh.hand_id = cs.hr_last_hand_ref::uuid),
                               (SELECT hh.created_at FROM public.hand_history hh WHERE hh.id = cs.hr_last_hand_ref::uuid))
                           END, '-infinity'::timestamptz)) AS last_progress_at
              ) prog ON true
             WHERE cs.id = (a.context ->> 'cash_player_session_id')::uuid
               AND cs.closed_at IS NULL
               AND cs.hr_blind_off IS TRUE
               AND prog.hands_owed > 0
               AND prog.last_progress_at <= v_now - interval '15 minutes'));
      ELSIF a.context ->> 'check' = 'stuck_leave_pending' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'occupancy_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.table_seats ts
             WHERE ts.occupancy_id = (a.context ->> 'occupancy_id')::uuid
               AND ts.left_at IS NULL
               AND coalesce(ts.leave_pending, false) = true));$o_as3$;
  v_n3           constant text := $n_as3$      ELSIF a.context ->> 'check' = 'stranded_anchor_seat' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cluster_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM (
                SELECT ts.id AS seat_id, ts.user_id, ts.joined_at, cg.id AS cluster_id,
                       ce.started_at AS epoch_started_at
                  FROM public.cash_games cg
                  JOIN public.tables tb ON tb.cluster_id = cg.id
                   AND coalesce(tb.is_deleted, false) = false AND coalesce(tb.lifecycle, '') <> 'closed'
                  JOIN public.table_seats ts ON ts.table_id = tb.id
                   AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
                   AND coalesce(ts.stack, 0) > 0
                   AND coalesce(ts.leave_pending, false) = false
                  LEFT JOIN public.cash_cluster_epoch ce
                    ON ce.cluster_id = cg.id
                   AND ce.epoch = cg.cluster_epoch
                   AND ce.ended_at IS NULL
                 WHERE cg.id = (a.context ->> 'cluster_id')::uuid
                   AND cg.cluster_mode = 'lightning'
                   AND coalesce(cg.lightning_enabled, false) = true
                   AND (coalesce(ts.is_sitting_out, false) = false
                        OR EXISTS (SELECT 1 FROM public.cash_player_session cps
                                    WHERE cps.player_id = ts.user_id
                                      AND cps.scope_type = 'table'
                                      AND cps.scope_id = ts.table_id
                                      AND cps.closed_at IS NULL
                                      AND cps.hr_blind_off IS TRUE)
                        OR coalesce(ts.sit_out_at, ts.joined_at) <= v_now - interval '6 minutes')
                   AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                    WHERE ps.cluster_id = cg.id
                                      AND ps.player_id = ts.user_id
                                      AND ps.exited_at IS NULL)
              ) cand
              JOIN LATERAL (
                SELECT GREATEST(
                         cand.joined_at,
                         coalesce(cand.epoch_started_at, cand.joined_at),
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = cand.seat_id
                               AND ps.player_id = cand.user_id
                               AND ps.entered_at >= cand.joined_at
                               AND ps.exited_at IS NOT NULL),
                           cand.joined_at)) AS since_at
              ) st ON true
             WHERE st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(cand.user_id, cand.cluster_id) IS NULL));
      ELSIF a.context ->> 'check' = 'stalled_blind_off' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cash_player_session_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.cash_player_session cs
              JOIN public.table_seats ts
                ON ts.table_id = cs.table_id AND ts.user_id = cs.player_id AND ts.left_at IS NULL
              JOIN public.tables tb
                ON tb.id = cs.table_id
               AND coalesce(tb.is_deleted, false) = false
               AND coalesce(tb.lifecycle, '') <> 'closed'
              LEFT JOIN public.cash_games cg ON cg.id = tb.cluster_id
              JOIN LATERAL (
                SELECT greatest(
                         public.fn_cash_hit_run_hands_remaining(
                           cs.hr_hands_required, cs.hr_hands_played, cs.hr_completed,
                           cs.hr_engine_ack, ts.stack, cs.baseline),
                         public.fn_cash_big_win_hands_remaining(
                           cs.hr_big_win_required, cs.hr_big_win_played,
                           cs.hr_engine_ack, ts.stack)) AS hands_owed,
                       GREATEST(
                         cs.opened_at,
                         coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                         coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                         coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz),
                         coalesce(
                           CASE WHEN pg_input_is_valid(cs.hr_last_hand_ref, 'uuid') THEN
                             coalesce(
                               (SELECT lh.settled_at FROM public.lightning_hand lh WHERE lh.hand_id = cs.hr_last_hand_ref::uuid),
                               (SELECT hh.created_at FROM public.hand_history hh WHERE hh.id = cs.hr_last_hand_ref::uuid))
                           END, '-infinity'::timestamptz)) AS last_progress_at
              ) prog ON true
             WHERE cs.id = (a.context ->> 'cash_player_session_id')::uuid
               AND cs.closed_at IS NULL
               AND cs.hr_blind_off IS TRUE
               AND prog.hands_owed > 0
               AND prog.last_progress_at <= v_now - interval '15 minutes'
               AND CASE WHEN cg.cluster_mode = 'lightning' THEN
                     EXISTS (SELECT 1 FROM public.lightning_hand lh
                              WHERE lh.cluster_id = cg.id
                                AND lh.cluster_epoch = cg.cluster_epoch
                                AND lh.formed_at >= v_now - interval '15 minutes'
                                AND lh.settled_at IS NOT NULL)
                   ELSE
                     EXISTS (SELECT 1 FROM public.hand_history hh
                              WHERE hh.table_id = cs.table_id
                                AND hh.created_at >= v_now - interval '15 minutes')
                   END));
      ELSIF a.context ->> 'check' = 'stuck_leave_pending' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'occupancy_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.table_seats ts
              JOIN public.tables tb
                ON tb.id = ts.table_id
               AND coalesce(tb.is_deleted, false) = false
               AND coalesce(tb.lifecycle, '') <> 'closed'
             WHERE ts.occupancy_id = (a.context ->> 'occupancy_id')::uuid
               AND ts.left_at IS NULL
               AND ts.leave_pending IS TRUE));$n_as3$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_ANCHOR_CHANGED 2';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o3, ''))) / length(v_o3) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_ANCHOR_CHANGED 3';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  v_def := replace(v_def, v_o3, v_n3);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_alert_sweep$;

-- 8. fn_cash_session_set_blind_off (F5): refuse all mutations on frozen
--    clusters immediately, and gate Classic Cash waiver branch on
--    coalesce(v_cluster_mode, '') NOT IN ('lightning','frozen','paused',
--    'pending_off','draining').
DO $patch_set_blind_off$
DECLARE
  v_sig          constant regprocedure := 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_sbo1$  v_is_lightning_table boolean := false;$o_sbo1$;
  v_n1           constant text := $n_sbo1$  v_cluster_mode       text;
  v_is_lightning_table boolean := false;$n_sbo1$;
  v_o2           constant text := $o_sbo2$  -- CANONICAL LOCK ORDER (20261123024034, 20261212214541): when turning
  -- blind-off ON at a Lightning anchor, take tables FOR NO KEY UPDATE before
  -- table_seats FOR UPDATE and cash_player_session so clearing is_sitting_out
  -- (which fires zz_note_human_seat_seen -> UPDATE tables) never cycles with
  -- hand lanes, fn_cash_seat_sitout or fn_lightning_request_room_departure.
  IF coalesce(p_on, false) AND NOT public.fn_platform_frozen() THEN
    v_is_lightning_table := EXISTS (
      SELECT 1
        FROM public.tables tb
        JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
       WHERE tb.id = p_table_id
    );$o_sbo2$;
  v_n2           constant text := $n_sbo2$  -- FORENSIC FROZEN-CLUSTER IMMUTABILITY (20261213111138, F5): a frozen
  -- cluster is evidence and nothing here may mutate its sessions or waive
  -- owed hands.
  SELECT g.cluster_mode
    INTO v_cluster_mode
    FROM public.tables tb
    LEFT JOIN public.cash_games g ON g.id = tb.cluster_id
   WHERE tb.id = p_table_id;
  IF v_cluster_mode = 'frozen' THEN
    RETURN false;
  END IF;

  -- CANONICAL LOCK ORDER (20261123024034, 20261212214541): when turning
  -- blind-off ON at a Lightning anchor, take tables FOR NO KEY UPDATE before
  -- table_seats FOR UPDATE and cash_player_session so clearing is_sitting_out
  -- (which fires zz_note_human_seat_seen -> UPDATE tables) never cycles with
  -- hand lanes, fn_cash_seat_sitout or fn_lightning_request_room_departure.
  IF coalesce(p_on, false) AND NOT public.fn_platform_frozen() THEN
    v_is_lightning_table := (v_cluster_mode = 'lightning');$n_sbo2$;
  v_o3           constant text := $o_sbo3$  ELSIF coalesce(p_on, false)
        AND NOT public.fn_platform_frozen()
        AND NOT v_is_lightning_table$o_sbo3$;
  v_n3           constant text := $n_sbo3$  ELSIF coalesce(p_on, false)
        AND NOT public.fn_platform_frozen()
        AND coalesce(v_cluster_mode, '') NOT IN ('lightning', 'frozen', 'paused', 'pending_off', 'draining')$n_sbo3$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'SET_BLIND_OFF_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'SET_BLIND_OFF_ANCHOR_CHANGED 2';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o3, ''))) / length(v_o3) <> 1 THEN
    RAISE EXCEPTION 'SET_BLIND_OFF_ANCHOR_CHANGED 3';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  v_def := replace(v_def, v_o3, v_n3);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'SET_BLIND_OFF_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_set_blind_off$;

-- 9. fn_lightning_blind_off_waive (F5, F13): refuse waiver on frozen clusters
--    BEFORE updating cash_player_session, and reset hr_blind_off = false on
--    waiver.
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
DECLARE
  w                  record;
  v_table_cluster_id uuid;
  v_cluster_id       uuid;
  v_epoch            integer;
BEGIN
  IF (public.fn_cash_leave_check(p_player_id, p_table_id) ->> 'hands_remaining')::integer
       IS NOT DISTINCT FROM 0 THEN
    RETURN false;
  END IF;

  -- FORENSIC FROZEN-CLUSTER IMMUTABILITY (20261213111138, F5): refuse waiver
  -- BEFORE updating cash_player_session if either the table's cluster or the
  -- caller-supplied cluster is frozen.
  SELECT tb.cluster_id INTO v_table_cluster_id FROM public.tables tb WHERE tb.id = p_table_id;
  v_cluster_id := coalesce(p_cluster_id, v_table_cluster_id);
  IF (v_cluster_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.cash_games cg WHERE cg.id = v_cluster_id AND cg.cluster_mode = 'frozen'))
     OR (v_table_cluster_id IS NOT NULL AND v_table_cluster_id IS DISTINCT FROM v_cluster_id AND EXISTS (
        SELECT 1 FROM public.cash_games cg WHERE cg.id = v_table_cluster_id AND cg.cluster_mode = 'frozen')) THEN
    RETURN false;
  END IF;

  -- Strictly self-enforced compliance gate: only an actively RG-excluded or
  -- actively cash-restricted (under enforced policy) player may be waived.
  -- Any non-matching or unknown reason returns false without touching rows.
  IF p_reason = 'rg_limit' THEN
    IF (public.fn_rg_require_not_excluded(p_player_id) ->> 'ok')::boolean IS NOT DISTINCT FROM true THEN
      RETURN false;
    END IF;
  ELSIF p_reason = 'restricted' THEN
    IF NOT (coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
            AND public.fn_ca_player_restricted(p_player_id, 'cash')) THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  UPDATE public.cash_player_session cs
     SET hr_completed = true,
         hr_big_win_played = greatest(cs.hr_big_win_played, cs.hr_big_win_required),
         hr_blind_off = false
   WHERE cs.player_id = p_player_id AND cs.scope_type = 'table' AND cs.scope_id = p_table_id
     AND cs.closed_at IS NULL
     AND (NOT cs.hr_completed OR cs.hr_big_win_required > cs.hr_big_win_played)
  RETURNING cs.id, cs.hr_hands_required, cs.hr_hands_played, cs.hr_big_win_required INTO w;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_cluster_id IS NOT NULL THEN
    SELECT cg.cluster_epoch INTO v_epoch FROM public.cash_games cg WHERE cg.id = v_cluster_id;
    INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
    VALUES (v_cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
      'cluster_id', v_cluster_id, 'player_id', p_player_id, 'cash_player_session_id', w.id,
      'hands_required', w.hr_hands_required, 'hands_played', w.hr_hands_played,
      'big_win_hands_required', w.hr_big_win_required,
      'reason', p_reason, 'at', clock_timestamp()), coalesce(v_epoch, 0));
  END IF;
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) TO service_role;

-- 10. fn_cash_session_evaluate (F13): reset hr_blind_off = false in both
--     cash_player_session and the returned JSONB when a Classic Cash / Must
--     Move compliance waiver clears owed hands.
DO $patch_evaluate$
DECLARE
  v_sig          constant regprocedure := 'public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_ev1$  v_waive_reason text;
  v_tick_at timestamptz;$o_ev1$;
  v_n1           constant text := $n_ev1$  v_waive_reason text;
  v_tick_at timestamptz;
  v_blind_off boolean;$n_ev1$;
  v_o2           constant text := $o_ev2$    v_waive_reason := NULL;
    IF v_left > 0
       AND coalesce(v_t.cluster_mode, '') NOT IN ('lightning', 'frozen', 'paused', 'pending_off', 'draining') THEN
      IF EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl WHERE rgl.user_id = v_uid)
         AND (public.fn_rg_require_not_excluded(v_uid) ->> 'ok')::boolean IS DISTINCT FROM true THEN
        v_waive_reason := 'rg_limit';
      ELSIF v_restrictions_enforced AND public.fn_ca_player_restricted(v_uid, 'cash') THEN
        v_waive_reason := 'restricted';
      END IF;
      IF v_waive_reason IS NOT NULL THEN
        v_done := true;
        v_bw_played := greatest(v_bw_played, v_bw_req);
        v_hr_left := 0;
        v_bw_left := 0;
        v_left := 0;
      END IF;
    END IF;

    -- Preserve stay_last_tick_at during blind-off when no new matching hand
    -- settled so continuity polls (refreshAnchorContinuity) and non-dealt
    -- Classic table hands cannot mask a stalled blind-off in alert sweeps.
    v_tick_at := CASE
      WHEN coalesce(v_s.hr_blind_off, false)
           AND (v_hand IS NULL OR v_hand = v_s.hr_last_hand_ref
                OR v_last IS NOT DISTINCT FROM v_s.hr_last_hand_ref)
      THEN v_s.stay_last_tick_at
      ELSE v_now
    END;

    UPDATE public.cash_player_session
       SET stay_remaining_ms = v_rem,
           stay_last_tick_at = v_tick_at,
           stay_running      = v_running,
           hr_hands_required = v_req,
           hr_hands_played   = v_played,
           hr_reference_stack = v_ref,
           hr_doubles        = v_dbl,
           hr_completed      = v_done,
           hr_last_hand_ref  = v_last,
           hr_started_at     = v_started,
           hr_engine_ack     = v_ack,
           hr_big_win_hand_ref = v_bw_ref,
           hr_big_win_at     = v_bw_at,
           hr_big_win_required = v_bw_req,
           hr_big_win_played = v_bw_played,
           hr_big_win_net    = v_bw_net,
           hr_big_win_bb     = v_bw_bb,
           big_pot_hand_ref  = v_bp_ref,
           hands_since_big_pot = v_bp_since,
           start_basis       = coalesce(start_basis, v_basis)
     WHERE id = v_s.id;

    IF v_waive_reason IS NOT NULL AND v_t.cluster_id IS NOT NULL THEN
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (v_t.cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
        'cluster_id', v_t.cluster_id, 'player_id', v_uid, 'cash_player_session_id', v_s.id,
        'hands_required', v_req, 'hands_played', v_played,
        'big_win_hands_required', v_bw_req,
        'reason', v_waive_reason, 'via', 'fn_cash_session_evaluate', 'at', v_now),
        coalesce(v_t.cluster_epoch, 0));
    END IF;

    v_out := v_out || jsonb_build_object(
      'user_id', v_uid, 'baseline', v_s.baseline, 'stack', v_stack,
      'stay_remaining_ms', v_rem, 'stay_running', v_running,
      'stay_last_tick_at', v_tick_at, 'stay_clock_ms', v_s.stay_clock_ms,
      'leave_locked', v_left > 0,
      'hands_required', v_req, 'hands_played', v_played, 'hands_remaining', v_left,
      'hit_run_hands_remaining', v_hr_left,
      'hit_run_doubles', v_dbl, 'hit_run_completed', v_done,
      'hit_run_countdown', (NOT v_done AND v_req > 0 AND v_stack > v_s.baseline),
      'big_win_required', v_bw_req, 'big_win_played', v_bw_played,
      'big_win_hands_remaining', v_bw_left, 'big_win_hand_id', v_bw_ref,
      'big_win_net', v_bw_net, 'big_win_bb', v_bw_bb,
      'hands_reason', CASE WHEN v_hr_left > 0 AND v_bw_left > 0 THEN 'both'
                           WHEN v_bw_left > 0 THEN 'big_win'
                           WHEN v_hr_left > 0 THEN 'hit_run' END,
      'start_basis', v_basis, 'hands_since_big_pot', v_bp_since,
      'blind_off', v_s.hr_blind_off);$o_ev2$;
  v_n2           constant text := $n_ev2$    v_waive_reason := NULL;
    v_blind_off := v_s.hr_blind_off;
    IF v_left > 0
       AND coalesce(v_t.cluster_mode, '') NOT IN ('lightning', 'frozen', 'paused', 'pending_off', 'draining') THEN
      IF EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl WHERE rgl.user_id = v_uid)
         AND (public.fn_rg_require_not_excluded(v_uid) ->> 'ok')::boolean IS DISTINCT FROM true THEN
        v_waive_reason := 'rg_limit';
      ELSIF v_restrictions_enforced AND public.fn_ca_player_restricted(v_uid, 'cash') THEN
        v_waive_reason := 'restricted';
      END IF;
      IF v_waive_reason IS NOT NULL THEN
        v_done := true;
        v_bw_played := greatest(v_bw_played, v_bw_req);
        v_hr_left := 0;
        v_bw_left := 0;
        v_left := 0;
        v_blind_off := false;
      END IF;
    END IF;

    -- Preserve stay_last_tick_at during blind-off when no new matching hand
    -- settled so continuity polls (refreshAnchorContinuity) and non-dealt
    -- Classic table hands cannot mask a stalled blind-off in alert sweeps.
    v_tick_at := CASE
      WHEN coalesce(v_blind_off, false)
           AND (v_hand IS NULL OR v_hand = v_s.hr_last_hand_ref
                OR v_last IS NOT DISTINCT FROM v_s.hr_last_hand_ref)
      THEN v_s.stay_last_tick_at
      ELSE v_now
    END;

    UPDATE public.cash_player_session
       SET stay_remaining_ms = v_rem,
           stay_last_tick_at = v_tick_at,
           stay_running      = v_running,
           hr_hands_required = v_req,
           hr_hands_played   = v_played,
           hr_reference_stack = v_ref,
           hr_doubles        = v_dbl,
           hr_completed      = v_done,
           hr_blind_off      = v_blind_off,
           hr_last_hand_ref  = v_last,
           hr_started_at     = v_started,
           hr_engine_ack     = v_ack,
           hr_big_win_hand_ref = v_bw_ref,
           hr_big_win_at     = v_bw_at,
           hr_big_win_required = v_bw_req,
           hr_big_win_played = v_bw_played,
           hr_big_win_net    = v_bw_net,
           hr_big_win_bb     = v_bw_bb,
           big_pot_hand_ref  = v_bp_ref,
           hands_since_big_pot = v_bp_since,
           start_basis       = coalesce(start_basis, v_basis)
     WHERE id = v_s.id;

    IF v_waive_reason IS NOT NULL AND v_t.cluster_id IS NOT NULL THEN
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (v_t.cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
        'cluster_id', v_t.cluster_id, 'player_id', v_uid, 'cash_player_session_id', v_s.id,
        'hands_required', v_req, 'hands_played', v_played,
        'big_win_hands_required', v_bw_req,
        'reason', v_waive_reason, 'via', 'fn_cash_session_evaluate', 'at', v_now),
        coalesce(v_t.cluster_epoch, 0));
    END IF;

    v_out := v_out || jsonb_build_object(
      'user_id', v_uid, 'baseline', v_s.baseline, 'stack', v_stack,
      'stay_remaining_ms', v_rem, 'stay_running', v_running,
      'stay_last_tick_at', v_tick_at, 'stay_clock_ms', v_s.stay_clock_ms,
      'leave_locked', v_left > 0,
      'hands_required', v_req, 'hands_played', v_played, 'hands_remaining', v_left,
      'hit_run_hands_remaining', v_hr_left,
      'hit_run_doubles', v_dbl, 'hit_run_completed', v_done,
      'hit_run_countdown', (NOT v_done AND v_req > 0 AND v_stack > v_s.baseline),
      'big_win_required', v_bw_req, 'big_win_played', v_bw_played,
      'big_win_hands_remaining', v_bw_left, 'big_win_hand_id', v_bw_ref,
      'big_win_net', v_bw_net, 'big_win_bb', v_bw_bb,
      'hands_reason', CASE WHEN v_hr_left > 0 AND v_bw_left > 0 THEN 'both'
                           WHEN v_bw_left > 0 THEN 'big_win'
                           WHEN v_hr_left > 0 THEN 'hit_run' END,
      'start_basis', v_basis, 'hands_since_big_pot', v_bp_since,
      'blind_off', v_blind_off);$n_ev2$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_AUDIT_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_AUDIT_ANCHOR_CHANGED 2';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_AUDIT_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_evaluate$;

-- 11. fn_lightning_pool_enter (F6, F9): prefer the anchor's exact table
--     cash_player_session and compute v_blind_off_owed BEFORE rejecting
--     is_sitting_out so confirmed blind-off anchors owing hands can re-enter.
CREATE OR REPLACE FUNCTION public.fn_lightning_pool_enter(
  p_seat_id uuid,
  p_now timestamp with time zone DEFAULT clock_timestamp()
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s                record;
  g                record;
  v_ps             uuid;
  v_cps            uuid;
  v_blind_off      boolean := false;
  v_blind_off_owed boolean := false;
  v_now            timestamptz := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());
BEGIN
  SELECT ts.id, ts.user_id, ts.table_id, ts.stack, ts.left_at,
         coalesce(ts.is_sitting_out, false) AS is_sitting_out,
         coalesce(ts.leave_pending, false) AS leave_pending,
         tb.cluster_id,
         coalesce(tb.is_deleted, false) AS table_deleted,
         coalesce(tb.lifecycle, '') AS table_lifecycle
    INTO s
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE ts.id = p_seat_id FOR UPDATE OF ts;
  IF NOT FOUND OR s.cluster_id IS NULL OR s.user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT cg.id, cg.cluster_mode, cg.lightning_enabled, cg.cluster_epoch
    INTO g FROM public.cash_games cg WHERE cg.id = s.cluster_id;
  IF NOT FOUND OR g.cluster_mode IS DISTINCT FROM 'lightning'
     OR coalesce(g.lightning_enabled, false) = false THEN
    RETURN NULL;
  END IF;

  -- LIGHTNING PHASE 10 (20261008111425): THE POOL DOOR HONORS RESPONSIBLE
  -- GAMING AND CASH RESTRICTIONS. The same gates the matcher consults
  -- (fn_rg_require_not_excluded and restrictions_enforced +
  -- fn_ca_player_restricted) refuse entry outright, so an excluded or
  -- restricted player never sits in the pool at all.
  IF (public.fn_rg_require_not_excluded(s.user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
    RETURN NULL;
  END IF;

  IF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
     AND public.fn_ca_player_restricted(s.user_id, 'cash') THEN
    RETURN NULL;
  END IF;

  -- MULTI-SESSION BINDING & SIT-OUT PARITY (20261213111138, F6 & F9): prefer
  -- the open cash_player_session scoped to this exact anchor table and compute
  -- confirmed blind-off obligation BEFORE rejecting is_sitting_out so a
  -- confirmed blind-off anchor owing hands can re-enter the pool cleanly.
  SELECT cps.id, coalesce(cps.hr_blind_off, false) INTO v_cps, v_blind_off
    FROM public.cash_player_session cps
   WHERE cps.player_id = s.user_id AND cps.closed_at IS NULL
     AND (cps.cluster_id = g.id
          OR cps.scope_id IN (SELECT t.id FROM public.tables t WHERE t.cluster_id = g.id)
          OR cps.table_id IN (SELECT t.id FROM public.tables t WHERE t.cluster_id = g.id))
   ORDER BY coalesce(cps.scope_type = 'table' AND cps.scope_id = s.table_id, false) DESC,
            coalesce(cps.table_id = s.table_id, false) DESC,
            coalesce(cps.cluster_id = g.id, false) DESC,
            cps.opened_at DESC,
            cps.id
   LIMIT 1;

  v_blind_off_owed := coalesce(v_blind_off, false)
    AND coalesce((public.fn_cash_leave_check(s.user_id, s.table_id) ->> 'hands_remaining')::integer, 0) > 0;

  IF NOT public.fn_lightning_anchor_is_live_eligible(s.id, g.id, s.user_id)
     AND NOT (v_blind_off_owed
              AND NOT s.table_deleted
              AND s.table_lifecycle <> 'closed'
              AND s.left_at IS NULL
              AND NOT s.leave_pending
              AND coalesce(s.stack, 0) > 0) THEN
    RETURN NULL;
  END IF;

  SELECT ps.id INTO v_ps
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = g.id AND ps.player_id = s.user_id AND ps.exited_at IS NULL;
  IF v_ps IS NOT NULL THEN
    PERFORM public.fn_lightning_pool_slot_open(v_ps, v_now);
    RETURN v_ps;
  END IF;

  IF v_cps IS NULL THEN
    RETURN NULL;
  END IF;

  -- LIGHTNING PHASE 13 (20261009235505): JOINS CAN BE CLOSED. An operator's
  -- disable_joins closes the pool to newcomers; an already-seated anchor whose
  -- open cash session is in confirmed blind-off AND still owes hands is
  -- admitted so its Hit-and-Run / Big Win obligation can finish instead of
  -- stranding, while a 0-owed blind-off never opens an un-dealable session.
  IF NOT public.fn_lightning_joins_enabled(g.id)
     AND NOT v_blind_off_owed THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO public.lightning_pool_session
      (cluster_id, cluster_epoch, player_id, cash_player_session_id, state, entered_at,
       starting_stack, anchor_seat_id)
    VALUES (g.id, g.cluster_epoch, s.user_id, v_cps, 'active', v_now, s.stack, s.id)
    RETURNING id INTO v_ps;
  EXCEPTION WHEN unique_violation THEN
    SELECT ps.id INTO v_ps
      FROM public.lightning_pool_session ps
     WHERE ps.cluster_id = g.id AND ps.player_id = s.user_id AND ps.exited_at IS NULL;
    RETURN v_ps;
  END;

  INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
  VALUES (g.id, s.table_id, 'pool_player_joined', jsonb_build_object(
    'cluster_id', g.id, 'cluster_epoch', g.cluster_epoch, 'player_id', s.user_id,
    'pool_session_id', v_ps, 'anchor_seat_id', s.id, 'starting_stack', s.stack,
    'cash_player_session_id', v_cps, 'via', 'fn_lightning_pool_enter', 'at', v_now), g.cluster_epoch);

  PERFORM realtime.send(
    jsonb_build_object('user_id', s.user_id, 'cluster_id', g.id,
      'reason', 'lightning_room_opened', 'domains', '[]'::jsonb),
    'account_changed', 'profile-account:' || s.user_id::text, true);

  PERFORM public.fn_lightning_pool_slot_open(v_ps, v_now);
  RETURN v_ps;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_pool_enter(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_enter(uuid, timestamp with time zone) TO service_role;

-- 12. fn_cash_cluster_commit_lightning (F6, F9): admit sitting-out seats whose
--     open cash_player_session has hr_blind_off = true and hands_remaining > 0
--     directly into lightning_pool_session (keeping v_orphan, v_seated, and
--     v_stranded in lockstep and binding the seat's exact cash session).
DO $patch_commit_lightning$
DECLARE
  v_sig          constant regprocedure := 'public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_cl1$       AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
       AND coalesce(ts.is_sitting_out, false) = false
       AND coalesce(ts.leave_pending, false) = false
       AND coalesce(ts.stack, 0) > 0
     GROUP BY ts.user_id$o_cl1$;
  v_n1           constant text := $n_cl1$       AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
       AND (coalesce(ts.is_sitting_out, false) = false
            OR (EXISTS (SELECT 1 FROM public.cash_player_session bo
                         WHERE bo.player_id = ts.user_id
                           AND bo.scope_type = 'table'
                           AND bo.scope_id = ts.table_id
                           AND bo.closed_at IS NULL
                           AND bo.hr_blind_off IS TRUE)
                AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'hands_remaining')::integer, 0) > 0))
       AND coalesce(ts.leave_pending, false) = false
       AND coalesce(ts.stack, 0) > 0
     GROUP BY ts.user_id$n_cl1$;
  v_o2           constant text := $o_cl2$           ORDER BY coalesce(s.cluster_id = g.id, false) DESC, s.opened_at DESC, s.id LIMIT 1),
         'active', clock_timestamp(), ts.stack, ts.id
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL
     AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0$o_cl2$;
  v_n2           constant text := $n_cl2$           ORDER BY coalesce(s.scope_type = 'table' AND s.scope_id = ts.table_id, false) DESC,
                    coalesce(s.table_id = ts.table_id, false) DESC,
                    coalesce(s.cluster_id = g.id, false) DESC,
                    s.opened_at DESC, s.id LIMIT 1),
         'active', clock_timestamp(), ts.stack, ts.id
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL
     AND ts.user_id IS NOT NULL
     AND (coalesce(ts.is_sitting_out, false) = false
          OR (EXISTS (SELECT 1 FROM public.cash_player_session bo
                       WHERE bo.player_id = ts.user_id
                         AND bo.scope_type = 'table'
                         AND bo.scope_id = ts.table_id
                         AND bo.closed_at IS NULL
                         AND bo.hr_blind_off IS TRUE)
              AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'hands_remaining')::integer, 0) > 0))
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0$n_cl2$;
  v_o3           constant text := $o_cl3$  SELECT count(DISTINCT ts.user_id)::integer INTO v_seated
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0;$o_cl3$;
  v_n3           constant text := $n_cl3$  SELECT count(DISTINCT ts.user_id)::integer INTO v_seated
    FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false
     AND coalesce(tb.lifecycle, '') <> 'closed'
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND (coalesce(ts.is_sitting_out, false) = false
          OR (EXISTS (SELECT 1 FROM public.cash_player_session bo
                       WHERE bo.player_id = ts.user_id
                         AND bo.scope_type = 'table'
                         AND bo.scope_id = ts.table_id
                         AND bo.closed_at IS NULL
                         AND bo.hr_blind_off IS TRUE)
              AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'hands_remaining')::integer, 0) > 0))
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0;$n_cl3$;
  v_o4           constant text := $o_cl4$     AND tb.dealing_halted_at IS NOT NULL
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND coalesce(ts.is_sitting_out, false) = false
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0$o_cl4$;
  v_n4           constant text := $n_cl4$     AND tb.dealing_halted_at IS NOT NULL
     AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
     AND (coalesce(ts.is_sitting_out, false) = false
          OR (EXISTS (SELECT 1 FROM public.cash_player_session bo
                       WHERE bo.player_id = ts.user_id
                         AND bo.scope_type = 'table'
                         AND bo.scope_id = ts.table_id
                         AND bo.closed_at IS NULL
                         AND bo.hr_blind_off IS TRUE)
              AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'hands_remaining')::integer, 0) > 0))
     AND coalesce(ts.leave_pending, false) = false
     AND coalesce(ts.stack, 0) > 0$n_cl4$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'COMMIT_LIGHTNING_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'COMMIT_LIGHTNING_ANCHOR_CHANGED 2';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o3, ''))) / length(v_o3) <> 1 THEN
    RAISE EXCEPTION 'COMMIT_LIGHTNING_ANCHOR_CHANGED 3';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o4, ''))) / length(v_o4) <> 1 THEN
    RAISE EXCEPTION 'COMMIT_LIGHTNING_ANCHOR_CHANGED 4';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  v_def := replace(v_def, v_o3, v_n3);
  v_def := replace(v_def, v_o4, v_n4);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'COMMIT_LIGHTNING_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_commit_lightning$;

-- 13. fn_lightning_reap_expired_disconnects (F7, F8, F12a):
--     - F7: guard against split-brain leave_pending = true + hr_blind_off = true
--       by skipping with 'leave_pending_in_flight'.
--     - F8: exclude already-transitioned blind-off sessions from the cursor so
--       they never starve newer evictions behind LIMIT p_limit or churn locks.
--     - F12a: prioritize rg_limit > restricted > stop_playing > disconnect_expired
--       in exit_reason, pool_player_left event payload, and v_rows flags.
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
  s                       record;
  v_exited                integer := 0;
  v_rows                  jsonb := '[]'::jsonb;
  v_skipped               jsonb := '[]'::jsonb;
  v_errors                jsonb := '[]'::jsonb;
  v_expired               jsonb;
  v_seat                  record;
  v_stack                 numeric;
  v_owed                  integer;
  v_disconnect_expired    boolean;
  v_restrictions_enforced boolean := false;
  v_sqlstate              text;
  v_message               text;
  c                       record;
BEGIN
  p_now := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());
  v_restrictions_enforced := coalesce(
    (SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1),
    false
  );

  FOR s IN
    SELECT *
      FROM (
        SELECT ps.id, ps.cluster_id, ps.cluster_epoch, ps.player_id, ps.anchor_seat_id,
               ps.cash_player_session_id,
               ps.disconnected_at, ps.stop_requested_at, cfg.timeout_ms,
               rg.refused AS rg_refused,
               restr.refused AS restr_refused
          FROM public.lightning_pool_session ps
          JOIN LATERAL (SELECT (public.fn_lightning_config(ps.cluster_id) ->> 'disconnect_timeout_ms')::integer
                          AS timeout_ms) cfg ON true
          JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl
                                        WHERE rgl.user_id = ps.player_id)
                               AND (public.fn_rg_require_not_excluded(ps.player_id) ->> 'ok')::boolean IS DISTINCT FROM true
                          AS refused) rg ON true
          JOIN LATERAL (SELECT v_restrictions_enforced
                               AND public.fn_ca_player_restricted(ps.player_id, 'cash')
                          AS refused) restr ON true
         WHERE ps.exited_at IS NULL
           AND (p_cluster_id IS NULL OR ps.cluster_id = p_cluster_id)
           AND NOT EXISTS (SELECT 1 FROM public.cash_games fz
                            WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen')
           AND ((ps.disconnected_at IS NOT NULL
                 AND ps.disconnected_at + make_interval(secs => cfg.timeout_ms / 1000.0) <= p_now)
                OR ps.stop_requested_at IS NOT NULL
                OR rg.refused
                OR restr.refused)
           -- REAPER STARVATION GUARD (20261213111138, F8): exclude sessions
           -- already fully transitioned into confirmed blind-off (open slot,
           -- zero pending top-up intents, hands still owed, no stop/compliance
           -- trigger) so they never fill LIMIT p_limit or churn row locks.
           AND NOT (
             ps.stop_requested_at IS NULL
             AND NOT rg.refused
             AND NOT restr.refused
             AND EXISTS (SELECT 1 FROM public.cash_player_session cps
                          WHERE cps.id = ps.cash_player_session_id
                            AND cps.closed_at IS NULL
                            AND cps.hr_blind_off IS TRUE)
             AND public.fn_lightning_hands_owed(ps.id, true) > 0
             AND EXISTS (SELECT 1 FROM public.lightning_pool_slot sl
                          WHERE sl.pool_session_id = ps.id
                            AND sl.closed_at IS NULL)
             AND NOT smarter_private.lightning_top_up_pending(ps.anchor_seat_id)
           )
         ORDER BY coalesce(LEAST(coalesce(ps.disconnected_at, ps.stop_requested_at),
                                 coalesce(ps.stop_requested_at, ps.disconnected_at)), ps.entered_at), ps.id
         LIMIT LEAST(GREATEST(1, coalesce(p_limit, 200)), 2000)
           FOR UPDATE OF ps SKIP LOCKED
      ) batch
     ORDER BY batch.player_id, batch.id
  LOOP
    BEGIN
      IF public.fn_lightning_player_live_hand(s.player_id, s.cluster_id) IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.lightning_reservation r
                     WHERE r.cluster_id = s.cluster_id AND r.player_id = s.player_id
                       AND r.state IN ('pending', 'committed')) THEN
        v_skipped := v_skipped || jsonb_build_object(
          'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
          'reason', 'in_hand_or_reserved');
        CONTINUE;
      END IF;

      v_owed := public.fn_lightning_hands_owed(s.id, false);
      v_disconnect_expired := s.disconnected_at IS NOT NULL
        AND s.disconnected_at + make_interval(secs => s.timeout_ms / 1000.0) <= p_now;
      IF v_owed > 0 AND NOT coalesce(s.rg_refused, false) AND NOT coalesce(s.restr_refused, false) THEN
        -- SPLIT-BRAIN GUARD (20261213111138, F7): if an anchor seat already
        -- has leave_pending = true in flight, never set hr_blind_off = true or
        -- strip stop_requested_at behind its back.
        SELECT ts.table_id, coalesce(ts.leave_pending, false) AS leave_pending
          INTO v_seat
          FROM public.table_seats ts
         WHERE ts.id = s.anchor_seat_id;
        IF coalesce(v_seat.leave_pending, false) THEN
          v_skipped := v_skipped || jsonb_build_object(
            'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
            'reason', 'leave_pending_in_flight', 'hands_owed', v_owed);
          CONTINUE;
        END IF;
        IF s.stop_requested_at IS NOT NULL THEN
          UPDATE public.lightning_pool_session ps
             SET stop_requested_at = NULL, updated_at = p_now
           WHERE ps.id = s.id AND ps.exited_at IS NULL;
        END IF;
        IF v_disconnect_expired AND NOT public.fn_platform_frozen() THEN
          IF v_seat.table_id IS NOT NULL THEN
            PERFORM smarter_private.lightning_top_up_finish(v_seat.table_id, s.player_id, 'blind_off');
          END IF;
          UPDATE public.cash_player_session cs
             SET hr_blind_off = true,
                 stay_last_tick_at = p_now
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
        PERFORM public.fn_lightning_blind_off_waive(
          s.player_id,
          (SELECT ts.table_id FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id),
          s.cluster_id,
          CASE WHEN coalesce(s.rg_refused, false) THEN 'rg_limit' ELSE 'restricted' END);
      END IF;

      -- COMPLIANCE REASON ATTRIBUTION PRIORITY (20261213111138, F12a):
      -- rg_limit > restricted > stop_playing > disconnect_expired.
      UPDATE public.lightning_pool_session ps
         SET exited_at = GREATEST(p_now, ps.entered_at),
             exit_reason = CASE WHEN coalesce(s.rg_refused, false) THEN 'rg_limit'
                                WHEN coalesce(s.restr_refused, false) THEN 'restricted'
                                WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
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

      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (s.cluster_id, v_seat.table_id, 'pool_player_left', jsonb_build_object(
        'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch, 'player_id', s.player_id,
        'pool_session_id', s.id, 'anchor_seat_id', s.anchor_seat_id,
        'reason', CASE WHEN coalesce(s.rg_refused, false) THEN 'rg_limit'
                       WHEN coalesce(s.restr_refused, false) THEN 'restricted'
                       WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
                       ELSE 'disconnect_expired' END,
        'ending_stack', v_stack, 'at', p_now), s.cluster_epoch);

      v_exited := v_exited + 1;
      v_rows := v_rows || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch,
        'player_id', s.player_id, 'disconnected_at', s.disconnected_at,
        'rg_limit', coalesce(s.rg_refused, false),
        'restricted', NOT coalesce(s.rg_refused, false) AND coalesce(s.restr_refused, false),
        'stopped', NOT coalesce(s.rg_refused, false) AND NOT coalesce(s.restr_refused, false)
                   AND s.stop_requested_at IS NOT NULL,
        'timeout_ms', s.timeout_ms);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
        'sqlstate', v_sqlstate, 'message', v_message);
    END;
  END LOOP;

  FOR c IN
    SELECT (x ->> 'cluster_id')::uuid AS cluster_id,
           max((x ->> 'cluster_epoch')::integer) AS cluster_epoch,
           jsonb_agg(x - 'cluster_id' - 'cluster_epoch' - 'stopped' - 'rg_limit' - 'restricted'
                     ORDER BY x ->> 'player_id') AS players
      FROM jsonb_array_elements(v_rows) x
     WHERE (x ->> 'stopped')::boolean IS NOT TRUE
       AND (x ->> 'rg_limit')::boolean IS NOT TRUE
       AND (x ->> 'restricted')::boolean IS NOT TRUE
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

-- 14. fn_lightning_request_room_departure (F12b): re-check fn_cash_leave_check
--     after fn_cash_session_set_blind_off; if waived to 0 owed hands, fall
--     through immediately to fn_request_seat_departure (blind_off: false,
--     hands_remaining: 0).
DO $patch_room_departure$
DECLARE
  v_sig          constant regprocedure := 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_rd$    IF public.fn_cash_session_set_blind_off(p_table_id,p_user_id,true) IS DISTINCT FROM true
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
  RETURN jsonb_build_object('ok',true,'blind_off',false);$o_rd$;
  v_new          constant text := $n_rd$    PERFORM public.fn_cash_session_set_blind_off(p_table_id,p_user_id,true);
    -- COMPLIANCE WAIVER FALLTHROUGH (20261213111138, F12b): re-read the leave
    -- door after set_blind_off; if RG or enforced cash restrictions waived the
    -- obligation to 0 hands, fall through immediately to fn_request_seat_departure.
    obligation := public.fn_cash_leave_check(p_user_id,p_table_id);
    IF obligation->>'allowed' IS NULL THEN RAISE EXCEPTION 'Leave rule unavailable'; END IF;
    owed := coalesce((obligation->>'hands_remaining')::integer, 0);
    IF (obligation->>'allowed')::boolean IS NOT TRUE THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.cash_player_session cs
         WHERE cs.player_id=p_user_id AND cs.scope_type='table' AND cs.scope_id=p_table_id
           AND cs.closed_at IS NULL AND cs.hr_blind_off
      ) THEN
        RAISE EXCEPTION 'Blind off not confirmed';
      END IF;
      RETURN jsonb_build_object('ok',true,'blind_off',true,'hands_remaining',owed);
    END IF;
  END IF;
  accepted := public.fn_request_seat_departure(p_user_id,p_table_id,p_seat_number,p_occupancy_id,'voluntary');
  IF accepted->>'accepted' IS DISTINCT FROM 'true' OR accepted->>'occupancy_id' IS DISTINCT FROM p_occupancy_id::text THEN
    RAISE EXCEPTION 'Scoped departure not confirmed';
  END IF;
  RETURN jsonb_build_object('ok',true,'blind_off',false,'hands_remaining',0);$n_rd$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'ROOM_DEPARTURE_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'ROOM_DEPARTURE_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_room_departure$;

-- 15. fn_cash_seat_sitout (F12b): enforce RESTRICTED beside RG_LIMIT on return
--     from sit-out (SQLSTATE P2S01), and re-read owed hands after
--     fn_cash_session_set_blind_off so waived sit-outs reflect blind_off = false
--     and preserve is_sitting_out = true.
DO $patch_seat_sitout$
DECLARE
  v_sig          constant regprocedure := 'public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_so1$    IF (public.fn_rg_require_not_excluded(p_user_id)->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RG_LIMIT' USING ERRCODE='P2S01';
    END IF;$o_so1$;
  v_n1           constant text := $n_so1$    IF (public.fn_rg_require_not_excluded(p_user_id)->>'ok')::boolean IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RG_LIMIT' USING ERRCODE='P2S01';
    END IF;
    IF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
       AND public.fn_ca_player_restricted(p_user_id, 'cash') THEN
      RAISE EXCEPTION 'RESTRICTED' USING ERRCODE='P2S01';
    END IF;$n_so1$;
  v_o2           constant text := $o_so2$    IF NOT EXISTS (SELECT 1 FROM public.cash_player_session cs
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
    END IF;$o_so2$;
  v_n2           constant text := $n_so2$    -- Responsible gaming or enforced cash restrictions can waive the obligation
    -- inside fn_cash_session_set_blind_off (resetting hr_blind_off = false).
    -- Re-check owed hands first so blind reflects post-waiver reality (owed > 0)
    -- and a waived sit-out retains is_sitting_out = true.
    IF blind THEN
      IF pool_id IS NOT NULL THEN owed := public.fn_lightning_hands_owed(pool_id,false);
      ELSE owed := (public.fn_cash_leave_check(p_user_id,p_table_id)->>'hands_remaining')::integer;
      END IF;
      IF owed IS NULL THEN RAISE EXCEPTION 'Hand count unavailable'; END IF;
      IF owed <= 0 THEN
        blind := false;
        IF p_sitting_out AND NOT coalesce(seat.is_sitting_out, false) THEN
          UPDATE public.table_seats SET is_sitting_out=true
            WHERE id=seat.id RETURNING * INTO seat;
        END IF;
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.cash_player_session cs
      WHERE cs.player_id=p_user_id AND cs.scope_type='table' AND cs.scope_id=p_table_id
        AND cs.closed_at IS NULL AND cs.hr_blind_off IS NOT DISTINCT FROM blind) THEN
      RAISE EXCEPTION 'Blind off transition unconfirmed';
    END IF;$n_so2$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'SEAT_SITOUT_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'SEAT_SITOUT_ANCHOR_CHANGED 2';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'SEAT_SITOUT_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_seat_sitout$;

-- 16. fn_cash_game_lobby (Client C1/C2 SQL half, F13): emit club_id & union_id
--     on game, occupancy_id on seats, honor asked_before_hr / asked_before_bw
--     exemptions when leave_pending IS TRUE, and emit hr_blind_off only while
--     hands_remaining > 0.
DO $patch_lobby$
DECLARE
  v_sig          constant regprocedure := 'public.fn_cash_game_lobby(uuid)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_o1           constant text := $o_lb1$           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'leave_pending', coalesce(ts.leave_pending, false),
                        'hr_blind_off', coalesce(cps.hr_blind_off, false),
                        'hr_hands_remaining', coalesce(greatest(
                          public.fn_cash_hit_run_hands_remaining(
                            cps.hr_hands_required, cps.hr_hands_played, cps.hr_completed,
                            cps.hr_engine_ack, ts.stack, cps.baseline),
                          public.fn_cash_big_win_hands_remaining(
                            cps.hr_big_win_required, cps.hr_big_win_played,
                            cps.hr_engine_ack, ts.stack)), 0),
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts
                       LEFT JOIN LATERAL (
                         SELECT s.hr_blind_off, s.hr_hands_required, s.hr_hands_played,
                                s.hr_completed, s.hr_engine_ack, s.baseline,
                                s.hr_big_win_required, s.hr_big_win_played
                           FROM public.cash_player_session s
                          WHERE s.player_id = ts.user_id
                            AND s.scope_type = 'table'
                            AND s.scope_id = ts.table_id
                            AND s.closed_at IS NULL
                          ORDER BY s.opened_at DESC, s.id DESC
                          LIMIT 1
                       ) cps ON true
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL)$o_lb1$;
  v_n1           constant text := $n_lb1$           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'occupancy_id', ts.occupancy_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'leave_pending', coalesce(ts.leave_pending, false),
                        'hr_blind_off', (coalesce(cps.hr_blind_off, false) AND coalesce(cps.hands_remaining, 0) > 0),
                        'hr_hands_remaining', coalesce(cps.hands_remaining, 0),
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts
                       LEFT JOIN LATERAL (
                         SELECT s.hr_blind_off,
                                greatest(
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_started_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_started_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_hit_run_hands_remaining(
                                              s.hr_hands_required, s.hr_hands_played, s.hr_completed,
                                              s.hr_engine_ack, ts.stack, s.baseline), 0)
                                  END,
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_big_win_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_big_win_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_big_win_hands_remaining(
                                              s.hr_big_win_required, s.hr_big_win_played,
                                              s.hr_engine_ack, ts.stack), 0)
                                  END) AS hands_remaining
                           FROM public.cash_player_session s
                          WHERE s.player_id = ts.user_id
                            AND s.scope_type = 'table'
                            AND s.scope_id = ts.table_id
                            AND s.closed_at IS NULL
                          ORDER BY s.opened_at DESC, s.id DESC
                          LIMIT 1
                       ) cps ON true
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL)$n_lb1$;
  v_o2           constant text := $o_lb2$    'game', jsonb_build_object('id', g.id, 'name', g.name, 'template_name', g.template_name,$o_lb2$;
  v_n2           constant text := $n_lb2$    'game', jsonb_build_object('id', g.id, 'club_id', g.club_id, 'union_id', g.union_id,
                               'name', g.name, 'template_name', g.template_name,$n_lb2$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'CASH_GAME_LOBBY_AUDIT_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'CASH_GAME_LOBBY_AUDIT_ANCHOR_CHANGED 2';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASH_GAME_LOBBY_AUDIT_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_lobby$;

-- 17. fn_union_oversees_club (Union Hub RLS): recognize union hub clubs
--     (clubs.is_union IS TRUE or unions.id = p_club_id) via
--     fn_union_overseer_of_record so pure union_admins without a member-club
--     club_members row can read union tables and table_seats cleanly.
DO $patch_union_oversees$
DECLARE
  v_sig          constant regprocedure := 'public.fn_union_oversees_club(uuid,uuid)'::regprocedure;
  v_def          text := pg_get_functiondef(v_sig);
  v_acl_before   aclitem[];
  v_sec_before   boolean;
  v_owner_before oid;
  v_acl_after    aclitem[];
  v_sec_after    boolean;
  v_owner_after  oid;
  v_old          constant text := $o_uo$     AND public.fn_union_overseer_of_record(
    COALESCE(
      (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1),
      (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id)
    ),
    p_user_id
  );$o_uo$;
  v_new          constant text := $n_uo$     AND public.fn_union_overseer_of_record(
    COALESCE(
      (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1),
      (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id),
      CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.is_union IS TRUE)
             OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_club_id)
           THEN p_club_id END
    ),
    p_user_id
  );$n_uo$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'UNION_OVERSEES_CLUB_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'UNION_OVERSEES_CLUB_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_union_oversees$;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.atomic_seat_cashout_locked(uuid,uuid,integer,text)'::regprocedure))
       IS DISTINCT FROM 'e52a76e764d64e30726f793cac62cc92' THEN
    RAISE EXCEPTION 'Post-image differs for public.atomic_seat_cashout_locked(uuid,uuid,integer,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)'::regprocedure))
       IS DISTINCT FROM '44d67a9207bd3d30150b0c4e77df7267' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'f3a63f863063f1f38dc80c971d918716' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '353342fb1d0c93d28126ddcaa2c40d1b' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)'::regprocedure))
       IS DISTINCT FROM '7e0f57c0420f3ddc8d99ba854ab5b6c5' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)'::regprocedure))
       IS DISTINCT FROM 'd9de3a68c04f27156747d5750bedc23c' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'acc803e6716136217404044717e06ca4' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_alert_sweep(timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '00dd78ff6dc7406c566337d0d8fab5c7' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_session_set_blind_off(uuid,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM '96210e4c4eddd3af55e9fb0ff2961bb1' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'fc8d0840e91c62acf6350bec53af5be7' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_session_evaluate(uuid,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '06e7a46998d41e36792f61bcf4b5066a' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_pool_enter(uuid,timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'b92bdcf51e65620eb7afa2e39fcba5a3' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_cluster_commit_lightning(uuid,uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM '5b175c890aa8cd08940baf41b4372f15' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '7bff4fe8020f767aea5253b5e29d54a3' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM 'd95782478bbc68e0ddbe7bef14202714' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure))
       IS DISTINCT FROM '84e691e70d43e333b11053473b032aa8' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_game_lobby(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_oversees_club(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '446301cdbc66b1ca26fb6c440b0be855' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_union_oversees_club(uuid,uuid)';
  END IF;
END $post_images$;

-- @probe-for: public.atomic_seat_cashout_locked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.atomic_seat_cashout_locked(gen_random_uuid(), gen_random_uuid(), 1, 'forced');
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'CASHOUT_TABLE_NOT_FOUND' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_owed_leave_returns_to_pool
DO $probe$
BEGIN
  PERFORM public.fn_lightning_owed_leave_returns_to_pool(
    gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid()
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_form_hand
DO $probe$
BEGIN
  PERFORM public.fn_lightning_form_hand(
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, clock_timestamp(), NULL, NULL, NULL
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_presence_report
DO $probe$
BEGIN
  PERFORM public.fn_lightning_presence_report(
    gen_random_uuid(), ARRAY[]::uuid[], ARRAY[]::uuid[], clock_timestamp()
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_settle_hand
DO $probe$
BEGIN
  PERFORM public.fn_lightning_settle_hand(
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'probe',
    gen_random_uuid(), '[]'::jsonb, 0, 0, '{}'::jsonb
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_alert_raise
DO $probe$
BEGIN
  PERFORM public.fn_lightning_alert_raise(
    'probe', gen_random_uuid(), 'probe:' || gen_random_uuid()::text,
    'info', 'probe alert compile check', '{}'::jsonb
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_lightning_alert_sweep cron sweep scans >12.8M cash_cluster_events rows when given 1970-01-01 and runs 24h integrity scans plus 5000-row latency deletes under live clock (exceeds 5s install budget); proved end-to-end on real PG 17 in scripts/qualify-lightning-blind-off.mjs (W8 + Audit F10) and verified by post-image md5.

-- @probe-for: public.fn_cash_session_set_blind_off
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_set_blind_off(gen_random_uuid(), gen_random_uuid(), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_blind_off_waive
DO $probe$
BEGIN
  PERFORM public.fn_lightning_blind_off_waive(gen_random_uuid(), gen_random_uuid(), NULL, 'restricted');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_session_evaluate
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_evaluate(gen_random_uuid(), '[]'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_pool_enter
DO $probe$
BEGIN
  PERFORM public.fn_lightning_pool_enter(gen_random_uuid(), clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_commit_lightning
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_commit_lightning(gen_random_uuid(), gen_random_uuid());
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

-- @probe-for: public.fn_lightning_request_room_departure
DO $probe$
BEGIN
  PERFORM public.fn_lightning_request_room_departure(
    gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, gen_random_uuid(), false
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_seat_sitout
DO $probe$
BEGIN
  PERFORM public.fn_cash_seat_sitout(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_game_lobby
DO $probe$
DECLARE v_gid uuid;
BEGIN
  SELECT id INTO v_gid FROM public.cash_games LIMIT 1;
  IF v_gid IS NOT NULL THEN
    PERFORM public.fn_cash_game_lobby(v_gid);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_oversees_club
DO $probe$
BEGIN
  PERFORM public.fn_union_oversees_club(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
