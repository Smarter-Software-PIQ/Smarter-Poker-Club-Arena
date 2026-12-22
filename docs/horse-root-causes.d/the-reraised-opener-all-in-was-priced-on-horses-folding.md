---
group: Hold'em
options:
  [
    holdemTournamentReraisedOpenerAllInIsRobustlyPriced,
    holdemTournamentReraisedOpenerIsPricedByHandClass,
  ]
guards:
  [
    aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### holdemTournamentReraisedOpenerAllInIsRobustlyPriced (lane reraise25, 2026-12-22): four builds failed on the price of a flat call, while the price of the all in rested on Horses folding

- Symptom: `holdemTournamentReraisedOpenerIsPricedByHandClass` (#13844) was graded once on Dec 21 hands: NOT MET on B4 alone (played calls -0.491 +/- 0.474 bb against the price, n 1,819, limit 1 SE). It was the family's fourth build to fail a grade.
- Why and how:
  1. The call bar measured noise. A played call swings about 20 bb, so a day gives a standard error near 0.47 bb, and a two-sided 1 SE limit fails a right price 31.7% of the time. Over eight held-out days (Dec 14 - Dec 21) the same price reads -0.004 +/- 0.195 bb (n 11,773; run-out luck removed +0.121 +/- 0.171).
  2. The call price is right only on average. Out of position at stack-to-pot under 1.5 it is 0.753 +/- 0.201 bb too high (n 3,015), against a big-blind re-raiser 1.03 +/- 0.36 too low (n 3,022): cells of position and stack-to-pot alone do not carry who re-raised.
  3. The hole no bar looked at: the all in was priced on the re-raiser's fold as measured on Horses (37%). People who had re-raised and met a 4-bet folded 10 of 172 (public actions, Oct 15 - Dec 21). Nothing in a grade that is 97% Horse against Horse could show it. If he never folds, that price's fold-to-all-in changes lose 2.26 +/- 0.12 bb each (n 4,344).
- Fix: a new default-OFF option with the all-in 4-bet as its only move, made only where it beats folding and calling at the worse of the two measured answers; flat calls and folds are left alone. The Horses' answer is fitted per hand class and price (the old depth cells read 0.284 where 0.176 folded at 15-25 bb with the Horse's weaker hands). Tables refitted on hands where both players are Horses: earlier fits of the family had used the stored cards of the few people in them.
- Guard: the law test holds the rule at every hand class and node and counts the all ins that only a folding re-raiser would pay for (they must be refused); the grade must pass with the re-raiser never folding.
- Result: not graded yet (hands from 2026-12-23 00:00 Chicago).
- Gap (open): people's re-raising ranges are not measured apart; handed all ins that lose at both answers (112 in eight days) are left alone, because replacing only them would let the seed into the answer; the call price by cell is still unfixed and nothing may be built on it.
