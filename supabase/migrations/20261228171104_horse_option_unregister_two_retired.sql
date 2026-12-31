-- 20261228171104_horse_option_unregister_two_retired.sql
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option IN ('holdemTournamentReraisedOpenerIsPricedByHandClass', 'holdemTournamentReraisedOpenerIsPricedBySize')) = 0
-- @rehearsal-schema-only-exempt: unregisters two retired options from live ca_horse_option_whitelist rows absent from a schema-only copy
--
-- HORSE OPTION SWITCH: 2 OPTIONS REMOVED (retired 2026-12-28, PLO/NLH lead-28 worker huopen3)
--
-- The engine no longer has these two options (docs/changelog/2026-12-28-two-dead-horse-options-are-retired.md). Each call
-- is approved by name in OPTION_SWITCH_APPROVED_UNLOCKS (server/src/engine/HorseOptionSwitchMigrationLists.ts).
--
-- WHAT IT DOES: one fn_ca_horse_option_unregister call per option: the option's row leaves
-- public.ca_horse_option_whitelist, so no switch row can name it again. It adds no table, column, function or switch
-- row and switches nothing.
--
-- IT NEVER FIXES DATA: an option that is held off-only, has a switch row, or is not registered raises, and nothing is
-- removed. Running it a second time therefore raises.
--
-- COST: one primary-key delete per option; each call takes SHARE ROW EXCLUSIVE on the switch table (one row per
-- switched option, read once per 30 seconds; reads are not blocked). No DDL.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_unregister('holdemTournamentReraisedOpenerIsPricedByHandClass', '20261228171104_horse_option_unregister_two_retired');
SELECT public.fn_ca_horse_option_unregister('holdemTournamentReraisedOpenerIsPricedBySize', '20261228171104_horse_option_unregister_two_retired');

COMMIT;
