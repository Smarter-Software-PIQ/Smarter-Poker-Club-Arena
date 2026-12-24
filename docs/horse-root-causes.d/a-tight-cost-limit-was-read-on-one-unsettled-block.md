---
group: Process Defects
options: [opponentMemoryCountsEveryHand]
guards:
  [
    server/src/engine/anOpponentMemoryThatCountsEveryHandIsFast.law.test.ts,
    server/src/testing/theServerSuiteAssertsNoTightWallClockBound.law.test.ts,
  ]
---

### A Tight Cost Limit Was Read On One Unsettled Block (lead-25 fix28, 2026-12-24)

- Symptom: `anOpponentMemoryThatCountsEveryHandIsFast` ("on costs at most 1.1 times off") failed the merge check of pull requests that did not touch it (#14275, #14270, same main), reading 1.1017. The option was off and its code unchanged.
- Measured: the true quotient is 1.00 (the law alone 12 times: 0.982 to 1.028; beside 44 busy processes: 0.998 to 1.014). The cost was never near the limit.
- Why and how it got there. The law took the fastest of 41 alternating rounds of each side, once. That is the code's own cost only if some round of each side ran undisturbed. In the failing run the off arm read 21.7 ms and, in the next test of the same file seconds later, 15.9 ms: the whole first block ran beside other law files and while the decision code was still being compiled, so neither minimum was a floor, and the quotient of two unsettled minima is a reading of the machine. The same law had already failed once on Dec 22 with 9 rounds and was "fixed" by raising the rounds to 41: more rounds of the same single block, the same assumption. A limit of 1.5 or 3 hides this; 1.10 does not.
- Fix (the measurement, not the number): `measureRelativeCost` can measure until settled (`settle`): further blocks of rounds, minima carried over, until a whole block improves neither minimum, with a fixed cap. The stop rule reads each side's own minimum, never the quotient or a limit, so it cannot run until it passes. Not settled at the cap is a failure that prints both minima, never a pass. Off by default: no other cost law measures differently.
- Guard: scripted-clock tests of the helper (an unsettled block reads a true 1.00 as 1.10; settled it reads 1.00; a true 1.12 and 1.20 are still read at their size; a passing quotient does not end the measurement; the caps say "not settled"). In the law itself, the same decisions with a fifth more real work on the option's side must read above 1.10.
- Gap (open): the other cost laws still read one block. Those with limits of 1.5 and above have not shown this; a law with a limit under about 1.25 should use `settle`. The merge-check run executes cost laws beside other files; the gates that run timing laws alone (`SERVER_TIMING_LAWS=alone`) do not cover it.
