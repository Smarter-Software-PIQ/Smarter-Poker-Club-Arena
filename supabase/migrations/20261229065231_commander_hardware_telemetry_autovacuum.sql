-- Frequent device heartbeats update the same row. Use the Commander vacuum
-- and analyze thresholds on the table installed in 20261228180517.
-- No changes to device data, privileges, or game state.
-- Rollback: ALTER TABLE public.commander_hardware_telemetry RESET (autovacuum_vacuum_scale_factor, autovacuum_analyze_scale_factor);
-- @live-proof: EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.commander_hardware_telemetry'::regclass AND reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_analyze_scale_factor=0.01'])
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.commander_hardware_telemetry SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.01
);

DO $proof$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.commander_hardware_telemetry'::regclass
      AND reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02','autovacuum_analyze_scale_factor=0.01']
  ) THEN
    RAISE EXCEPTION 'Commander telemetry storage settings were not installed';
  END IF;
END
$proof$;
COMMIT;
