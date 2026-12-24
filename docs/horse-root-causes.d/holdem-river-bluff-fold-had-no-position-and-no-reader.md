---
group: Hold'em
options: [holdemRiverBluffFoldIsPricedByPosition, holdemRiverBluffIsPricedOnPeople]
guards:
  [aHoldemRiverBluffFoldIsPricedByPosition.law.test.ts, tests/unit/holdemFoldPriceVsActual.test.ts]
---

### holdemRiverBluffFoldIsPricedByPosition (PLO lead-24 worker rivbluff24, 2026-12-22)

- Symptom: on Dec 15-21 the live river bluff option bet out of position into people who did not fold: its table priced 50%, people folded 30% (119 answers, 35 people). The bets it made after a checked turn from out of position (21 since Nov 28) returned 0.42 +/- 0.11 pots less than checking. It also bluffed with hands that only play the board (f7775137, 1ed7f388, 28192a25).
- Why: (1) the table is a fixed picture of Oct 1 - Nov 26, keyed on line and size, counting answers. The crowd turned over: of 42 people answering river bets in the week, 6 had answered one before, and the new crowd calls the bet that follows a checked turn when the bettor is first to act (22% folds against 58% priced). (2) Position was never a key, so in-position answers (fitting) and out-of-position answers (not fitting) were averaged into one number. (3) The price moves the weakest share of his range to "folds"; for a hand that plays the board his weakest share is the hands that TIE it, so a chop was priced as if ties fold.
- Why nobody saw it for four weeks: nothing read the table after it shipped until the drift read of Dec 20, and that read cannot see this error. It compares the table's own cells, pooled over positions, and asks for 2 standard errors plus 3 points: by those cells the river table was one drifted cell of thirteen. No report asked the question the bluff is decided on, what fold did we price and what did we get, in the spots the option bets. The option's own bets were watched only as a count and as chips, 21 bets in three weeks, too few to speak. The table's record also names no expiry, and its `playChangedBy` patterns watch Horse switches: a change of PEOPLE raises nothing.
- Fix: the new default-OFF option reads the recent crowd's ratio by position and line, each person once, behind a stated mix-of-people test, and prices ties as ties. The live option and its table are not edited.
- Guard: the law (the mix test cell by cell, one person one unit, the recorded bets, the tie check, the over-folder) and `scripts/ops/holdem-fold-price-vs-actual.mjs`, a weekly read in the lane runbook: priced fold against actual fold by position and line for the river and turn tables, each person once, exit 11 when a cell an ON option bets on is off by 2 standard errors with and without its most frequent person. On Dec 8-21 it says 11 and names the cell. `tests/unit/holdemFoldPriceVsActual.test.ts` pins that on the same shape of data.
- Gap (open): a refit is still a person's job each week; until a refit ships, the option prices on its last window.
- Gap (open): bets the option would add are not graded: the replay does not reproduce river decisions with nothing to call.
