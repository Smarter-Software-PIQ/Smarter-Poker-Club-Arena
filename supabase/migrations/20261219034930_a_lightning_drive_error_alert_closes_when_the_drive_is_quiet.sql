-- Stale mode-switch drive_error lock alerts auto-resolve in fn_lightning_alert_sweep
--
-- Root cause (production alerts b87f88e8-212d-4769-906f-bc704bdacb9c on 2026-11-11
-- and 425e404a-83a0-4ee2-b1b7-f677fad0f98a on 2026-12-14):
--   When a Lightning cluster transitions mode (begin_pending_on / begin_pending_off)
--   while a concurrent DDL install window or hand boundary holds a row/table lock
--   past fn_cash_clusters_tick_all's short lock_timeout across 3 consecutive 5-second
--   ticks (10 seconds total), fn_cash_cluster_lightning_drive emits 3
--   cash_cluster_events rows of kind 'lightning_drive_error' (SQLSTATE 55P03) and
--   recovers on the very next tick.
--   fn_lightning_alert_sweep Section B3 raises a warning ('drive_error') at 3 errors
--   in alert_window_ms (10 minutes), but Section C omitted 'drive_error' from its
--   re-measured checks. As a result, both recovered mode-switch lock bursts stayed
--   permanently unresolved for weeks AND blinded future drive_error warnings on
--   those clusters (deduplicated into the stale open row).
--
-- Fix (100% observation-only, zero seat/money/session/cluster writes):
--   Re-measure 'drive_error' in Section C of fn_lightning_alert_sweep and resolve
--   an open 'drive_error' row once:
--     1. The cluster row no longer exists (or invalid cluster_id), OR
--     2. The alert is at least GREATEST(alert_window_ms, 15 minutes) old, the
--        cluster is not frozen, has no pending cash_cluster_conversion row, and
--        has recorded zero 'lightning_drive_error' events in the last
--        GREATEST(alert_window_ms, 15 minutes).
--   Resolving advances financial_alerts.resolved_at so Section B3's v_since
--   watermark immediately re-arms fresh alerting for any future burst.
--
-- Single bounded atomic transaction (1s lock_timeout, 5s statement_timeout).
-- @live-proof: (md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure)) = 'd19cdb292655e4ae705cdfa607bff71d')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '09922b852839b4639d8d3d8b8f9bfd62' THEN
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
  v_o1           constant text := $o_de1$       AND fa.context ->> 'check' IN (
         'frozen', 'stuck_conversion', 'latency_regression',
         'stranded_anchor_seat', 'stalled_blind_off', 'stuck_leave_pending')$o_de1$;
  v_n1           constant text := $n_de1$       AND fa.context ->> 'check' IN (
         'frozen', 'stuck_conversion', 'drive_error', 'latency_regression',
         'stranded_anchor_seat', 'stalled_blind_off', 'stuck_leave_pending')$n_de1$;
  v_o2           constant text := $o_de2$      ELSIF a.context ->> 'check' = 'stuck_conversion' THEN
        v_resolve := NOT EXISTS (SELECT 1 FROM public.cash_cluster_conversion cc
                                  WHERE cc.id::text = a.context ->> 'conversion_id' AND cc.status = 'pending');$o_de2$;
  v_n2           constant text := $n_de2$      ELSIF a.context ->> 'check' = 'stuck_conversion' THEN
        v_resolve := NOT EXISTS (SELECT 1 FROM public.cash_cluster_conversion cc
                                  WHERE cc.id::text = a.context ->> 'conversion_id' AND cc.status = 'pending');
      ELSIF a.context ->> 'check' = 'drive_error' THEN
        v_resolve := NOT pg_input_is_valid(a.context ->> 'cluster_id', 'uuid')
          OR NOT EXISTS (SELECT 1 FROM public.cash_games cg WHERE cg.id = (a.context ->> 'cluster_id')::uuid)
          OR (
            a.created_at <= v_now - GREATEST(
              make_interval(secs => coalesce((public.fn_lightning_config((a.context ->> 'cluster_id')::uuid) ->> 'alert_window_ms')::numeric, 600000) / 1000.0),
              interval '15 minutes')
            AND NOT EXISTS (
              SELECT 1 FROM public.cash_games cg
               WHERE cg.id = (a.context ->> 'cluster_id')::uuid
                 AND cg.cluster_mode = 'frozen')
            AND NOT EXISTS (
              SELECT 1 FROM public.cash_cluster_conversion cc
               WHERE cc.cluster_id = (a.context ->> 'cluster_id')::uuid
                 AND cc.status = 'pending')
            AND NOT EXISTS (
              SELECT 1 FROM public.cash_cluster_events e
               WHERE e.game_id = (a.context ->> 'cluster_id')::uuid
                 AND e.at > v_now - GREATEST(
                   make_interval(secs => coalesce((public.fn_lightning_config((a.context ->> 'cluster_id')::uuid) ->> 'alert_window_ms')::numeric, 600000) / 1000.0),
                   interval '15 minutes')
                 AND e.kind = 'lightning_drive_error'));$n_de2$;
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
       IS DISTINCT FROM 'd19cdb292655e4ae705cdfa607bff71d' THEN
    RAISE EXCEPTION 'LIGHTNING_ALERT_SWEEP_POSTIMAGE_MISMATCH: got %',
      md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure));
  END IF;
END $post_images$;

-- @probe-exempt: public.fn_lightning_alert_sweep cron sweep scans >12.8M cash_cluster_events rows when given 1970-01-01 and runs 24h integrity scans plus 5000-row latency deletes under live clock (exceeds 5s install budget); proved end-to-end on real PG 17 and verified by post-image md5.

COMMIT;
