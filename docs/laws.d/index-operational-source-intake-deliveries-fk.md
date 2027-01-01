# tests/index-operational-source-intake-deliveries-fk.law.test.ts

Pins the concurrent partial FK index `idx_operational_source_intake_deliveries_inbox_event_id` on `operational_source_intake.deliveries (inbox_event_id) WHERE inbox_event_id IS NOT NULL` (`20270101021451_index_operational_source_intake_deliveries_inbox_event_id.sql`) so `public.fn_ca_prune_archived_alert_mirrors` never performs a 35 MB sequential scan per deleted archived alert row.
