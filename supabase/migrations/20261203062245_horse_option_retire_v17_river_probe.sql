-- 20261203062245_horse_option_retire_v17_river_probe.sql
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option = 'v17RiverProbe') = 0
--
-- HORSE OPTION SWITCH: v17RiverProbe RETIRED (lifted hold, then removed from the whitelist)
--
-- PLO-OWNER lead-13 worker RETIRE, 2026-12-03, RETIRE-LIST R2 approved by the lead. The V17 river delayed probe decided
-- 0 production actions in 14 days (receipt v17_river_probe = 0 every day, 2026-11-19 to 2026-12-02, every game, tables
-- and Lightning; off-only since 2026-10-16 after measured harm, -0.11 +/- 0.04 bb/100). Its code, its ledger flag and
-- its option are removed in the same change, so the engine registry no longer holds it and the whitelist follows
-- (everyUpgradeHasALiveSwitch.law.test.ts: the whitelist of all migrations together equals OPTION_SWITCH_REGISTRY).
--
-- WHAT IT DOES: lifts the option's only off-only hold by name (the seed hold of 20261125234502), then removes its
-- whitelist row. Both calls are approved by name in OPTION_SWITCH_APPROVED_UNLOCKS. The option has no switch row
-- (fn_ca_horse_option_unregister refuses otherwise), so no switch state changes and the audit table is not touched:
-- its history stays. No table, column or function is added; nothing is switched.
--
-- COST: two primary-key writes on the whitelist; each call takes SHARE ROW EXCLUSIVE on the switch table (reads are
-- not blocked). No DDL.
BEGIN;

SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_unlock('v17RiverProbe', ARRAY['20261125234502_a_horse_option_registers_itself'], '20261203062245_horse_option_retire_v17_river_probe');
SELECT public.fn_ca_horse_option_unregister('v17RiverProbe', '20261203062245_horse_option_retire_v17_river_probe');

COMMIT;
