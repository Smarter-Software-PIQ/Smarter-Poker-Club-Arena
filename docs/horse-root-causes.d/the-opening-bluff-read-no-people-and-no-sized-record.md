---
group: Opponent Records
options: [holdemOpeningBluffIsPriced]
guards:
  [
    anOpeningBluffReadsPeopleAndHisOwnRecord.law.test.ts,
    HorseHoldemOpeningIsPriced.law.test.ts,
    aHoldemOpeningPriceIsFast.law.test.ts,
  ]
---

### holdemOpeningBluffIsPriced (lane sweep41 worker sweepE, 2026-12-25): the bluff was priced on nobody

- Symptom: with no record the option lost 10.5 +/- 3.7 bb/100 to an opponent who never folds. On real audited turn nodes after a flop wager it bet the same bluff at an unread opponent, at one with 0 folds of 60 recorded turn bets and at one with 54 folds of 60.
- Why and how: (a) his fold was the equilibrium anchor, the bettor's own break-even price, so with no record every bluff was worth exactly nothing and a sliver of blockers made it "above the check": no people step, no error margin. (b) His own record was the decayed all-street fold counter only. His lifetime turn and river record by size, which the two live options read, was never asked for, and the option was not in the list of options that make the store carry it. (c) His raise was not priced; people raise a lead into the flop bettor 7 times in 37.
- How it stayed: the two people-priced bluff options were built two days later as separate branches of the same function and took the river and the checked-flop turn from this one. Its last spot, the turn after a flop wager, kept the old price, and both the league (Horses that over-fold) and the replay (memory window only) could not see it.
- Fix: one bluff price. The bare-anchor branch is deleted; this option now runs the live options' price in every line they do not own: people's fold by line and size, his own sized record, the bet above the check by the error of that fold, then less the equity people's measured raise share takes away (`holdemPeopleTurnRaiseShare`). It is in both HUD consumer lists. No opponent identity is read.
- Guard: `anOpeningBluffReadsPeopleAndHisOwnRecord.law.test.ts`, on real nodes: no bluff at an unread opponent, none at a never-folder, a bluff at an over-folder, and the store lists. It fails on the old code.
- Gap (open): the raise share is priced on the turn only, and only for this option; the live checked-flop option keeps its graded price.
