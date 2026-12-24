---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/ARaiseNobodyCanAnswerIsTheCall.law.test.ts,
    server/src/engine/ACallNobodyCanAnswerMovesNoChip.law.test.ts,
    server/src/engine/AFixedLimitMenuOffersWhatItExecutes.law.test.ts,
    server/src/engine/AnAllInPressCountsAsACall.law.test.ts,
  ]
---

### The menu offered a raise nobody could answer, and the record read the call as a raise (found and fixed 2026-12-22 by PLO lead-24 worker bugtrace25)

- Symptom: a Horse "re-shoves" over an all-in when every other player is already all in (hand 4dac23ef: a call of 14.35 recorded as all in for 17.88). In the hands with a person of Dec 4 to 22 a seat did it 754 times: Horses 645 (558 in No Limit tournaments), people 109.
- What it cost: no chips (the extra always came back). It misread play: of the 555 before the flop, all 555 carry PFR and 547 a 3-bet or 4-bet flag in `ca_hand_facts`; of 3,431 all-ins that were a call for less, 98 carry a 3-bet or 4-bet flag. The lifetime profile and the Horses' own read of a player count the same action as a raise (its street total is over the bet).
- A second effect, same place: a big blind all in for less left the bet level at the full blind, so the last seat was priced for chips it could not lose (fcd0a0e5: 25 shown, 3 owed; b2c47088, a person). Two decisions in those hands, no fold.
- Why: `HandController.getAvailableActions` had the right test, "a raise needs someone to answer it", but only for fixed limit (2026-11-15), and `performBettingAction` accepted the wager. The bet level (`currentBet`) is raised to the full blind when the blinds are posted, which is right while anyone behind can still bet, and nothing brought it down once nobody could.
- How it got there: the fixed-limit fix pinned "no-limit and pot-limit are unchanged" to keep its own change small, and no statistic was read against it.
- The fix: one test (`noOpponentCanRespond`) for every structure. No-limit and pot-limit do not offer raise or all in there (all in stays when the stack does not cover the call); one that arrives anyway runs as the call; the bet level comes down to the deepest live bet before the turn is offered. All-in-or-fold keeps its one wager and fixed limit its own pinned execution.
- The second copy of the menu: `server/src/engine/multiway/JointStreetBetting.ts` repeats the controller's menu for simulated streets and had the same fixed-limit-only test. It follows the controller now; its replica law compares the two on every dealt decision.
- Recorded corpora: four test files replay decisions on spots the controller dealt before this day, against recorded digests. They hold this one rule out (`menuBeforeNobodyCanAnswer.test-support.ts`), so every recorded byte stands.
- Horse decisions: this does change some. Every such spot of a Horse in the hands with a person of Dec 16 to 22 (2,391 decisions, 3 seeds each, the replay tool with per-Horse memory and the live switches) was replayed with the old menu and with the new one. Every raise and all-in became a call or a fold. Playing on or folding changed in 1.16% of the draws; two draws of the same decision under the old menu differ in 1.00%, so nearly all of it is the brain's own mix. Played on: 3,048 of 7,173 draws before, 3,057 after. Two decisions flip on all three seeds, and both show the false raise misrouting the answer: 31a2dff0 (tournament, AQs, a call of 16 big blinds) reached the rule that prices an all-in call only with the new menu (all in before, fold after), and 85a24df5 (PLO5 river) was a raise that a later rule turned into a fold and is now the priced call. A menu rule belongs to the table, not to a Horse, so it has no option switch.
- Guard: `server/src/engine/ARaiseNobodyCanAnswerIsTheCall.law.test.ts` deals the shape of hand fcd0a0e5 and of an over-shove in four games, and runs 1,500 random hands of every variant with the all-in press.
- Guard for the chips (engine27, 2026-12-23): `ACallNobodyCanAnswerMovesNoChip.law.test.ts` plays 2,000 hands of four games twice, same deck and same presses, by the controller with and without the rule. All 2,000 end with the same stacks and the same rake; 860 seats met the rule and 298 hands are recorded otherwise.
- Gap (open): stored results rows and profiles keep the old flags. Nothing rewrites them.
- Gap (open): the pot-limit maximum still counts a short blind as the full blind while somebody can answer. That is the usual house rule; not changed here.
