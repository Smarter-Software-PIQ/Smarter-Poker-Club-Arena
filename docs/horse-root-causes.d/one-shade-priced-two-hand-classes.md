---
group: Hold'em
options: [holdemFlopTurnClosingRaiseCallIsPriced]
guards:
  [
    aFittedShadeDeclaresWhatItPools.law.test.ts,
    aHoldemClosingRaiseCallIsPriced.law.test.ts,
    tests/an-option-on-a-refuted-pooling-stays-off.law.test.ts,
  ]
---

### holdemFlopTurnClosingRaiseCallIsPriced (lead-24 raisefold24, 2026-12-22): one shade priced two hand classes, and charged the raise twice

- Symptom: Horses that bet the flop or turn and were raised folded top pair and overpairs to a raise that put a player all in, needing about 28% and holding about 60%.
- Why and how: V66 prices the raise in the raiser's range (its raise stratum) and then takes a fixed 0.10 of equity off again. The 0.10 was fitted on all one-pair hands together, on hands chosen by result (20 bb or more changed hands). Real calls with 60th-85th percentile hands gain +2.7 +/- 4.7 bb (n 56), with 85th-96th +33.5 +/- 11.9 (n 89): p 0.016 that one number fits both. With V66 off (its range and its shade both gone, which also brings back the old 0.42 floor) 4 of 4 replayed folds of this kind call; with the V20 cap off none do. The two parts of V66 were not replayed apart.
- Measured size (every card known, 8 days of Horse hands): first raise, closing, top 15%: folds cost +107 +/- 21 bb each (n 40). 60th-85th percentile folds, folds to a third wager, and folds with chips behind (once the later streets are paid for) are right.
- Fix: behind a new default-OFF option, that spot is one price: win share against the hands people showed when they made that raise (58 raises, 30 players, each once), checked for what shown hands miss, one standard error of margin.
- Guard: `aFittedShadeDeclaresWhatItPools.law.test.ts` (a shade or a new table declares and tests what it pools), `aHoldemClosingRaiseCallIsPriced.law.test.ts`.
- Two tables merged before this law declared nothing (engine27, 2026-12-23). The cash preflop all-in ranges now carry their own test, written by the fit: the three roles do not differ on 43 shown all-ins (p 0.12), but the test would only find a difference of 0.14 of equity or more, so it is weak evidence. The river who-continues table pools the two halves of a band and the data refute it (+0.040 +/- 0.007 and -0.049 +/- 0.007, n 4,025, p < 0.0001). It is on record as refuted, not as valid, and `omahaRiverOpeningBetIsPricedOnWhoContinues` cannot be switched on until a table that keeps the halves apart replaces it.
- The check itself was wrong once: far out in the tail its p came out as 1, so the strongest refutation would have passed as a perfect pooling. Found on a declared table whose groups lie dozens of standard errors apart; law D now holds that p only falls as the groups move apart.
- Not used: `v66BetRaisedOnePairIsPriced` prices a modelled range with a modelled later-street discount for every depth and class; its first grade failed and its repair lives only on a local commit.
- Gap (open): nine older shades (V61, V63, V65, V67, V68) have never had a pooling test; they are the frozen list.
- Gap (open): with chips behind, the measured value of a changed fold is about zero with a wide error (-7 +/- 7 bb, n 106); no change is made there.
