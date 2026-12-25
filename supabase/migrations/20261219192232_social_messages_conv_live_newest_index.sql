-- 20261219192232_social_messages_conv_live_newest_index.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- @live-proof: COALESCE((SELECT i.indisvalid AND i.indisready AND i.indislive FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'idx_social_messages_conv_live_newest'), false)
--
-- Partial newest-first B-tree index on public.social_messages (8,853 pages) so
-- public.fn_messenger_accounting_threads walks (conversation_id, created_at DESC,
-- id DESC) directly for non-deleted rows without sorting long accounting threads,
-- and registers cleanly in scripts/ci/test-message-notification-intent.py's
-- executable successor chain.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_social_messages_conv_live_newest
  ON public.social_messages (conversation_id, created_at DESC, id DESC)
  WHERE COALESCE(is_deleted, false) = false;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_social_messages_live_newest_idx$
DECLARE
  v_ok boolean;
BEGIN
  SELECT (i.indisvalid AND i.indisready AND i.indislive)
    INTO v_ok
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'idx_social_messages_conv_live_newest';

  IF v_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'idx_social_messages_conv_live_newest missing or invalid'
      USING ERRCODE = '55000';
  END IF;
END $verify_social_messages_live_newest_idx$;

COMMIT;
