---
group: Over-Folding In PLO
options: [omahaFacingBetDefenceIsShownStrengthPriced]
guards: [theShownDefenceRanksWithinItsStraddle.law.test.ts, anOmahaShownDefenceIsFast.law.test.ts]
---

### omahaFacingBetDefenceIsShownStrengthPriced: the defended price ranked straddles on the wrong set and spread raise ranges evenly (PLO lead-17 worker defend-v2, 2026-12-10)

- Symptom: omahaFacingBetIsDefendedAtIndifference (one grade 2026-12-10, Evidence NOT MET) paid value bettors (simulated value-only PLO4 -22.9 +/- 6.7 bb/100), made more changed decisions wrong than right at showdown (74 fixed against 112 newly wrong) and raised river calls after the bettor's earlier check-raise from 18 to 33 of 44.
- Root cause 1 (verified on its own grade outputs): a straddling hand was ranked against every Horse hand that faced a wager, but the hands that straddle are already the stronger part, so 695 of 842 straddles were called (0.83; river 363 of 378) where the price-indifference frequency averaged 0.56.
- Root cause 2: a cell held one number (the share outside a value region) spread evenly over weaker holdings. People's shown river raises are 41% top-1% hands and only 10% in the weakest 45% (n 52, 14 players), against the cell's 0.405 spread evenly, so raises were credited with wins they do not have (changed raise nodes: 1 fixed, 7 newly wrong; valued n 13, -957 bb).
- Root cause 3: the river calls added after an earlier check-raise were river BETS priced on the pooled first-bet / fires-again cells: that line had no cell of its own.
- Fix (default OFF): HorseOmahaShownDefence.ts. Each-player-once strength histogram of people's shown wagers by street, line (first / again / bet after his own check-raise / raise / check-raise) and size with its jackknife covariance; exact per-bin price; band = error of the mean plus, on plain bets only, the spread between players; a bet after his earlier check-raise reads only its own size cell (no parent); a straddle is ranked within the measured row of straddling positions, so the defended share equals the indifference frequency. Every bettor priced alike (owner rule 8).
- Guards: theShownDefenceRanksWithinItsStraddle.law.test.ts (fails under seven mutations: rank ignores the row; parent cell for the check-raise bet line; a tie counted as a win; spread dropped from the band; a coin flip; a cell above the cap served; spread widening raise lines), anOmahaShownDefenceIsFast.law.test.ts.
