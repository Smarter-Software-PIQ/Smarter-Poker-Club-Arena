---
group: NLH Tournament All-In Calls (nashcalls28, 2026-12-27)
options:
  [
    holdemTournamentAllInCallNearTheMoneyWeighsThePrize,
    holdemTournamentNearTheMoneyIsTenPercentOfTheField,
    nashPushFoldIcm,
  ]
guards: [server/src/engine/aHoldemTournamentAllInCallNearTheMoneyWeighsThePrize.law.test.ts]
---

### The payout-aware push/fold option was one switch for two decisions, so its right half waited on its wrong half (nashcalls28, 2026-12-27)

Found 2026-12-27 by PLO lane workers bubble27 and bubble28 (the test) and nashcalls28 (the cause and the fix), fix-list item 1.

- Symptom: near the money Horses call all ins as if only chips counted. The fix built on 2026-11-15 (`nashPushFoldIcm`) sat off for six weeks, and when it was at last tested on real hands (13,674 hands of Dec 4-21, bars hashed before the data) it could not be switched on: it keeps only 58% of first-in shoves before the money (bar 60%), although its calls passed every line (781 changed calls, folding better by 15.73 +/- 3.37 hundredths of a percent of the prize pool).
- Why: one option switched two different decisions, the first-in shove and the call of a lone all in, through one shared factor (`payJumpBubbleFactor`). A bar that only the shove fails keeps the call off as well. The two are not the same bet: a call gives up no fold equity when it becomes a fold; a first-in shove does, and a replay cannot see blinds taken from a Horse that stopped shoving.
- How it hid: the option was held off-only since it was built (the owner's preflop range hold), so no test ever read its halves apart; its bars of Dec 26 were the first to do so.
- Second cause, same day: "near the money" in that code is the larger of paid + 1 and 1.15 x paid, written by the builder. The owner's own definition (ruling of 2026-12-27) is within a tenth of the field of cashing, about four times as far out. Nothing recorded that the code's band was a builder's choice.
- Fix: two default-OFF options. `holdemTournamentAllInCallNearTheMoneyWeighsThePrize` is the call half alone, in the band the test held; `holdemTournamentNearTheMoneyIsTenPercentOfTheField` widens that band to the owner's and is graded on its own line, because no hand of it was ever replayed. `nashPushFoldIcm` is unchanged and stays off.
- Guard: the law holds that the first option answers a lone all in exactly as `nashPushFoldIcm` does, that a first-in shove never reads it while `nashPushFoldIcm` does change shoves on the same spots, that every change is a call that became a fold, and that the owner's band is one named function (`nearTheMoneyFieldBandLive`, `NEAR_THE_MONEY_FIELD_SHARE`) with its own receipt.
- Gap (open): the first-in shove near the money is still the chip decision; `holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost` is its candidate (graded from Dec 31).
- Gap (open): knockout events. The option stands aside in progressive and mystery knockouts and hardly acts in plain bounty events (6% of calls before the money on Dec 4-21); about half of the near-the-money calls before the money are there.
- Gap (open): play against people is not shown (9 changed calls with a person dealt in on Dec 4-21).
