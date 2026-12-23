---
group: Process Defects Found On The Way
options:
  [
    holdemTurnBluffIsPricedOnPeople,
    holdemRiverBluffIsPricedOnPeople,
    omahaRiverBluffIsPricedOnPeopleFolds,
  ]
kind: process
guards:
  [
    tests/unit/theGuardReplayNeverPrintsAZeroItCannotReproduce.test.ts,
    server/src/benchmark/ReplayLiveDecisionInputs.law.test.ts,
  ]
---

### The option guard compared rules that were read with decisions that were changed (found and fixed 2026-12-22 by PLO lead-24 worker checkgap24)

- Symptom: with the replay's inputs repaired, the guard's self-check passed and the verdict was still NOT JUDGEABLE. For `holdemTurnBluffIsPricedOnPeople` (Dec 20 to 22) the reconcile step set 163 replay hands against 37 live ones.
- Why and how: a live hand keeps a receipt of a decision the option CHANGED (`handOptionReceiptsOf`). The replay side counted every hand where one of the option's acted counters fired, and those include "priced, below the check" and "no edge", which change nothing. On the receipt that means a change, the replay held 54 hands and 36 of the 37 live ones.
- Fix: the memory-on replay writes, per seed, the same receipt texts through the live worker's own two functions, and the guard compares those. A receipt that changed nothing (check to check, call to call, fold to fold) counts on neither side; a bet that stays a bet is a size change and counts on both.
- The gate is not looser. The live hands have their own floor: at least 80% of the live hands an option changed must be reproduced with the same action. An option whose changes the live writer does not record (the replay lists the ones it does, `handReceiptOptions`) is UNKNOWN wherever its rule was read, never a match by silence. An older output without the texts is UNKNOWN. A Hold'em replay without the solver store or the charts is refused before any of this.
- Shown on real hands: the same 12,172 No Limit cash decisions (Dec 20 to 22) replayed for that option without the store and the charts are still refused, by name and by the self-check (No Limit turn +2.9% +/- 0.7; with them +0.6% +/- 0.6). The receipt check alone does not see it: it read the same 42 live and 45 replayed hands both ways, so the self-check stays the gate for the inputs.
- Before and after on every option that is ON (78; 16,398 hands with a person, 76,594 decisions, Dec 14 to 22). 52 had their rule read in the replay. Run on each option's own job, 2 were judged before and still are (`omahaCheapCallEquityIsNodeKeyed`, `omahaRiverBluffIsPricedOnPeopleFolds`) and 4 become judged: `omahaFlopFacingBetEquityIsPeoplePriced` (29 of 29 live hands reproduced), `omahaFacingBetPriorIsPeopleMeasured` (41 of 43), `omahaTurnFacingBetPriorIsLineSplit` (2 of 2) and `holdemRiverFacingBetPriorIsPeopleMeasured` (9 of 10). The other 46 stay NOT JUDGEABLE. None becomes a rollback flag: `omahaFacingBetPriorIsPeopleMeasured` changed 40 decisions against people, -13.2 +/- 17.9 bb each; the other three changed 5 or fewer.
- Limit: an option's own job holds only decisions where its rule was read in the replay, so a live change the replay never read is listed (`live_receipt_hands_not_in_the_job`) and not counted. Against every decision of the window, `holdemRiverFacingBetPriorIsPeopleMeasured` reproduces 9 of 11 live hands and `omahaFacingBetPriorIsPeopleMeasured` fails the wider self-check on the PLO turn (+2.7%): read those two verdicts with care.
- Gap (open): an option that writes no per-hand receipt cannot be judged by a replay. 33 of the 52 options that acted are in this state, `omahaFacingBetEv` and `omahaCardImpact` among them; the guard now says so by name.
- Gap (open): where the Horse's own bet is drawn at random before the option looks, the live hand may hold no receipt because the draw already bet. `holdemTurnBluffIsPricedOnPeople`: 60 of 62 live hands reproduced, and still 28 disagreements against 17 allowed; from Dec 20, in 15 of the 17 replay-only hands the live Horse made the same bet. Counting those hands as agreement is a further change of the gate and was not made.
- Guard: the scorer's self-test covers each of these; the unit test above runs it.
