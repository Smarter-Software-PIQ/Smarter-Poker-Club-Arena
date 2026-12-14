-- Classic Cash / Must Move active Hit-and-Run blind-off parity in fn_lightning_alert_sweep
--
-- Root cause (Backup Engine soak 49132530436, 2026-12-13):
--   On Classic Cash / Must Move tables (non-Lightning), a mid-hand voluntary
--   leave refused at settlement for Hit-and-Run / Big-Win owed hands keeps
--   table_seats.leave_pending = true while cash_player_session.hr_blind_off = true
--   so the durable departure survives engine restarts (seats.ts:processLeavePending).
--   Playing off 10-20 owed hands on a 6-max Classic table legitimately takes
--   6-20 minutes. Previously, fn_lightning_alert_sweep Section B9 flagged ANY
--   leave_pending = true seat older than 5 minutes as STUCK_LEAVE_PENDING without
--   distinguishing actively-progressing Classic blind-offs from genuinely stuck
--   or stalled departures.
--
-- Fix (100% observation-only, zero seat/money/session mutations, zero horse branches):
--   Exempt a seat from stuck_leave_pending (and auto-resolve in Section C) ONLY
--   when ALL hold:
--     1. Non-Lightning table (cg.cluster_mode IS DISTINCT FROM 'lightning' OR NOT lightning_enabled).
--     2. Voluntary departure request (coalesce(sdr.leave_mode = 'voluntary', false)).
--     3. Leave is legally held by fn_cash_leave_check (allowed IS FALSE - covers
--        Hit-and-Run, Big-Win, hr_engine_ack, stack > baseline, and asked-before
--        exemptions in one authoritative source of truth).
--     4. Open table-scoped cash_player_session has hr_blind_off IS TRUE and
--        hr_engine_ack IS TRUE with hand progress within the last 10 minutes
--        (stay_last_tick_at is preserved on non-dealt polls by 20261213111138, so
--        a genuinely stalled Classic blind-off is still caught after 10 minutes).
--   Active Lightning clusters, forced admin kicks, non-blind-off seats, seats
--   with 0 hands owed / asked-before-HR exemptions, missing seat_departure_requests
--   rows, and stalled Classic blind-offs (>10m without progress) all continue to
--   alert cleanly.
--
-- Single bounded atomic transaction (1s lock_timeout, 5s statement_timeout).
-- @live-proof: (md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure)) = '09922b852839b4639d8d3d8b8f9bfd62')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'acc803e6716136217404044717e06ca4' THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_PREIMAGE_DRIFTED';
  END IF;
END $pre_images$;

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
  v_o1           constant text := $o_lp1$       WHERE ts.left_at IS NULL
         AND ts.leave_pending IS TRUE
         AND coalesce(sdr.created_at, ts.joined_at) <= v_now - interval '5 minutes'
         AND (cg.id IS NULL OR public.fn_lightning_player_live_hand(ts.user_id, cg.id) IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.hand_state_snapshots hss
                          WHERE hss.table_id = ts.table_id AND hss.is_complete = false)$o_lp1$;
  v_n1           constant text := $n_lp1$       WHERE ts.left_at IS NULL
         AND ts.leave_pending IS TRUE
         AND coalesce(sdr.created_at, ts.joined_at) <= v_now - interval '5 minutes'
         AND (cg.id IS NULL OR public.fn_lightning_player_live_hand(ts.user_id, cg.id) IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.hand_state_snapshots hss
                          WHERE hss.table_id = ts.table_id AND hss.is_complete = false)
         AND NOT (
           (cg.cluster_mode IS DISTINCT FROM 'lightning' OR coalesce(cg.lightning_enabled, false) IS FALSE)
           AND coalesce(sdr.leave_mode = 'voluntary', false)
           AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'allowed')::boolean, true) IS FALSE
           AND EXISTS (
             SELECT 1
               FROM public.cash_player_session cs
              WHERE cs.player_id = ts.user_id
                AND cs.scope_type = 'table'
                AND cs.scope_id = ts.table_id
                AND cs.closed_at IS NULL
                AND cs.hr_blind_off IS TRUE
                AND coalesce(cs.hr_engine_ack, false) IS TRUE
                AND GREATEST(
                      cs.opened_at,
                      coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                      coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                      coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz)
                    ) > v_now - interval '10 minutes'))$n_lp1$;
  v_o2           constant text := $o_lp2$      ELSIF a.context ->> 'check' = 'stuck_leave_pending' THEN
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
               AND ts.leave_pending IS TRUE));$o_lp2$;
  v_n2           constant text := $n_lp2$      ELSIF a.context ->> 'check' = 'stuck_leave_pending' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'occupancy_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.table_seats ts
              JOIN public.tables tb
                ON tb.id = ts.table_id
               AND coalesce(tb.is_deleted, false) = false
               AND coalesce(tb.lifecycle, '') <> 'closed'
              LEFT JOIN public.cash_games cg ON cg.id = tb.cluster_id
              LEFT JOIN public.seat_departure_requests sdr ON sdr.occupancy_id = ts.occupancy_id
             WHERE ts.occupancy_id = (a.context ->> 'occupancy_id')::uuid
               AND ts.left_at IS NULL
               AND ts.leave_pending IS TRUE
               AND NOT (
                 (cg.cluster_mode IS DISTINCT FROM 'lightning' OR coalesce(cg.lightning_enabled, false) IS FALSE)
                 AND coalesce(sdr.leave_mode = 'voluntary', false)
                 AND coalesce((public.fn_cash_leave_check(ts.user_id, ts.table_id) ->> 'allowed')::boolean, true) IS FALSE
                 AND EXISTS (
                   SELECT 1
                     FROM public.cash_player_session cs
                    WHERE cs.player_id = ts.user_id
                      AND cs.scope_type = 'table'
                      AND cs.scope_id = ts.table_id
                      AND cs.closed_at IS NULL
                      AND cs.hr_blind_off IS TRUE
                      AND coalesce(cs.hr_engine_ack, false) IS TRUE
                      AND GREATEST(
                            cs.opened_at,
                            coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                            coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                            coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz)
                          ) > v_now - interval '10 minutes'))));$n_lp2$;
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

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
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

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '09922b852839b4639d8d3d8b8f9bfd62' THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_POSTIMAGE_MISMATCH: got %',
      md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure));
  END IF;
END $post_images$;

-- @probe-exempt: public.fn_lightning_alert_sweep cron sweep scans >12.8M cash_cluster_events rows when given 1970-01-01 and runs 24h integrity scans plus 5000-row latency deletes under live clock (exceeds 5s install budget); proved end-to-end on real PG 17 in scripts/qualify-lightning-blind-off.mjs and verified by post-image md5.

COMMIT;
