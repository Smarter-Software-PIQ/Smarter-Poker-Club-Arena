-- 20261223065841_horse_option_trial_refuses_the_own_history_read_option.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @replaces-md5: public.fn_ca_horse_option_trial_refused()=e0935cda1ed594ad707c4cc477994e5c
-- @live-proof: ARRAY['ownPublicHistoryIsAsOfItsRead', 'horseHoldsOneMemoryOfAnOpponent']::text[] <@ public.fn_ca_horse_option_trial_refused()
--
-- THE OPTION TRIAL REFUSES ownPublicHistoryIsAsOfItsRead (2026-12-23).
--
-- The main thread reads this option from the switch configuration it delivered
-- (responseValidation.ts ownPublicHistoryAsOfReadGate) and never sees a trial, so
-- a trial's ON arm would decide with it on while the main thread's history caches
-- ran with it off. The engine's list (HorseOptionTrial.ts OPTION_TRIAL_REFUSED)
-- gains the name; this returns the same list. The law that compares the two with
-- the readers missed it because a line break sat before the name. No trial exists
-- or has existed. No table, row or switch changes. One attempt, no retry.
--
-- FIXED IN PLACE 2026-12-23 (refused at 07:13 CST, never installed): #14046
-- (20261222185536) added horseHoldsOneMemoryOfAnOpponent to the same list and
-- was installed first, so this body would have dropped that name. The list now
-- carries both and the preimage is the installed body.
BEGIN;

SET LOCAL lock_timeout = '3s';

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
    'ownPublicHistoryIsAsOfItsRead',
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
