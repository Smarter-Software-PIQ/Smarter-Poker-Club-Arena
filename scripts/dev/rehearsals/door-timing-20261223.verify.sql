-- Draft timing probe (2026-12-23): why the lane doctrine is slow right after
-- function DDL in the same transaction. Not for merge.
\timing on
SELECT 'A standalone' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
BEGIN;
DO $$ BEGIN EXECUTE pg_get_functiondef('public.fn_flight_registration_open(uuid)'::regprocedure); END $$;
SELECT 'B after 1 recreate' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
ROLLBACK;
BEGIN;
DO $$ DECLARE s text; BEGIN FOREACH s IN ARRAY ARRAY['public.fn_register_for_tournament_before_atomic_capacity_20260907(uuid,boolean)','public.fn_register_horse_for_tournament_before_maintenance_gate(uuid,uuid)','public.fn_register_for_tournament_before_maintenance_announcement_gate(uuid,boolean)','public.fn_tournament_players_bagged_custody_fence()','public.fn_ca_guarantee_entry_period_ended(uuid)','public.fn_close_tournament_entry_window(uuid,text)'] LOOP EXECUTE pg_get_functiondef(s::regprocedure); END LOOP; END $$;
SELECT 'C after the 6 door bodies recreated' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
ROLLBACK;
BEGIN;
SELECT 'D rederive' s, smarter_private.heads_up_rematch_rederive()->>'ok';
SELECT 'D doctrine after rederive' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
ROLLBACK;
BEGIN;
SELECT 'E doctrine first in txn' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
DO $$ BEGIN EXECUTE pg_get_functiondef('public.fn_flight_registration_open(uuid)'::regprocedure); END $$;
SELECT 'E doctrine after 1 recreate' s, public.fn_ca_settlement_lane_doctrine()->>'ok';
ROLLBACK;
SELECT 'VERIFY PASSED timing probe' AS done;
