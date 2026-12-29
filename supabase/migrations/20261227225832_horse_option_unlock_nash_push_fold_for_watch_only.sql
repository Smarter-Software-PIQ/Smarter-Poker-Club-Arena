-- 20261227225832_horse_option_unlock_nash_push_fold_for_watch_only.sql
-- @rehearsal-schema-only-exempt: lifts the off-only hold of one whitelist row (nashPushFoldIcm) by name and refuses without it; a schema-only restore holds no whitelist rows, so it refuses there by design; run on 2026-12-28 on a throwaway database that holds the rows (the pull request carries the output)
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option = 'nashPushFoldIcm' AND NOT off_only AND shadow = 'shadow') = 1
--
-- HORSE OPTION SWITCH: THE OFF-ONLY HOLD OF nashPushFoldIcm IS LIFTED BY NAME
--
-- The option prices a short stack's first-in all in, and its call of a lone first-in all in, on the prize money where a
-- pay jump is live. It was held off-only under the owner preflop range hold. The lift is recorded in source
-- (OPTION_SWITCH_PREFLOP_HOLD_LIFTED.nashPushFoldIcm) and approved by name in OPTION_SWITCH_APPROVED_UNLOCKS.
--
-- WHAT IT DOES: one unlock call naming the one migration that holds the option, and one allow_shadow call so it can be
-- watched before it acts, as every option of its kind. IT SWITCHES NOTHING ON: no switch row is the release default (off),
-- and a row 'on' still needs its authority file, its evidence and the switch tool's checks. No table, column or function
-- changes. It names every hold there is, so if another hold was added meanwhile it raises and installs nothing.
--
-- COST: two primary-key writes on the whitelist table.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_unlock('nashPushFoldIcm', ARRAY['20261125234502_a_horse_option_registers_itself'], '20261227225832_horse_option_unlock_nash_push_fold_for_watch_only');
SELECT public.fn_ca_horse_option_allow_shadow('nashPushFoldIcm', 'shadow', '20261227225832_horse_option_unlock_nash_push_fold_for_watch_only');

COMMIT;
