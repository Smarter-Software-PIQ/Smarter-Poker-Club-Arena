/**
 * THE REVIEWED LIST of noDecisionReadsWhoIsAPerson.law.test.ts (2026-12-25, PLO lead-26 worker identity44).
 *
 * Every place in the modules a Horse decision can reach that names who is a person, with why it may. A use that is not here
 * fails the law. Before adding one, ask: can the answer change an action, an amount, a price, a table row or a record key a
 * decision reads? If yes it does not belong here: read the player's own record instead, the same way for everyone.
 *
 * `uses`: the name -> how many times the module uses it. In decision code the number is exact, so a new use of an old name
 * fails too; 0 (services that never feed a decision) means any number.
 */
export interface ReviewedIdentityUse {
  readonly why: keyof typeof WHY;
  readonly note?: string;
  readonly uses: Readonly<Record<string, number>>;
}
export const WHY = {
  own: 'the name of the deciding Horse, of the seat roles or of a type, never who an opponent is',
  table:
    'the name of a measured table. Every caller passes people (HorseOmahaPricedMode.omahaPeopleReferenceFor, a function of no game state), so the Horse rows are kept measurements no decision reads',
  text: 'provenance text or a registry note about a measured window; not read by code',
  record: 'a record or receipt written after the decision is final; no decision reads it back',
  origin:
    "who produced an action, to tell a real choice from a forced or liveness one. A person's choice and a Horse's are admitted alike",
  seat: 'seating, wallets, pushes and lobby: who gets a chair, never how a hand is played',
  account:
    "one fixed platform account or the club that owns a game (event owner, rake, bankroll holder), never a seat's",
  name: 'a display name, for the screen',
} as const;
export const REVIEWED: Readonly<Record<string, ReviewedIdentityUse>> = {
  'src/benchmark/JointStrengthContract.ts': {
    why: 'text',
    note: 'a qualification contract names the population its result was measured on',
    uses: { humanPopulation: 0 },
  },
  'src/benchmark/OmahaVariantStrengthContract.ts': { why: 'text', uses: { humanPopulation: 0 } },
  'src/benchmark/Plo4StrengthContract.ts': { why: 'text', uses: { humanPopulation: 0 } },
  'src/benchmark/RemainingVariantStrengthContract.ts': {
    why: 'text',
    uses: { humanPopulation: 0 },
  },
  'src/cluster/cashSeatCommittedSignal.ts': {
    why: 'seat',
    uses: { loneHumanListener: 0, noteLoneHumanSeated: 0, onLoneHumanSeated: 0 },
  },
  'src/config/cashRakePolicy.ts': { why: 'account', uses: { 'one account id': 0 } },
  'src/domain/ArenaContext.ts': { why: 'account', uses: { club_id: 0 } },
  'src/engine/HorseConfirmedSeatRole.ts': {
    why: 'seat',
    note: 'marks a seat from its profile for the saved-profile read at the deal and the records',
    uses: { "'horse'": 2, "'human'": 3, confirmedHuman: 1 },
  },
  'src/engine/HorseDecisionHandBinding.ts': {
    why: 'origin',
    note: "the deciding Horse's own accepted action must be its policy's",
    uses: { "'horse_policy'": 1 },
  },
  'src/engine/HorseDecisionRecord.ts': {
    why: 'record',
    uses: { hasHuman: 2, has_human: 2, isHorse: 2 },
  },
  'src/engine/HorseLogic.ts': {
    why: 'own',
    note: "humanUserIds is the declared input field the shadow stage and records read; 'person' is the source of a bet record (his own, not the population's); omahaPricedPriorsByOpponentKind is an option name; horseSeatRole* are blind positions",
    uses: {
      "'person'": 4,
      horseSeatRoleReads: 1,
      horseSeatRolesComeFromThePostedBlinds: 1,
      humanUserIds: 1,
      omahaPricedPriorsByOpponentKind: 2,
    },
  },
  'src/engine/HorseObservationIdentity.ts': {
    why: 'origin',
    uses: { "'horse_policy'": 1, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/HorseOmahaBluffPricedAgainstTheTarget.ts': {
    why: 'table',
    uses: { OmahaOpponentKind: 1 },
  },
  'src/engine/HorseOmahaBombPotFacingBetPriced.ts': {
    why: 'own',
    note: "'person' is the source of a bet record: his own, not the population's",
    uses: { "'person'": 1 },
  },
  'src/engine/HorseOmahaCheckedToBet.ts': {
    why: 'table',
    note: 'the response curve pools the person and Horse cells by their counts: one curve for everyone',
    uses: { "'|river|horse'": 1, "'|river|person'": 1, OmahaOpponentKind: 2 },
  },
  'src/engine/HorseOmahaFacingBetEv.ts': {
    why: 'table',
    note: 'botN counts the bottom of a range',
    uses: { "'horse'": 1, "'person'": 1, OmahaOpponentKind: 1, botN: 3 },
  },
  'src/engine/HorseOmahaFacingBetPeoplePrior.data.ts': { why: 'text', uses: { "'is_horse'": 2 } },
  'src/engine/HorseOmahaFacingBetValueShareMeasured.ts': {
    why: 'table',
    uses: { "'horse'": 1, "'person'": 1, OmahaOpponentKind: 3 },
  },
  'src/engine/HorseOmahaFlopBettorRead.ts': {
    why: 'table',
    uses: { "'horse'": 1, "'person'": 1, OmahaOpponentKind: 3 },
  },
  'src/engine/HorseOmahaFlopDefenceTree.ts': {
    why: 'table',
    uses: { "'horse'": 2, "'person'": 1, OmahaOpponentKind: 2 },
  },
  'src/engine/HorseOmahaFlopShown.ts': {
    why: 'record',
    note: "what calling a player's flop bets returned, filed apart for callers of each kind. Its reader flopShownCallRead has no caller in any decision (whatAFlopBetShowedIsKeptAndDelivered.law.test.ts); a caller must first add the two up",
    uses: { "'horse'": 3, "'horse_policy'": 1, "'person'": 3, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/HorseOmahaMultiwayDiscipline.ts': {
    why: 'table',
    uses: {
      "'flop|horse'": 1,
      "'flop|person'": 1,
      "'river|horse'": 1,
      "'river|person'": 1,
      "'turn|horse'": 1,
      "'turn|person'": 1,
      "'|person'": 1,
    },
  },
  'src/engine/HorseOmahaPreflopReraiseDefenceRule.ts': {
    why: 'table',
    uses: { "'person'": 1, OmahaOpponentKind: 3 },
  },
  'src/engine/HorseOmahaPricedMode.ts': {
    why: 'table',
    uses: { "'horse'": 5, "'person'": 6, OmahaOpponentKind: 6 },
  },
  'src/engine/HorseOmahaPricedRules.ts': {
    why: 'table',
    uses: { "'horse'": 3, "'person'": 2, OmahaOpponentKind: 2 },
  },
  'src/engine/HorseOmahaPricedSites.ts': {
    why: 'table',
    note: 'an option name',
    uses: { omahaPricedPriorsByOpponentKind: 1 },
  },
  'src/engine/HorseOmahaPricedWiring.ts': {
    why: 'table',
    note: 'an option name',
    uses: { omahaPricedPriorsByOpponentKind: 2 },
  },
  'src/engine/HorseOmahaReadByStreet.ts': {
    why: 'table',
    note: "one constant: the street shape of the envelope's own population, the same for every opponent",
    uses: { "'horse'": 1 },
  },
  'src/engine/HorseOmahaSmallBet.ts': { why: 'table', uses: { "'|person'": 1 } },
  'src/engine/HorseOmahaSmallBetConstants.ts': {
    why: 'table',
    uses: {
      "'plo4|river|horse'": 1,
      "'plo4|river|person'": 1,
      "'plo4|turn|horse'": 1,
      "'plo4|turn|person'": 1,
      "'plo5|river|horse'": 1,
      "'plo5|river|person'": 1,
      "'plo5|turn|horse'": 1,
      "'plo5|turn|person'": 1,
    },
  },
  'src/engine/HorseOmahaTurnLinePeoplePrior.data.ts': { why: 'text', uses: { "'is_horse'": 1 } },
  'src/engine/HorseOpponentExploit.ts': {
    why: 'origin',
    uses: { "'horse_policy'": 1, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/HorseOptionShadow.ts': {
    why: 'record',
    note: "the shadow stage stages an option first where a person sits; the acted decision is the release's either way",
    uses: { is_horse: 2 },
  },
  'src/engine/HorseOptionSwitch.ts': {
    why: 'text',
    note: 'why an option is locked OFF',
    uses: { omahaPricedPriorsByOpponentKind: 1 },
  },
  'src/engine/HorseQuickCheckFold.ts': {
    why: 'own',
    note: '500 Horses chosen by a hash of their own id who may check or fold at once in a tournament: think time only',
    uses: { 'one account id': 500 },
  },
  'src/engine/HorseSeatRoles.ts': {
    why: 'own',
    note: 'horseSeatRoles* are the blind positions a Horse reads from the posted blinds',
    uses: { horseSeatRolesComeFromThePostedBlinds: 2 },
  },
  'src/engine/HorseTournamentDueAddOns.ts': {
    why: 'account',
    uses: { club_id: 1, 'one account id': 1 },
  },
  'src/engine/HorseTournamentFutureHand.ts': {
    why: 'name',
    note: 'copied onto a simulated seat; nothing reads it',
    uses: { username: 1 },
  },
  'src/engine/HorseTrialHandReceipts.ts': {
    why: 'record',
    note: "the trial's one row per hand, written after the hand is saved: `ground` says whether a person was still in when the receipt's decision was accepted, and picks whose net the row sums. Only the trial report reads the table",
    uses: { "'horse'": 2, "'person'": 2, isHorse: 2 },
  },
  'src/engine/HorseTurnClockReceipt.ts': {
    why: 'record',
    uses: { "'horse_fallback'": 1, "'horse_policy'": 1, "'pre_action'": 3 },
  },
  'src/engine/holdemEmpiricalPriors.ts': {
    why: 'text',
    uses: { "'has_human'": 3, flopAndTurnHasHuman: 1, riverHasHuman: 1 },
  },
  'src/engine/horseDecision/completedHandActions.ts': {
    why: 'origin',
    uses: { "'horse_fallback'": 1, "'horse_policy'": 1, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/horseDecision/lane.ts': {
    why: 'own',
    note: "the format of the hand the dealt Horses' observers take",
    uses: { "'horse'": 1 },
  },
  'src/engine/horseDecision/observerReads.ts': {
    why: 'origin',
    uses: { "'horse_fallback'": 1, "'horse_policy'": 1, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/horseDecision/ownPublicHistory.ts': {
    why: 'origin',
    uses: { "'horse_fallback'": 1, "'horse_policy'": 1, "'player'": 1, "'pre_action'": 1 },
  },
  'src/engine/opponentHud/OpponentHudBackfillPlan.ts': {
    why: 'own',
    note: "the sync row's fixed id",
    uses: { 'one account id': 2 },
  },
  'src/observability/engineInstruments.ts': {
    why: 'record',
    uses: { "'horse'": 0, "'human'": 0, horseSeatUnactableTotal: 0 },
  },
  'src/services/FreeBuy.ts': { why: 'account', uses: { clubId: 0, club_id: 0 } },
  'src/services/HorseBehavior.ts': { why: 'seat', uses: { humanSeated: 0, humansWaiting: 0 } },
  'src/services/HorseDailyRollupFacts.ts': { why: 'record', uses: { isHorse: 0 } },
  'src/services/HorseDecisionRecords.ts': { why: 'record', uses: { isHorse: 0 } },
  'src/services/HorseHandReceipts.ts': { why: 'record', uses: { rosterHasHuman: 0 } },
  'src/services/HorseHandReview.ts': {
    why: 'record',
    uses: { HORSE_SEAT_TOUCH_ENABLED: 0, clubId: 0, isHorse: 0, touchHorseSeats: 0 },
  },
  'src/services/OpponentHudStore.ts': {
    why: 'own',
    note: 'wasHorse is whether the Horse consumer of the store was armed; the ids are its two fixed rows',
    uses: { 'one account id': 0, wasHorse: 0 },
  },
  'src/services/StableHand.ts': {
    why: 'seat',
    uses: { clubId: 0, humansWaiting: 0, isHorse: 0, 'one account id': 0 },
  },
  'src/services/TournamentBrainContext.ts': { why: 'account', uses: { club_id: 0 } },
  'src/services/cashTablePlayEligibility.ts': { why: 'account', uses: { club_id: 0 } },
  'src/services/financialPush.ts': { why: 'account', uses: { clubId: 0, club_id: 0 } },
  'src/services/horseAcceptedRoster/schema.ts': {
    why: 'record',
    uses: { "'horse'": 0, "'human'": 0 },
  },
  'src/services/horseDecisionJournal/keep.ts': {
    why: 'record',
    uses: { "'person'": 0, savedProfileHumanIds: 0, styleHasHuman: 0 },
  },
  'src/services/playerHud/PlayerHudFormatStore.ts': {
    why: 'account',
    uses: { 'one account id': 0 },
  },
  'src/services/supabase/arenaPlayerName.ts': {
    why: 'name',
    uses: { display_name: 0, username: 0 },
  },
  'src/services/supabase/bbj.ts': { why: 'account', uses: { clubId: 0, club_id: 0 } },
  'src/services/supabase/handFacts.ts': { why: 'record', uses: { clubId: 0, isHorse: 0 } },
  'src/services/supabase/handHistory.ts': {
    why: 'record',
    note: 'and tells the learners which hands had a person (styleHasHuman: see HorseMind)',
    uses: {
      clubId: 2,
      hasHuman: 1,
      has_human: 1,
      isHorse: 3,
      rosterHasHuman: 8,
      styleHasHuman: 1,
      username: 1,
    },
  },
  'src/services/supabase/rake.ts': { why: 'account', uses: { clubId: 0, club_id: 0 } },
  'src/services/supabase/seats.ts': { why: 'account', uses: { clubId: 0, club_id: 0 } },
  'src/services/supabase/tableAvatar.ts': { why: 'name', uses: { "'is_horse'": 0 } },
  'src/services/supabase/tables.ts': { why: 'seat', uses: { is_horse: 0 } },
  'src/services/supabase/wallets.ts': {
    why: 'seat',
    uses: { "'is_horse'": 0, clubId: 0, club_id: 0, horsePlayers: 0 },
  },
  'src/services/waitlistSeatPush.ts': {
    why: 'seat',
    uses: { "'is_horse'": 0, isHorse: 0, is_horse: 0 },
  },
  'src/tournament/midwayFreeBuyPolicy.ts': {
    why: 'account',
    uses: { club_id: 0, 'one account id': 0 },
  },
  'src/tournament/midwayStructurePolicy.ts': {
    why: 'account',
    uses: { club_id: 0, 'one account id': 0 },
  },
  'src/types.ts': {
    why: 'origin',
    note: "is_horse is the seat's field, for the table; BotDecision is a legacy type name of a decision",
    uses: {
      "'horse_fallback'": 0,
      "'horse_policy'": 0,
      "'pre_action'": 0,
      BotDecision: 0,
      is_horse: 0,
    },
  },
};
/**
 * STILL KEYED, NOT ALLOWED: a decision's input depends on who is a person here until the named option is on (each default
 * OFF, because the fix changes live play). The list may only get shorter: when an option is on for good its row goes, with
 * the code of the off side. `no live option`: only options that are OFF read it.
 */
export const STILL_KEYED: Readonly<
  Record<
    string,
    {
      readonly endsWith: string;
      readonly what: string;
      readonly uses: Readonly<Record<string, number>>;
    }
  >
> = {
  'src/engine/HorseMind.ts': {
    endsWith: 'opponentRaiseReferenceCountsEverySeat',
    what: 'the rate a raise rate is compared with counts only Horse seats of hands with a person',
    uses: { _legacyHumanRoster: 1, horseSeatsOf: 2, styleHasHuman: 4 },
  },
  'src/engine/HorseOmahaBetRead.ts': {
    endsWith: 'no live option',
    what: "the population a bet record is compared with counts only persons' bets, and a person is left out of his own comparison",
    uses: { "'horse_fallback'": 1, "'horse_policy'": 1, "'person'": 5, HORSE_ORIGINS: 2 },
  },
  'src/engine/HorseOpponentStyle.ts': {
    endsWith: 'opponentRaiseReferenceCountsEverySeat',
    what: 'the rate a raise rate is compared with counts only Horse seats of hands with a person',
    uses: { "'horse_policy'": 1, horseSeatsOf: 1 },
  },
  'src/engine/horseDecision/protocol.ts': {
    endsWith:
      'no option now: asking for every seat makes about ten times the database calls while the disk is short',
    what: 'the saved profile row is read at the deal only for seats a person plays; declares the two inputs',
    uses: { savedProfileHumanIds: 1, styleHasHuman: 1 },
  },
  'src/engine/horseDecision/savedProfilePresence.ts': {
    endsWith:
      'no option now: asking for every seat makes about ten times the database calls while the disk is short',
    what: 'the saved profile row is read at the deal only for seats a person plays',
    uses: { human: 7, humanIds: 4, savedProfileHumanIds: 4 },
  },
  'src/engine/horseDecision/styleEvidenceFloor.ts': {
    endsWith: 'opponentRaiseReferenceCountsEverySeat',
    what: 'the rate a raise rate is compared with counts only Horse seats of hands with a person',
    uses: { hasHuman: 2 },
  },
  'src/engine/horseDecision/workerRuntime.ts': {
    endsWith: 'opponentRaiseReferenceCountsEverySeat',
    what: 'the rate a raise rate is compared with counts only Horse seats of hands with a person; the third use writes the durable bet-record rows of hands with a person (read only by default-OFF windows)',
    uses: { hasHuman: 1, styleHasHuman: 3 },
  },
  'src/services/HorseEveryHandBoot.ts': {
    endsWith: 'opponentMemoryCountsEveryHand',
    what: 'the boot rebuild of the shared memories reads only hands a person was dealt into; loads exactly the hands the boot rebuild leaves out',
    uses: { "'has_human'": 1, HumanHandRow: 3 },
  },
  'src/services/HorseExploitHydrator.ts': {
    endsWith: 'opponentMemoryCountsEveryHand',
    what: 'the boot rebuild of the shared memories reads only hands a person was dealt into',
    uses: {
      "'has_human'": 3,
      HumanHandRow: 13,
      hasHuman: 2,
      has_human: 4,
      horseSeatsOf: 1,
      onHumanRows: 3,
    },
  },
};
