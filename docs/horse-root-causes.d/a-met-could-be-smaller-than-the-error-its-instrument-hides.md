---
group: Process Defects Found On The Way
options: []
kind: process
guards: [tests/unit/horseHidableBias.test.ts, tests/unit/horseGradeBarsCheck.test.ts]
---

### A MET Could Be Smaller Than The Error Its Instrument Hides (sweepC, 2026-12-25)

- Symptom: two readings on one day. The option guard's development figures left room for 17.8 bb between a preflop raise and a call (raise +1.81 +/- 4.47, call -3.38 +/- 4.44) while both lines passed its gate. And the grade of `holdemMultiwayOpeningBluffIsPriced` read -6.98 bb a decision of which -6.42 was its own term for the play after a bet: on weak hands that price was 13.70 +/- 8.39 bb too low, while the pool of all hands read -2.71 +/- 2.85 and passed.
- Why and how it got there: a calibration gate asks "is the measured error within its own noise", per line type over all hands. That question gets EASIER the fewer hands were measured, and a pool that is mostly strong hands answers for the weak ones. No step set the effect a grade found against the error the same instrument could carry unseen.
- Fix: `scripts/ops/horse-hidable-bias.py check` reads a FINISHED grade and compares, per game, street, change and hand class, the effect with the largest error the estimated lines can hide there (|measured error| + 2 standard errors; for two estimated lines, of the difference). Fewer than 30 played decisions of that very class is unlimited, never a wider pool. A MET that does not exceed it is not shown: watch-only at most. The bars template asks for it beforehand: a Hidable line for every value bar, and a planned effect the instrument could hide is flagged before the bars are hashed.
- The same day sweepD proved the guard's calibration table cannot fail in a filled cell: each half of the hands is corrected by the other half and both are pooled, so the errors cancel by arithmetic (zero, or three pots, for every line reads as calibrated). The check therefore takes known ground only when its prices were not corrected at all or were corrected on earlier hands (`groundFit`); anything else is unlimited.
- Guard: `tests/unit/horseHidableBias.test.ts` (cases written and hashed before the check: both verdicts for one and for two estimated lines, the strong class that hides the weak one, 29 rows against 30, another game's known ground, a loss, a window nobody graded, a result that is not the one the input belongs to) and `tests/unit/horseGradeBarsCheck.test.ts`.
- Gap (open): the check needs `hidable-input.json` from the job. Jobs hashed before 2026-12-26 do not write it; a MET of theirs reads "not shown" until the known ground of its lines is supplied.
- Gap (open): known ground is made of lines the Horse chose to play. A line an option would add in a spot where the Horse never plays it can be priced wrongly in a way no played hand shows; the class split narrows that and does not close it.
