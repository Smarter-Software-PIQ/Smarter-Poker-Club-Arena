---
group: Over-Folding In PLO
options: [omahaBetRaiseReplyReadsRateAtBetSize]
guards:
  [aRaisedBetFoldReadsTheRateAtTheBetsOwnSize.law.test.ts, aBetRaiseReplyAtSizeIsFast.law.test.ts]
---

### omahaBetRaiseReplyReadsRateAtBetSize (lead-25 smallbet27, 2026-12-23): the raise rate was read behind a size step and a weight fitted on Horses

- Symptom: on December 22 at 10:48 PM Central (hand 102e3069, PLO4 cash) a Horse bet 4 into exactly 10 on the flop, was raised to 17.5 and folded. The owner's report the next day: new PLO players win too fast. `omahaSmallBetRaiseReplyReadsRaiseRate`, merged the day before for this shape of hand (OFF), would not have looked at it.
- Why, first defect (the step): that option read one size cell of the decision HUD, bets under 40% of the pot, and its node ended where the cell ends. A bet of exactly 40% falls in the next cell. The cells are a storage choice; the raise rate does not step there. The frequent raiser raised flop bets of .38-.40 18% of the time, .40-.42 16%, .42-.46 19% (n 178 to 262 a bin). Of the Horses' heads-up flop first wagers under 42% of the pot on the same hands, 273 of 1,810 lie from 40% up.
- Why, second defect (the weight): the record was shrunk with the statistic's stored weight, 254 to 400 faced bets. `fitHudPriors` fits it over every stored profile, about 1,000 Horses to 40 to 70 people a game; Horses play one policy and hardly differ, so the fit says a record means little. People differ far more. Fitted on people the weight is 30 on the flop (95% 16-70, 114 people), and the same without the largest record.
- Why, third defect (found while building): the first option re-priced any fold once the record stood above the population, however little. On the flop the price often calls at the population rate already, where the rules fold for another reason, so a raiser above it by luck turned folds into calls: 31 of 972 folds to Horse raisers (flop and turn) on four recorded days with the lighter weight. Now the price at his rate, less what the same price finds at the population rate, must beat the margin: 4 of 972.
- A defect of the first option's grade, for the next grader: it valued a person's fold by dealing his shown cards onto the judged board. Cards that made a set on one board are weak on another; the Horse control read +19 bb a fold too high. Shown hands are now moved by strength (control flop +3.4, turn +0.9).
- Fix: one option at the same step, default OFF, which takes the first one's place when on, on the FLOP only. The rate is read at the bet's own size: a straight line between the small cell and the middle cell, placed at the cells' mean bets, the population rate blended the same way. The weight is 30, the same for every raiser, with no label.
- The turn is out: built and measured first, a turn fold it changed was worth -8.2 +/- 2.7 bb on development hands (n 44). There the option stands down and returns the decision given, and a law fails if a turn decision ever changes. The first option (OFF) reads -7.7 on the same hands.
- Where it stops, and why: 75% of the pot. Beyond it only 4 shown flop raising hands exist of anyone whose rate is above the population's, and his rate there is not above it.
- What it does not do: it does not make a few hands a read. The raiser of hand 102e3069 had faced 7 flop first wagers in all; the fold still stands against him, and against any raiser until his own record says otherwise.
- Not fixed at the store: the stored weight is an input of many reads that were graded with it. Refitting it there would change every one of them at once. The weight is set where it was measured, in this option.
- Guard: `aRaisedBetFoldReadsTheRateAtTheBetsOwnSize.law.test.ts` (39.9%, 40% and 40.1% are asked alike; no turn decision ever changes; no step up to 75%; the stored weight is not an input; a normal, rare or thin record decides as off). It fails on the first option's code. Cost: `aBetRaiseReplyAtSizeIsFast.law.test.ts`.
- State: ships dark, not graded. The benefit measured so far rests on one player's shown hands : the bars ask for it again without the largest contributor, and without him it is NOT MET.
