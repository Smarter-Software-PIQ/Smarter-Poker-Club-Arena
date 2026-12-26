/**
 * WHICH FIELDS OF THE TOURNAMENT PROJECTION MOVE THE STRATEGY DRAW (sat29, PLO lead-27, 2026-12-26).
 *
 * A Horse's mixed strategy is sampled from a key built over the game state the table engine hands the decision
 * (protocol.validatedHorsePolicySamplingKey). Every field of `gameState.tournament` is in that key unless it is left
 * out by name. So a field ADDED to the projection, data-only or not, changes the key of every decision that carries
 * it, and each of those decisions draws a different random number than it did the day before: no rule changed and
 * the hands did. On 2026-12-26 the count of open rebuy offers was one line away from doing that to every decision of
 * every tournament with an offer open; it was caught by reading, not by a test.
 *
 * Every key the table engine writes into the projection (ServerTableEngineTurns.horseTournamentContext) is therefore
 * in exactly ONE of the lists below, and aTournamentFieldNeverMovesTheStrategyDrawUnseen.law.test.ts fails when one is
 * in neither, when a listed name is no longer written, and when a list says something the key does not do.
 *   - EXCLUDED: carried and bound by the full request key, left out of the draw. The place for a data-only field.
 *   - BOUND: in the draw. The baseline is what the key held when this file was written. Adding a name here resamples
 *     every decision that carries the field: it needs the lane lead and a stated reason (ADDED, below).
 */

/** Left out of the strategy draw's key; the full request key still binds each of them. */
export const HORSE_DRAW_KEY_EXCLUDED_TOURNAMENT_FIELDS = Object.freeze([
  'contextProvenance',
  'payoutTermsVersion',
  'prizePoolFinalized',
  'bubbleProtection',
  'prizeUnitCents',
  'finalizedPrizeLadder',
  // The number of open rebuy offers (sat29, 2026-12-26): newly captured data, read only by the satellite context
  // completion under options that are OFF. Carrying it resamples nothing: every decision of a tournament with an
  // offer open keeps the strategy draw it had before the field existed.
  'pendingRecoveryPlayers',
] as const);

/** In the strategy draw's key since before this list existed (2026-12-26). Never add here: use ADDED with a reason. */
export const HORSE_DRAW_KEY_BASELINE_TOURNAMENT_FIELDS = Object.freeze([
  'schemaVersion',
  'contextStatus',
  'contextIssues',
  'sourceAgeMs',
  'tournamentId',
  'tournamentType',
  'tournamentStatus',
  'gameVariant',
  'entrants',
  'nearBubble',
  'inMoney',
  'playersLeft',
  'spotsPaid',
  'avgStackChips',
  'medianStackChips',
  'seatsPerTable',
  'playersAtTable',
  'currentLevel',
  'currentSmallBlind',
  'currentBigBlind',
  'currentAnte',
  'anteType',
  'nextSmallBlind',
  'nextBigBlind',
  'nextAnte',
  'levelDurationMin',
  'levelElapsedMin',
  'registrationOpen',
  'lateRegistrationOpen',
  'registrationRequiresAuthorization',
  'isPko',
  'isBounty',
  'isMysteryBounty',
  'mysteryBountyStage',
  'reentryAllowed',
  'reentryOpen',
  'maxReentries',
  'rebuyAllowed',
  'rebuyOpen',
  'maxRebuys',
  'addOnAvailable',
  'addOnPeriodOpen',
  'addOnCost',
  'addOnChips',
  'addOnLevels',
  'onBreak',
  'breakKeepsMemory',
  'handForHand',
  'handForHandExpected',
  'm',
  'bountyFactor',
  'stacks',
  'stackByUser',
  'payoutPct',
  'mysteryChestsLeft',
  'mysteryMeanCents',
  'mysteryTopCents',
  'mysteryTopLive',
  'meanBountyCents',
  'prizePoolCents',
  'committedPrizePoolCents',
  'dueAddOnPricingPoolCents',
  'dueAddOnChips',
  'finalPoolCentsPerChip',
  'bountyPoolCents',
  'buyInCents',
  'startingStackChips',
  'rebuyCostCents',
  'rebuyChips',
  'rebuyPrizeContributionCents',
  'rebuyBountyContributionCents',
  'reloadsUsed',
  'addOnTaken',
  'rebuyAffordable',
  'addOnAffordable',
  'finalTable',
  'nextBlindInMin',
  'nextBlindMult',
  'satellite',
  'satelliteSeats',
  'satelliteProvisional',
  'bountyByUser',
  'bountyByUserAfterKnockouts',
] as const);

/**
 * Fields put in the strategy draw's key on purpose after 2026-12-26: name -> why the decisions that carry it may be
 * resampled (the option it lands with, or the lead's ruling). Empty today.
 */
export const HORSE_DRAW_KEY_ADDED_TOURNAMENT_FIELDS: Readonly<Record<string, string>> =
  Object.freeze({});
