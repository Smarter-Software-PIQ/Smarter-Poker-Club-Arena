---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/HorseTrialHandReceipts.test.ts,
    server/src/engine/aTrialArmAndShareAreFixedAndCapped.law.test.ts,
    server/src/engine/horseDecision/aTrialAppliesNothingWithoutARunningTrial.law.test.ts,
    tests/unit/horseTrialReport.test.ts,
  ]
---

### The Live Split Trial Of A Horse Option Could Not See Harm, And Would Have Stopped Harmless Options

- Symptom: found on 2026-12-25 by working out, on 30 days of recorded hands and before any trial ever ran, what the trial instrument of 2026-12-03 could decide. For `omahaCardImpact` it read about 17 decisions for each one the option changes, so a real effect was diluted 17 times. Its harm stop (below 2 standard errors, looked at every five minutes) ended 15 to 18 of 100 trials of an option worth nothing. At a 50% share its chip cap would have ended 30 to 50 of 100. It could only turn an off option on, so an option that is already on could never be checked. A Horse-only hand left no receipt, although there are hundreds of times more of them.
- Why and how it got there: the instrument was designed to replace offline bars with a gain read once at the end, so its unit was every eligible decision, its outcome was plain chips, and its harm stops were added beside it with thresholds that hold for one look, never simulated over the weeks of looks they were given. No trial ran, so nothing contradicted them.
- Fix: a trial now only catches harm (lead ruling of 2026-12-25) and says so. One row per hand, the hand's first decision whose verdict differs between the option's two states, in treated and untreated hands alike: until then both are played the same way, and what follows is a consequence. The outcome is the Horses' summed net from that decision while a person is still in, and the deciding Horse's own net when only Horses are left, with the all-in runout replaced by the equity recorded when the money went in. `turn_off` treats an option that is on. Horse-only hands write their row, may stop a trial and never pass one. A trial flips exactly one option: a companion the option needs must already be on (it was switched on silently before). 50% and 42 days are read only from a row the lead's admission approved. A slow verdict is counted (10 in 200 trip a worker), because one pause of the process in six weeks would have tripped every worker. The stop rules are the database's, in the migration that ships beside this change.
- Guard: the receipt test (first changed decision only, own net on a Horse-only hand, luck removed, a row never dropped for how the hand went); the worker law (90 broken trial rows change no decision and no brain call; a treated hand of a `turn_off` trial acts without the option; every other option keeps its value; never All-In Or Fold, Hold'em preflop, Lightning or a version 1 trial); the reader's test (however good the numbers look it prints no gain and no pass). Every one fails on the code before this change.
- Gap (open): with a person in the hand the outcomes are so spread that six weeks at 50% catch 20 bb of harm per changed decision about four times in five and 10 bb about one time in five. The Horse-only hands catch 5 bb in about two weeks. Smaller harm to people's hands than that is not visible to any trial of this length, and a trial that ends without a stop says only "no harm seen, down to this size".
- Gap (open): a treated hand runs the flipped option from its first decision, so anything the option writes to the Horse's memory without changing a decision is part of the treatment and not of the comparison's starting point.
