---
group: The Maniac Read Stopped At The Flop
options: [omahaObservedManiacBetIsPricedOnHisOwnRecord]
guards: [anObservedManiacBetIsPricedOnHisOwnRecord.law.test.ts]
---

### omahaObservedManiacBetIsPricedOnHisOwnRecord

- Symptom: on Dec 16 2026 one person played 104 PLO4 cash hands at 92% VPIP and 64% preflop raise and won 1,037 bb, 939 of it without showdown; the Horses folded 61% of turn decisions and 55% of river decisions facing his wagers after re-raising him before the flop.
- Why and how: the observed-maniac detector (maniacRaiseWidth on his own record) is read before the flop (the re-raise width) and, after it, only by maniacCallDown, which also needs his bet-when-checked-to rate credibly above every Horse and at least 0.55; no bettor in the Nov 20 to Dec 16 data reaches it (his was 0.31 to 0.41), so it priced 0 of 58 postflop folds. The turn and river fold was the facing-bet price on people's pooled cell: his own shown-bet cell (72 hours, called-and-shown bets only, rebuilt at every boot) was empty at 13 of 22 turn folds and 7 of 11 river folds, and the lifetime HUD record on the decision was not read.
- Fix attempted: omahaObservedManiacBetIsPricedOnHisOwnRecord (default OFF) prices his first wager of the turn or river on his own HUD record (bet frequency of each street he bet beside people's, lifetime shown wagers where the 72-hour cell is empty), both ways.
- Result: Evidence NOT MET (graded once, 2026-12-17). By their own postflop records these bettors do not bet more often or show weaker hands than people do; the option lowered the non-value share at 1,630 of 2,118 priced decisions and removed 89 calls that were winning calls (-28.9 bb each on the actual cards). What distinguishes them is preflop width, which the bars forbid as a price on its own.
- Guard: anObservedManiacBetIsPricedOnHisOwnRecord.law.test.ts, anOmahaObservedManiacBetIsPricedOnHisOwnRecordIsFast.law.test.ts.
- Gap (open): the flop (no exact-hand price is live there); the turn fold against any person (calls and folds priced on the actual cards say the people cell itself under-prices the caller: lane plo-lead16-01BNteGa/maniac21/DIAGNOSIS.md section 5); maniacCallDown's 0.55 gate, which no measured bettor meets.
