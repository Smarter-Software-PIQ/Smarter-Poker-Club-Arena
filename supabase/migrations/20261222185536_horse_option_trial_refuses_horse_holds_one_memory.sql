-- 20261222185536_horse_option_trial_refuses_horse_holds_one_memory.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: 'horseHoldsOneMemoryOfAnOpponent' = ANY (public.fn_ca_horse_option_trial_refused())
--
-- WHAT THIS CHANGES, AND WHY: the option trial refuses horseHoldsOneMemoryOfAnOpponent (see below).
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).
--
-- Needs ACCESS EXCLUSIVE (or SHARE / SHARE ROW EXCLUSIVE) on a hot table such as
-- clubs, tables or hand_history? Then it waits for the daily 04:00 America/Chicago
-- break (CLAUDE.md section 2 rule 10). Declare it with the rule's header line
-- "install-window: daily-maintenance" (prefixed "-- @", on a line of its own),
-- and optionally name the hot relations this file locks on a second header
-- line "locks: public.clubs, public.tables" (same "-- @" prefix, comma
-- separated, schema-qualified) so the installer sends files sharing a relation
-- together. The locks line orders only; it never widens a timeout.

BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

-- The randomised option trial never takes horseHoldsOneMemoryOfAnOpponent (PLO lead-24 membug25, 2026-12-22):
-- the worker's observer read view takes it from the switch alone (workerRuntime readViewOpts), so a trial's ON arm would
-- decide with the option in its options and the read view without it (aTrialArmAndShareAreFixedAndCapped.law.test.ts).
-- Redefines only the refused list (the 20261221041255 list plus that option); no table, no switch row.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_refused()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT ARRAY[
    'holdemOopReraiseRangeHoldsVsReraise',
    'holdemProfileCompletenessCap',
    'horseHoldsOneMemoryOfAnOpponent',
    'horseRunItTwiceIsPriced',
    'omahaBigBetCallsArePriced',
    'omahaBluffIsPricedAgainstTheTarget',
    'omahaMathCore',
    'omahaMathCorePlo4Flop',
    'omahaMathCorePlo4River',
    'omahaMathCorePlo4Turn',
    'omahaMathCorePlo5Flop',
    'omahaMathCorePlo5River',
    'omahaMathCorePlo5Turn',
    'omahaMathCorePreflop',
    'omahaMultiwayIsPricedInTournaments',
    'observerEntryReadsTheFloorRecordWindowed',
    'omahaOopReraiseRangeHoldsVsReraise',
    'omahaOpponentLifetimeHud',
    'omahaPricedInLightning',
    'omahaPricedRaiseNeverMakesNonNutRaise',
    'omahaSlowplayMixInLightning',
    'omahaStrategyInPlo6',
    'omahaTurnRiverRaiseIsPriced',
    'plo6FacingBetIsLinePriced',
    'plo6FacingBetIsPriced',
    'plo6FacingBetIsPricedV2',
    'plo6RiverFacingBetIsCompositionPriced',
    'plo6RiverFacingBetIsPricedOnShownHands',
    'preflopRaiseReadsTheFloorRecordWindowed',
    'styleEvidenceIsTheSameOnEveryWorker',
    'styleLongShownMemory'
  ]::text[]
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_refused() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_refused() TO service_role;


COMMIT;
