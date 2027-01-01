/**
 * LAW: on, holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent decides alike in all 27 joint states of the three
 * older options (part 3 of 4). Split from aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.law.test.ts on
 * 2026-12-30, assertions unchanged: that file is measured alone in one worker (src/testing/timingLaws.ts).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { everyJointStateDecidesAlike } from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.jointStates.test-support.js';

everyJointStateDecidesAlike(2);
