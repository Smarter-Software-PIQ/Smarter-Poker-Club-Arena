---
group: Over-Calling In PLO
options: [omahaPeoplePriorTurnCallIsPricedOverTwoStreets]
guards:
  [
    aTurnCallThePeopleShareAddsIsPricedOverTwoStreets.law.test.ts,
    aPeoplePriorTurnCallTwoStreetPriceIsFast.law.test.ts,
  ]
---

### omahaPeoplePriorTurnCallIsPricedOverTwoStreets (lead-25 plo28, 2026-12-24): a turn call the people-measured share added was priced as if the hand were over

- Symptom: with `omahaFacingBetPriorIsPeopleMeasured` on, a Horse folds the turn on the earlier reads, the people-measured share turns the fold into a call, and the call loses after the turn. Measured by lane `plo28` on the option's own per-hand notes, hands with a person, Dec 14-24 2026: 34 added turn calls realised -29.5 +/- 10.6 bb each with all-in luck removed (both halves under zero; against person and Horse bettors alike), while its 43 added river calls realised +41.2 +/- 25.2. On the 26 turn calls with every card known the call itself was break-even at plain equity (equity .342 against a price of .303). 14 of the 34 folded the river; the known real equities of those were .03 to .23 and one .79.
- Why the Horses did this: the share moves the bettor's non-value share up, which raises the hand's showdown equity against his range, and the verdict then multiplies that equity by ONE realization factor for every hand (0.85 out of position, 0.92 in position, `realizationFactor`). The factor does not ask whether this hand can call a river bet. A hand whose equity comes from beating his bluffs at showdown, with nothing to call a river bet with, gets nearly all of that equity in the price and almost none of it at the table. The module that asks the question river by river exists (`HorseOmahaRunoutRealization.ts`, 2026-11-17) but belongs to an option that was never graded and is off, so the added calls never met it.
- Since when: the share's turn price went live with the parent on 2026-11-27. The same cell was the reason for the parent's rollback of 2026-12-08 (added calls -68.9 +/- 19.4, n 23) and came back with the restore of 2026-12-10, because the parent off was worse (Horses folded 68% of the most frequent bettor's turn bets against a break-even near 44%).
- Which checks missed it, told plainly: (a) the parent's guard reads every added call of both streets as one number (+6.5 +/- 15.4 over 77), so the river carried the turn; (b) the rollback of Dec 8 and the restore of Dec 10 treated the turn as on or off, never as priced; (c) the river-only child (`omahaRiverFacingBetPriorIsPeopleMeasured`, Dec 9) answers the cell by removing the turn, which brings the 68% folds back; (d) the lane's known-card check priced the call at plain equity, where it is break-even, and so reported no fault.
- Fix: one option, default OFF. Where the share adds a heads-up turn call with chips behind, the same share is priced once more with the realization read from the hand's own per-river counts; a call that does not survive returns to the fold of the reads before the share. No constant is fitted. Call to fold only.
- Guard: `aTurnCallThePeopleShareAddsIsPricedOverTwoStreets.law.test.ts` (115 real turn decisions through the engine's own decide: it acts exactly where the share adds a call and says kept or refused; every change is that call becoming the base fold; it both refuses and keeps; parent off, off, false and tournaments change nothing; identity and seed never enter). Cost: `aPeoplePriorTurnCallTwoStreetPriceIsFast.law.test.ts`.
- Not answered here: the calls it keeps still realised below zero in the same hands (-27.8 +/- 13.5, n 38) though they are break-even on known cards, and river calls by `omahaRiverBetPriorReadsHisFrequency` after such a turn call lost in 3 of 4 hands (-270 bb). Both are watch cells: river-card luck is in them and the samples are small.
- State: ships dark, not graded. Bars hashed before option code (lane `plo-lead16-01BNteGa/plo28/item3/BARS.md`).
