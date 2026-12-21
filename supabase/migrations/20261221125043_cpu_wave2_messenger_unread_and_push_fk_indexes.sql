-- 20261221125043_cpu_wave2_messenger_unread_and_push_fk_indexes.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- @live-proof: COALESCE((SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_social_messages_conv_unread_live','idx_push_outbox_accounting_notif_id_fk')) = 2, false)
--
-- Companion Wave 2 messenger & push_outbox concurrent indexes (both tables <= 22,194
-- pages), kept in a standalone index-only file so scripts/ci/test-message-notification-intent.py
-- installs and verifies them directly in its isolated PostgreSQL 17 successor chain:
--   1. idx_social_messages_conv_unread_live on public.social_messages (8,853 pages):
--      covering partial B-tree index (conversation_id, created_at) INCLUDE (sender_id)
--      WHERE COALESCE(is_deleted, false) = false, turning fn_get_user_conversations'
--      correlated unread_count scan into an Index-Only Scan.
--   2. idx_push_outbox_accounting_notif_id_fk on public.push_outbox (22,194 pages):
--      covers foreign key push_outbox_accounting_notification_id_fkey to eliminate
--      sequential scans on accounting_notifications parent deletes/prunes.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_social_messages_conv_unread_live
  ON public.social_messages (conversation_id, created_at)
  INCLUDE (sender_id)
  WHERE COALESCE(is_deleted, false) = false;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_push_outbox_accounting_notif_id_fk
  ON public.push_outbox (accounting_notification_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify_wave2_messenger_push_indexes$
DECLARE
  v_name text;
  v_ok boolean;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'idx_social_messages_conv_unread_live',
    'idx_push_outbox_accounting_notif_id_fk'
  ] LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_name;

    IF v_ok IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'wave2_messenger_push_index_invalid_or_missing: public.%', v_name
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_wave2_messenger_push_indexes$;

COMMIT;
