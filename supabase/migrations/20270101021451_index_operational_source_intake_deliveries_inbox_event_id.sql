-- 20270101021451_index_operational_source_intake_deliveries_inbox_event_id.sql
--
-- Concurrent partial B-tree index on operational_source_intake.deliveries(inbox_event_id)
-- WHERE inbox_event_id IS NOT NULL.
--
-- Root cause: operational_source_intake.deliveries (~351k rows, 35 MB) carries
-- FK constraint deliveries_inbox_event_id_fkey REFERENCES public.operational_alert_events(id)
-- with zero index on inbox_event_id. Every row deleted by
-- public.fn_ca_prune_archived_alert_mirrors (plus its NOT EXISTS subquery)
-- forced a full 35 MB sequential scan of operational_source_intake.deliveries,
-- stalling sp_ca_minute_watch_dispatcher for ~28.05 seconds per prune pass.
--
-- @nullable: deliveries.inbox_event_id
-- @large-table-index-ok: Concurrent partial FK index on operational_source_intake.deliveries (~351k rows, 35 MB) eliminating 28.05 s sequential scans during fn_ca_prune_archived_alert_mirrors; zero table lock or balance writes.
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND x.indisready AND x.indislive AND i.relnamespace = 'operational_source_intake'::regnamespace AND i.relname = 'idx_operational_source_intake_deliveries_inbox_event_id')

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_source_intake_deliveries_inbox_event_id
  ON operational_source_intake.deliveries (inbox_event_id)
  WHERE inbox_event_id IS NOT NULL;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relnamespace = 'operational_source_intake'::regnamespace
       AND i.relname = 'idx_operational_source_intake_deliveries_inbox_event_id'
  ) THEN
    RAISE EXCEPTION 'idx_operational_source_intake_deliveries_inbox_event_id is missing or invalid';
  END IF;
END
$verify$;

COMMIT;
