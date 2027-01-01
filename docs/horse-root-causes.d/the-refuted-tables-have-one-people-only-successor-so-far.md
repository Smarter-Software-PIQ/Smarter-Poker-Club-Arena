---
group: Process Defects Found On The Way
options: [horsePreflopIsPricedNeverRolled]
kind: process
guards: [tests/unit/holdemTournamentPeopleOpenAnswerFit.test.ts]
---

### The refuted tables have one new people-only successor so far (pooled42, 2026-12-25)

- Symptom: a table refuted against people holds its options at watch-only and gives them nothing to read instead.
- Why and how: the pooled fits had more rows than people's play alone, and a cell needs people, not answers: one player gave 77% to 93% of people's PLO5 answers. So the method was written and hashed first (nobody over a fifth of a cell, 60 answers by 12 people, a broader people cell where one is thin, never a Horse's), with a held-out bar: on people's answers from Dec 8 on, a squared error at least 0.010 and two standard errors lower than the current table's.
- Built: the answers to an open in Hold'em tournaments, `HorseHoldemTournamentPeopleOpenAnswers.json` (8,646 answers by 91 people). Held out, 3,839 answers by 55 people: 0.031 +/- 0.008 lower. The big blind folds 0.46 where the pooled table says 0.68. No option reads it.
- Already there: people's heads-up answers to a turn bet in PLO4 are in the live `HorseOmahaPeopleFoldTables.json` (fitted Nov 19 to 26). On 444 later answers by 31 people it is 0.051 +/- 0.008 better than `HorseOmahaFacingBetRangeTables.json`, so a second table was not made.
- Not built, the bar was not met: PLO4 answers to an open (+0.028 +/- 0.029, 734 answers by 27 people) and the value of a PLO4 river check against a person (+0.022 +/- 0.014, 127 checks by 23 people). Hold'em cash preflop ranges are the owner's and were not fitted.
- Fix: the table, its fit script and its refit entry; the refuted records name the successors.
- Guard: the unit test holds the cap, the gates, the clock's answers left out and that a Horse's answer changes no cell.
- Gap (open): an option has to read the table. That is a new option with its own bars: the tournament part of `horsePreflopIsPricedNeverRolled` asks for the fold to an open only, and its 3-bet and 4-bet answers are still refuted.
