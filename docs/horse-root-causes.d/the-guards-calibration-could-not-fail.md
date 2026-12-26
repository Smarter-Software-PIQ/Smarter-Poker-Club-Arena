---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/a-calibration-that-cannot-fail-is-not-one.law.test.ts,
    tests/unit/horseOptionGuardV2.test.ts,
  ]
---

### The Option Guard's Calibration Could Not Fail

- Symptom: option guard v2 uses an estimate only where its calibration table says the estimate reproduces what really happened. On 2026-12-25 the estimate was replaced by nonsense on 28,743 real decisions after the flop: zero for every hand, three pots for every hand, three pots lost by every hand. The table still called checks, bets, calls and raises calibrated each time; only all-ins failed. On made-up ground its second check, the option's own spots, accepted the same nonsense. Grades and rollback verdicts from Dec 11 to Dec 25 that rested on an estimated line leaned on a check that could not say no.
- Why: the estimate leaves out the betting after the line, so a correction (the mean of realised minus estimated) is measured per cell and added. To keep that honest the hands were split in two halves and each was corrected with the other half. The table then pooled both halves. The error of half one is mean two minus mean one, the error of half two is mean one minus mean two: together they are zero, for any estimate at all. The check compared the correction with itself. The correction also takes up any amount that is the same for every hand, so even an honest split cannot tell an estimate that knows the hand from a plain average.
- How it passed review for weeks: the change of Dec 11 was described as "cross-fitted, so the calibration is measured out of sample", which is true of each half and false of the pool. The table looked right for the right reason and for the wrong one: large errors before the correction, near zero after it. Its unit test gave it one wrong estimate and required it to come out calibrated. No test ever required it to refuse something. Its tolerance (within one standard error) also passed anything noisy, and nothing printed how large an error could still be there. Later tools copied the split.
- Fix: `scripts/ops/horse-calibration-lib.mjs` is one judge with three outcomes: calibrated, biased, cannot be told. Every known decision is predicted from earlier UTC days only (the correction, the shown ranges and the response rates). A cell is calibrated only with enough hands and people, an error within 2 standard errors, a largest hidden bias of at most 0.10 of the pot, and skill beyond its own cell's average. The guard, its spot check, the weekly report and the bootstrap all use it. "Cannot be told" leaves a decision unvalued; it raises no alarm and passes nothing. No Horse decision reads any of this.
- Guard: `tests/a-calibration-that-cannot-fail-is-not-one.law.test.ts` feeds the real functions zero, plus and minus three pots, another hand's estimate, one average per strength and random numbers, and fails when any filled cell or spot reads calibrated. A right estimate on the same ground must read calibrated, so refusing everything fails too. On the function of before Dec 25 it fails.
- Gap (open): the verdicts and grades that used the old table are not corrected by this change; each needs its own second look.
- Gap (open): the judge proves the average of a cell, not that an option's changed hands are like the hands that were played there.
