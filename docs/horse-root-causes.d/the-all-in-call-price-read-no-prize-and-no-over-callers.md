---
group: NLH Tournament Short Stacks (shortcalls24, 2026-12-21)
options: [holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls, holdemTournamentAllInCallIsPriced]
guards:
  [
    server/src/engine/aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls.law.test.ts,
    server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
    tests/unit/horseTournamentPrizeByDecision.test.ts,
  ]
---

### The all-in call price was ON, and read neither the prize nor the players behind where it lost (shortcalls24, 2026-12-21)

Found 2026-12-21 by the independent check of the open-jam option (lane `shortverify24`), traced by PLO lead-24 worker shortcalls24.

- Symptom: with `holdemTournamentAllInCallIsPriced` ON since Nov 22, Horses at 15 bb or less who cold-called an all in within 5% of the field of the money or on the bubble lost -13.6 +/- 2.2 hundredths of a percent of the prizes paid per call (n 1,134; -9.1 +/- 2.2 after the real cost of waiting; hands of Dec 4-21).
- Why and how: three missing inputs, one of them a whole spot. (1) `holdemAllInCallReference` returns at once when the answer came from `chart_bb_defend`: a lone first-in all in, 807 of those 1,134 calls, is answered by the solved chip table of the FIRST caller, which knows no prize and nobody behind. The option's name, its receipts and its "priced" verdict said the spot was covered; its code stood aside there by design ("exact chart answers stay intact"). (2) Where it does price, the pay jump is read only within 1.15 times the places paid, never in a knockout event, and against the field's largest stack with a free fold. (3) It prices one over-caller at half his solved range. Measured, a called first-in all in is called again by 8 to 33% of each player behind at 3 to 10 bb to add and by 56 to 88% under 3 bb, so with three or more behind a Horse's call was over-called 58% of the time and lost even in chips (-0.34 +/- 0.37 bb near the money, -0.59 +/- 0.15 at the calls in the money the new price folds).
- How it hid: the option was graded in chips on a league with a chip objective, its receipts count decisions priced and not the ones it left alone, and no read valued live decisions in prize money by kind and stage. The first measurement (lane `shortstack24`) dropped pots with two or more callers, which is exactly where the loss is, and called these calls fine.
- Fix: `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` (default OFF, graded once): call and fold valued in prize money over the whole field without clocks, over-callers at their measured rates, side pots, the pot fought out without the Horse when it folds, the measured cost of waiting on both sides. The chart's spot is priced like every other.
- Guard: the option's law, describe "the all-in call price reads every input it needs": the lone first-in all in, the re-jam and the all in with callers must all be priced, and each input (places paid, ladder, stacks elsewhere, players behind, cover, size, forced bets) must move the price; the answer is one function of the state; the weekly read `scripts/ops/horse-tournament-prize-by-decision.mjs` values every live all-in decision near the money by kind, stage and depth and exits 11 on a leak, whatever option claims the spot.
- Gap (open): the measured rates behind are those of today's Horses. With the option on fewer will over-call; on seen hands, over-calls 40% rarer would revert 7% of its folds. The weekly drift read covers the table (`holdem-tournament-all-in-answers`).
- Gap (open): a knockout event where the Horse covers the all in is left to the bounty options; satellites to their own option; calls after the Horse's own raise to the re-raise options; Omaha has no cell of 100 decisions that clears 2 standard errors.
- Measurement defects caught on the way (lane tooling, not engine): a recorded call's amount is the chips ADDED, not the street total (blinds who had called were read as still behind); the big blind's ante was given back to it on a lost heads-up all in, which made closing calls look fine.
