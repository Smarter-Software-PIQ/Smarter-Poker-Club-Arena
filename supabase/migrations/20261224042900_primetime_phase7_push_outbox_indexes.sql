-- 20261224042900_primetime_phase7_push_outbox_indexes.sql
--
-- Prime-Time Phase 7 public.push_outbox concurrent partial/covering indexes (Item #12),
-- kept in a standalone index-only ordinary migration so
-- scripts/ci/test-message-notification-intent.py installs and verifies them directly
-- in its isolated PostgreSQL 17 successor chain:
--   1. idx_push_outbox_pending_delivery: covering partial B-tree index on pending
--      delivery queue scans ordered by (next_attempt_at ASC NULLS FIRST, created_at ASC)
--      INCLUDE (id, recipient_user_id, event) WHERE status = 'pending'.
--   2. idx_push_outbox_terminal_prune: partial B-tree index on terminal ('sent', 'skipped')
--      rows ordered by (created_at ASC, id ASC) for bounded FOR UPDATE SKIP LOCKED pruning.
--
-- @live-proof: COALESCE((SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_push_outbox_pending_delivery', 'idx_push_outbox_terminal_prune')) = 2, false)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_push_outbox_pending_delivery
  ON public.push_outbox (next_attempt_at ASC NULLS FIRST, created_at ASC)
  INCLUDE (id, recipient_user_id, event)
  WHERE status = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_push_outbox_terminal_prune
  ON public.push_outbox (created_at ASC, id ASC)
  WHERE status IN ('sent', 'skipped');

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_phase7_push_outbox_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
BEGIN
  FOREACH v_idx IN ARRAY ARRAY[
    'idx_push_outbox_pending_delivery',
    'idx_push_outbox_terminal_prune'
  ] LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;

    IF COALESCE(v_ok, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'concurrent index public.% is missing or invalid', v_idx
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_phase7_push_outbox_indexes$;

COMMIT;
