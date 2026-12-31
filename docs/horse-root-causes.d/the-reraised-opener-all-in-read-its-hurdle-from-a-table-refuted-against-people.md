---
group: Hold'em
options:
  [
    holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables,
    holdemTournamentReraisedOpenerAllInIsRobustlyPriced,
  ]
guards:
  [
    aHoldemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables (lane job ownline31, 2026-12-26): an option passed its grade and could not act, because one hurdle came from a pooled table and one format was priced too high

- Symptom: `holdemTournamentReraisedOpenerAllInIsRobustlyPriced` was graded on 2026-12-26, Evidence MET on its bars, and the switch tool refuses it `on` and `on_shadow` (`TABLE_REFUTED_AGAINST_PEOPLE`). Read by format after the grade, its all in was priced 0.603 +/- 0.400 bb too high in satellite events (n 349; the price bar's own line there is -0.512) while the pooled price bar passed (+0.044 +/- 0.204).
- Why and how:
  1. The option was built on 2026-12-22 with its own Horse-only table for the ranges, the answers and the realisation, and borrowed one number from the family's older table: the measured value of the engine's own non-all-in 4-bet line, read through `reraisedOpenerFourBetLine` from `HorseHoldemTournamentReraisedOpener.data.ts`. That table is fitted on Horses and people together. On 2026-12-25 the lane tested every pooled table against people; this one was refuted for WHO RE-RAISES (people's shown re-raises are far wider). The 4-bet line inside it was tested apart and could not be told (13 and 9 rows with a person, where 40 are needed), so no separate part could be declared and every reader of the file is held, this option included. A hurdle that can only remove an all in was enough to block the whole option.
  2. The bars had one price bar for every event. Satellites are a seventh of the option's nodes and price differently (a seat is worth the same whatever the stack), and bounty events price the other way (the all in was 1.33 +/- 0.34 bb too LOW there). Pooled, the errors cancelled, the very thing the option's own bars had said a price must not rest on.
  3. The grade's replay driver never supplied the knockout head option's pool figure, so that option was on and inert in the grade. A second replay with the figure supplied showed the two options never meet (0 of 2,979 bounty-event nodes), but nothing in the grade had tested it.
- Fix: a new default-OFF option, the predecessor's node, prices and rule, with (a) the 4-bet-line hurdle read from a Horse-only table of its own, fitted by a repository script on its own pull, so the option prices on no pooled table; (b) a price only where the event SAYS it is not a satellite and its field is readable. The first build asked only that the event not say "satellite"; the job's development replay showed 6 of 6 sampled satellite nodes priced, because a satellite recorded before its entry closed carries a stage without that field, and the live engine's defaults for a missing context are satellite false and players left 0. The rule now needs the positive statement, and the law builds the unread stage with its real producer. The predecessor's graded files are not edited.
- What the fix does not do, said plainly: a Horse-only hurdle is not evidence against people. It clears the table-level block; the evidence has to come from the grade.
- Guard: the law test fails on the predecessor's code path in each of the three ways (it reads the pooled line, it prices a satellite, it prices an unread event) and checks the module imports no refuted table. The bars (lane record `ownline31/BARS.md`, hashed before any code) JUDGE a bar on hands with a person dealt in, the price apart in bounty and non-bounty events and by format, and a pair bar with the knockout option on a replay that supplies its head.
- Result: not graded yet (hands from the first Chicago midnight after the pin).
- Gap (open): people's re-raising ranges are still not measured apart; the 4-bet line against people is re-tested on counts from 2027-02-05 (lane record `rr31/DEFS-B2.md`); three-handed Spins are too few to judge in one window; the price outside bounty events read 0.29 bb too high on the predecessor's window with satellites taken out, inside its error, and the new bars judge it.
