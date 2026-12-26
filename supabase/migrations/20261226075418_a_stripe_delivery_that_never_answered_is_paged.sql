-- 20261226075418_a_stripe_delivery_that_never_answered_is_paged.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A STRIPE DELIVERY THAT DIED WAS SILENT. The critical scan pages a webhook
-- event whose handler said it failed. A handler killed before it could say
-- anything leaves its row on 'processing', and one Stripe stops sending after a
-- single failure stays on 'retrying'. Neither was ever read, so a payment,
-- refund or dispute could stop half way with nobody told.
--
-- The page now also covers a claim older than an hour (a lease lasts five
-- minutes) and a failure or a break deferral older than a day (Stripe sends
-- again within hours). The existing step closes the page when the event is
-- done. Read on production on 2026-12-26: no row matches today.
--
-- LOCKS: none on any table. MONEY: none is read for update or written.
-- ROLLBACK: a new migration restoring the prior fn_sp_critical_scan() body.
--
-- @replaces-md5: public.fn_sp_critical_scan()=fbccc4cec29b1cfd043dd1868196130f
-- @live-proof: position('A DELIVERY THAT NEVER ANSWERED IS PAGED TOO (20261226)' in pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure);
  v_old constant text := $o$       WHERE processed_at >= lb AND processing_status IN ('failed','error','dead_letter')
$o$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'fbccc4cec29b1cfd043dd1868196130f' THEN
    RAISE EXCEPTION 'unanswered-delivery-20261226: pre-image drift: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'unanswered-delivery-20261226: the anchor is not unique';
  END IF;
  EXECUTE replace(v_def, v_old, $n$       -- A DELIVERY THAT NEVER ANSWERED IS PAGED TOO (20261226). A function
       -- killed mid-way records no failure, and a row Stripe stopped sending
       -- says nothing: neither was ever 'failed'.
       WHERE (processed_at >= lb AND processing_status IN ('failed','error','dead_letter'))
          OR (processing_status = 'processing' AND COALESCE(locked_at, processed_at) < now() - interval '1 hour')
          OR (processing_status IN ('retrying','deferred') AND COALESCE(last_failed_at, processed_at) < now() - interval '1 day')
$n$);
END $edit$;

-- @probe-exempt: public.fn_sp_critical_scan is the pager's live five-minute sweep, which the install budget refuses to run; the new condition was read on production over the whole table and matched no row

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure)) IS DISTINCT FROM '30ea6061cdabbf7f8226437d4f7bff33' THEN
    RAISE EXCEPTION 'unanswered-delivery-20261226: post-image mismatch: %',
      md5(pg_get_functiondef('public.fn_sp_critical_scan()'::regprocedure));
  END IF;
END $post$;

COMMIT;
