-- @live-proof: (SELECT count(*) = 4 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE ((n.nspname = 'public' AND c.relname IN ('idx_accounting_conversations_conversation_id', 'idx_accounting_invoice_deliveries_recipient_mode', 'idx_cron_execution_log_started_at')) OR (n.nspname = 'smarter_private' AND c.relname = 'idx_weekly_agent_statements_agent_message')) AND i.indisvalid AND i.indisready AND i.indislive)
-- 20261215062327_covering_indexes_for_messenger_and_cron_execution_log.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 06:23:27 UTC.
--
-- ROOT-CAUSE INDEXES FOR MESSENGER (51,584 calls / 16.45M ms) & CRON LOG PRUNING:
--   1. public.idx_accounting_conversations_conversation_id:
--      Covers (conversation_id) INCLUDE (sender_id, recipient_id) on 8.9K-row
--      accounting_conversations (previously had NO index on conversation_id,
--      causing Seq Scans on every fn_messenger_accounting_threads call).
--   2. public.idx_accounting_invoice_deliveries_recipient_mode:
--      Covers (recipient_id, delivery_mode, message_id) on 19.3K-row
--      accounting_invoice_deliveries for fn_messenger_accounting_threads.
--   3. smarter_private.idx_weekly_agent_statements_agent_message:
--      Covers (agent_user_id, message_id) on weekly_agent_statements (PK leads
--      with period_end, forcing full scans per fn_messenger_accounting_threads call).
--   4. public.idx_cron_execution_log_started_at:
--      Covers (started_at) on 756K-row cron_execution_log so batched retention
--      pruning (fn_prune_cron_execution_log) never sequentially scans 167 MB.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_conversation_id
  ON public.accounting_conversations (conversation_id)
  INCLUDE (sender_id, recipient_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_invoice_deliveries_recipient_mode
  ON public.accounting_invoice_deliveries (recipient_id, delivery_mode, message_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_weekly_agent_statements_agent_message
  ON smarter_private.weekly_agent_statements (agent_user_id, message_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cron_execution_log_started_at
  ON public.cron_execution_log (started_at);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $index_is_valid$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE (
           (n.nspname = 'public' AND c.relname IN (
             'idx_accounting_conversations_conversation_id',
             'idx_accounting_invoice_deliveries_recipient_mode',
             'idx_cron_execution_log_started_at'
           ))
           OR (n.nspname = 'smarter_private' AND c.relname = 'idx_weekly_agent_statements_agent_message')
         )
     AND i.indisvalid
     AND i.indisready
     AND i.indislive;

  IF v_valid_count IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'messenger/cron_execution_log indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $index_is_valid$;

COMMIT;
