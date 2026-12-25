-- 20261225135747_horse_option_trial_refuses_the_tournament_break_memory_optio.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @replaces-md5: public.fn_ca_horse_option_trial_refused()=c8aed19c2bba2a852ec59407ee533095
-- @live-proof: 'aTournamentBreakKeepsTheHorsesMemory' = ANY (public.fn_ca_horse_option_trial_refused())
--
-- THE OPTION TRIAL REFUSES aTournamentBreakKeepsTheHorsesMemory (2026-12-25, PLO lead-26 worker seat37).
--
-- The engine's main thread reads this option from the switch configuration it delivered
-- (responseValidation.ts tournamentBreakKeepsMemoryGate) to mark a paused-clock tournament
-- snapshot, and never sees a trial, so a trial's ON arm would decide with the option on while
-- the main thread marked nothing. The engine's list (HorseOptionTrial.ts OPTION_TRIAL_REFUSED)
-- gains the name; this returns the same list. The body replaced is the one installed in
-- production today (read read-only on 2026-12-25: the 32 names of
-- 20261223065841, md5 above); nothing else in it changes. No trial exists or has existed.
-- No table, row or switch changes. One attempt, no retry.
BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_refused()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT ARRAY[
    'aTournamentBreakKeepsTheHorsesMemory',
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
