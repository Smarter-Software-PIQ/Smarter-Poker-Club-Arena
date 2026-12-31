---
group: Hold'em tournaments, decision record (huopen3, 2026-12-28)
options:
  [
    holdemTournamentReraisedOpenerAllInIsRobustlyPriced,
    holdemTournamentShortStackReshoveIsPricedWithOverCalls,
    holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls,
    holdemCashPreflopAllInCallIsPriced,
    horseBetsWhenEveryOpponentIsSatOut,
    horseAllInOrFoldJamsWhenEveryOpponentIsSatOut,
  ]
guards:
  [
    server/src/engine/aLateAnswerKeepsTheWholeDecision.law.test.ts,
    server/src/engine/everyPreflopOptionPassesTheRouteGates.law.test.ts,
    tests/an-option-the-live-client-refuses-gets-no-row.law.test.ts,
  ]
---

### An option that answered after the decision was complete lost or contradicted the decision's record (repaired 2026-12-28 by PLO/NLH lane worker huopen3; every one of these options was OFF)

- Symptom: none in play. Found on 2026-12-28 by everyPreflopOptionPassesTheRouteGates.law.test.ts, before any of them was switched on: with the option on, its changed decisions are refused by the live client, and a refused decision checks or folds the seat.
- Measured on the code before the repair (typed spots, the option on): holdemTournamentReraisedOpenerAllInIsRobustlyPriced and holdemTournamentShortStackReshoveIsPricedWithOverCalls, 4 of 4 changed decisions each refused as `attribution_missing`; horseBetsWhenEveryOpponentIsSatOut and horseAllInOrFoldJamsWhenEveryOpponentIsSatOut, 2 of 2 each refused as `policy_graph`; holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls, 4 of 4 and holdemCashPreflopAllInCallIsPriced, 3 of 3, returned an action and a think time and nothing else.
- Cause: the policy graph seals a decision's record (its steps, its final action, the route its reference came from) inside `HorseLogic.decide`. These options run after that. Some returned a new bare `{ action, amount }`, which throws the record away; the two sat-out options copied the record and changed the action, so the record's final action no longer matched. The live client binds both.
- Why it got through: each option's own law reads the action `HorseLogic.decide` returns, never the record; the flag-off check replays with the option off; no test asked the live client's checks what they say with an option on.
- Fix: `HorseLateAnswer.handBackLateAnswer` is the one way back. Everything the decision carried stays, the action changes, and the change is written as a row of `lateAnswers` (option, before, after). The graph is not rewritten. The live client (`horseDecision/lateAnswer.ts`) checks the rows: a known option, one that may be on, a chain that ends at the returned action, a legal action. It then hands the decision as it stood before the first row to the receipt checks, whose code did not change. The rows are kept in the accepted witness, and the decision record names the option as what decided.
- Not repaired: six options of the same shape that failed their tests and leave in two steps (holdemTournamentOpenerFacingReraiseIsPriced and its EveryAnswer successor, holdemTournamentReraisedOpenerIsPricedBySize and ByHandClass, holdemTournamentShortStackReshoveIsPriced and its EveryAnswer successor). BySize and ByHandClass were retired on 2026-12-28; the other four stay on knownRefused, and the switch tool gives them no row, until theirs.
- Second fault, same cause, found by the independent reader gate3 on 2026-12-28 before any option was on: a phase receipt finalized before the late answer still said "selected, check" after a late bet. The table compares that receipt with what was played, would have called the bet a coercion and withdrawn the phase until the next restart; where the phase's authority had lapsed it would have put the check back. Only horseBetsWhenEveryOpponentIsSatOut meets it (the others act before the flop or at All-In-Or-Fold tables), so it stayed on the switch tool's refused list. Fix: after the last live check and before the execution witness, `phaseReceiptsFollowLateAnswer` does for a late answer what the owner wager rules already do for theirs, and also for the postflop certificate, the tournament guard and the corrective policy: superseded, not applied, final action the late one. The option comes off the list; its other bars stay.
- HARDENING. The law runs every option on the list through both live checks on real changed decisions, compares everything the decision carried with the same decision without the option, and plants an unknown option, an option that is off, a broken chain, an illegal action, a wrong shape and an unwritten change; each is refused by its own name. The grid law runs every declared preflop option through the same checks. The switch tool refuses an option that is on the lists. The law also plants a selected receipt of every kind under a late bet: left alone all would be withdrawn, after the step none, and a lapsed authority does not undo the bet.
- A PART OF A CHIP (gate3, 2026-12-28, 46,519 random late actions against the real hand controller; closed the same day by huopen3): a late wager with a part of the smallest chip (300.5 in a tournament) was accepted by the live check and refused by the controller, 321 times; every other accepted action was taken. The table rounds a Horse's wager first, so no hand was hurt, and only the sat-out bet can name a size. It is now refused by its own name, `late_answer_part_chip` (`server/src/engine/horseDecision/lateAnswer.ts`); the law plants three such sizes and one whole one.
