-- 20261221024809_horse_option_trial_refuses_plo6_river_shown_hands.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: 'plo6RiverFacingBetIsPricedOnShownHands' = ANY (public.fn_ca_horse_option_trial_refused())
--
-- THE OPTION TRIAL REFUSES plo6RiverFacingBetIsPricedOnShownHands (PLO lead-24 worker plo6river24, 2026-12-20).
--
-- The main thread's response validation reads the option's value from the switch configuration it delivered
-- (responseValidation.ts plo6RiverFacingBetIsPricedOnShownHandsGateCandidates) and never sees a trial, so an ON-arm
-- decision would be refused. The engine's list (HorseOptionTrial.ts OPTION_TRIAL_REFUSED) gains the name; this
-- function returns the same list (optionTrialRefusedNamesAreComplete.law.test.ts). Same function body as
-- 20261220200844 plus one name. No table, no row, no switch is changed. IMMUTABLE function replace: no lock beyond
-- the function's own; one attempt.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

-- The randomised option trial never takes observerEntryReadsTheFloorRecordWindowed (PLO lead-24 styleB24, 2026-12-20):
-- the worker's observer read view takes it from the switch alone (workerRuntime readViewOpts), so a trial's ON arm would
-- decide with the option in its options and the read view without it (aTrialArmAndShareAreFixedAndCapped.law.test.ts).
-- Redefines only the refused list (the 20261218170026 list plus that option); no table, no switch row.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_refused()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT ARRAY[
    'holdemOopReraiseRangeHoldsVsReraise',
    'holdemProfileCompletenessCap',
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
    'styleEvidenceIsTheSameOnEveryWorker',
    'styleLongShownMemory'
  ]::text[]
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_refused() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_refused() TO service_role;


COMMIT;
