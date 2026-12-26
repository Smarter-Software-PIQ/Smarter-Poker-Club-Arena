---
group: Omaha
options: [omahaPreflopJamFacingReraiseIsPriced, omahaReraisedCallVsRaisePriced]
guards: [anOmahaReraisePriceIsFast.law.test.ts, anOmahaReraisePriceIsUnchangedOnIds.law.test.ts]
---

### Two prices facing a re-raise could never have been staged (lane sweepC, 2026-12-25)

- Symptom: preparing the grade of omahaPreflopJamFacingReraiseIsPriced and omahaReraisedCallVsRaisePriced showed both over the 10 ms p95 bar (112 and 33 ms). The first was over the live shadow breaker's 50 ms on 6 of 7 applicable states: a grade it passed could not have been followed by a watch-only stage.
- Why and how: both were registered on 2026-11-19 and 2026-11-20, before an option had to prove its cost (2026-11-26), so the cost gate grandfathered them: the generated table showed the figures and nothing asked for the fix. The time went to rejection sampling on Card objects (a card array, a preflop score and a reservoir search per drawn hand, most of them rejected), and the three-way price sampled its aces part and kings part again at each of three raise levels, with the same seed, test and sample count, so it bought the same number three times.
- Fix: the two samplers have card-id twins (omahaReraisedEquityOfDraws, omahaReraisedEquityAgainstDraws) with the same generator, seed, deck order, draws and showdowns, ranking each distinct raw score once a run; one decision samples each part of the measured range once. 133 to 7.4, 43 to 2.9 and 51 to 4.8 ms a price. No number changes, no option is switched.
- Guard: a law compares every sample and score with the Card samplers and the measured range equity with the frozen old code; a relative-cost law names both options and fails if either price goes back to the old cost. The registry of cost laws is frozen and an amendment may not carry one (aNewOptionDeclaresItselfInItsOwnFile), so both options stay in the grandfathered set and the law stands on its own.
- Also found: the jam option's authority file said its declared evaluation was never run. It ran on 2026-11-19 at 10:21 PM Central and failed on C5; the file now says so.
- Gap (open): the three-way price sits at the p95 bar (10 to 13 ms of processor time on recorded holdings, measured under load), not well under it; what is left is ranking the rejected hands of a narrow range. Other grandfathered options over the bar are listed in docs/ops/horse-option-cost.md and keep no cost law until they are taken up.
