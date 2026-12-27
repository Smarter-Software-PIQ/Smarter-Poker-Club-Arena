---
group: Opponent Memory And Identity
options:
  [horseRiverNoBlockerBet, opponentMemoryCountsEveryHand, opponentRaiseReferenceCountsEverySeat]
guards: [noDecisionReadsWhoIsAPerson.law.test.ts]
---

### Decisions asked who is a person outside the files the law read (identity44, 2026-12-25)

Owner rule 8: whether an opponent is a person or a Horse never selects a strategy.

- Symptom: `horseRiverNoBlockerBet` chose its price by the opponent's `is_horse` for five weeks and no law failed. The law of that rule read files named `HorseOmaha*.ts` and counted one function in `HorseLogic.ts`. A search of every module a decision can reach (825 files) then found three uses that are LIVE and sixteen options that are OFF.
- Live 1, the liveness fallback: a PLO4 or PLO5 cash seat with no policy answer prices the call before folding, but only when the bettor is a person. Against a Horse it folds the same hand. 0 fallbacks in about 6.4 million decisions of Dec 17 to 25.
- Live 2, the raise reference: the rate a player's raise rate is compared with counted only Horse seats, in hands with a person. 11 of 2,501,698 decisions of Dec 22 to 24 used the read, 2 changed action.
- Live 3, the saved profile: the read of a player's saved row at the deal was made only for the seats a person plays, so a person was met with a fresher record than a Horse.
- Known before and still open: the boot rebuild reads only hands with a person (`opponentMemoryCountsEveryHand`, OFF, booked).
- Checked and clean: 17,127 decisions (Hold'em, PLO4, PLO5, PLO6, cash, Lightning, bomb pots and tournaments, every street) under the live options with every opponent marked a person and then a Horse: 0 actions and 0 amounts differ.
- Why: each use had a local reason, "measured on people", and turned it into "applied only to people". The rule says the opposite: measure on people, apply to everyone. The first law fixed the files where that had been seen, by name.
- Fix, options that are OFF: `omahaOpponentKindOf` is gone. `omahaPeopleReferenceFor(userId)` takes no game state and names people's table for every opponent; the small bet, multiway checked-to, flop fold share, raise branch, fold model, facing-bet equity, preflop re-raise and priced families read it or no label at all. Those options stay locked OFF: none was graded since.
- Fix, live 1: the fallback prices every bettor the same, in place and with no option: it had not fired once in 6.4 million decisions (lead ruling, 2026-12-25). Live 2 changes play and has its own option, default OFF: `opponentRaiseReferenceCountsEverySeat`. Live 3 stays on the list for now: asking for every seat makes about ten times the database calls while the database disk is short.
- Guard: `noDecisionReadsWhoIsAPerson.law.test.ts`. It follows the imports from the decision entry points, finds every name, string and stand-in that says who is a person (origins of actions, account name, age, club, single account ids), and fails on any that is not on a reviewed list with a reason. It also checks what the table hands a decision, and decides recorded spots with the labels swapped. On the code before the fix 12 of its 27 tests fail.
- Gap (open): the reviewed list holds the places still keyed until their fix is on; the list may only get shorter. The people's population of the Omaha bet record is still people only; only OFF options read it.
