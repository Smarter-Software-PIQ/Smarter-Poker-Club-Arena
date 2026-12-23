-- Draft timing probe (2026-12-23): how long the registration door's two added
-- steps take on the rehearsal copy. Not for merge.
\timing on
SELECT 'doctrine' AS step, (public.fn_ca_settlement_lane_doctrine()->>'ok') AS ok;
SELECT 'doctrine again' AS step, (public.fn_ca_settlement_lane_doctrine()->>'ok') AS ok;
BEGIN;
SELECT 'rederive' AS step, smarter_private.heads_up_rematch_rederive()->>'ok' AS ok;
COMMIT;
BEGIN;
SELECT 'rederive again' AS step, smarter_private.heads_up_rematch_rederive()->>'ok' AS ok;
COMMIT;
SELECT 'VERIFY PASSED timing probe' AS done;
