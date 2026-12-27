---
group: NLH Tournament Short Stacks (shortcalls24, 2026-12-21)
options:
  [
    holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses,
    holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls,
  ]
guards:
  [
    server/src/engine/aHoldemTournamentAllInCallFoldHoldsForPeopleAndForHorses.law.test.ts,
    tests/unit/holdemTournamentAllInTwoPopulationsFit.test.ts,
  ]
---

### The all-in call price could never act, because its tables pooled people and Horses (people27, 2026-12-26)

- Symptom: `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` was booked for its grade on Dec 29 and could not have been switched on by a pass: check 11f of the switch tool refuses both tables it reads. The owner had been told it would bring a fix near the money.
- Why and how: "one table for every player" was read as "no identity". The answers to an all in are 99.7% Horses' and the all-in ranges about 95%. People answer a cheap all in far less often (under 3 big blinds to add 0.43 +/- 0.04 against 0.97) and re-jam far wider (A9o has 0.51 against people's shown re-jams at 10 big blinds or less, 0.32 against the stored cell). The refusal was found after the bars were hashed and the grade booked, because the check ran at the switch and not at the booking.
- Why not a people table for everybody: nearly every opponent is a Horse. The people's re-jam cell read for all is worth +2.04 +/- 0.29 big blinds a changed decision against people and -0.87 +/- 0.04 against Horses (jamrole36).
- Fix: `holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses` (default OFF): the same price read twice, on each population's own tables, and a fold only where both say fold. One rule for every opponent; nobody's identity is read. The two mixed pots (one population's all in, the other's players behind) must say fold too. On every seen spot of Dec 6 to 21 it keeps 2,990 folds worth +12.0 +/- 1.4 hundredths of a percent of the prizes each, near the money 659 worth +18.2 +/- 3.5; the folds it gives up were worth +3.6 +/- 2.2. Development figures, partly in sample, never a grade.
- Fixed with it: with the knockout option on (since 2026-12-24) the predecessor left every bounty event unpriced, also where every all in covers the Horse and no head can be won (found by lane bubble27). The successor prices those.
- Guard: the option's law (no cell of one population is read for the other; every change carries both verdicts); the fit's test (a Horse's answer moves no cell of the people's table; an answer the clock made is none).
- Gap (open): the people side is a model of people's measured play. About two changed decisions a day have a person in them, too few to prove it on their hands.
- Caught by independent review before any grade: the first sizes came from a hand file that keeps only hands with two raises or all ins, so a first-in all in that was simply called was missing; they read a third too high. A thin cell of people's answers fell back to a mean of other roles and sizes and said people go on 0.35 of the time under 3 big blinds where they do 0.43; people's answers are one model now, judged on people left out.
- Found on the way: the re-shove answers' export carries no action origin, so the clock's folds for absent people were read as answers in that table's refutation (corrected there); the satellite all-in prices read the refuted over-call share through a shared function and their options were not named (named now).
