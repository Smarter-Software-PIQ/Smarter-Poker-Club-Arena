---
group: Omaha River Bets
options:
  [
    omahaRiverFirstToActBetIsPriced,
    omahaRiverCheckedToBetIsMeasured,
    omahaRiverBetFoldIsHisRecord,
    omahaRiverBetFoldIsPeopleMeasured,
    omahaRiverBetCheckIsHisRecord,
    omahaMathCore,
    omahaMathCorePlo4Flop,
    omahaMathCorePlo4Turn,
    omahaMathCorePlo4River,
    omahaMathCorePlo5Flop,
    omahaMathCorePlo5Turn,
    omahaMathCorePlo5River,
  ]
guards: [tests/an-option-on-an-untested-built-in-curve-does-not-act.law.test.ts]
---

### A pooled curve inside the code had no record (sweepB, 2026-12-25)

- Symptom (found while the package's test was prepared, nothing live): the two river bet rules price the opponent's raise, and the call it leaves, on answer curves that count people and Horses together. Every other pooled measurement of the brain is on record and holds its options; these two were on no list, so the switch tool would have let the package on.
- Why and how: the records are about measured-table FILES (`.json`, `.data.ts`), and the law that finds a new one looks for files. These curves were written on 2026-11-20 as constants in two rule files, a month before the records existed, so nothing looked at them.
- Measured (definitions hashed first, `sweep41/B/DEFS-CURVES.md` cebced14; hands with a person seated, Nov 21 to Dec 25): folds 0.544 +/- 0.030 for people against 0.570 (first to act) and 0.657 against 0.630 (after a check): no difference shown. Raises among the answers that continue: 0.283 +/- 0.018 against 0.123, and 0.117 +/- 0.026 against 0.003. One person gives 53% to 69% of the people's answers, over the third the rule allows, so the verdict is "cannot be told", not refuted.
- Fix: `populationPoolings.builtInCurves` records such a curve by file and constant, with its options and what closes it; switch check 11f refuses to let those options act, with no flag, rollback or reason that opens it, and allows watch-only.
- Found by the guard on its first run: two more such constants in the Omaha math core (the share of strong hands checked, and the share of equity realised), read by the math core options and never split by who played them. Both are on record and hold those options too.
- Guard: the new law holds the five options, checks the record against the code, and fails when an engine file that says its cells pool every player exports counted cells that are not on record.
- Gap (open): the guard finds a curve by what its own comment says. A pooled constant whose comment does not say so is still not found.
