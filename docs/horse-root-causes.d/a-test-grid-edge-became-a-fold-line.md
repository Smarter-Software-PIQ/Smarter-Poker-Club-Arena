---
group: Spins (spins27, 2026-12-23)
options:
  [
    omahaTournamentHeadsUpFirstInFoldIsPriced,
    holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate,
  ]
guards:
  [
    server/src/engine/aHeadsUpOmahaSmallBlindFoldIsPriced.law.test.ts,
    server/src/engine/aHeadsUpOpenShoveIsPricedOnTheMeasuredCaller.law.test.ts,
  ]
---

### A test grid's edge became a fold line, and a shove chart kept its textbook caller (spins27, 2026-12-23)

Found 2026-12-22 by the Spins audit (lane `spins26/REPORT.md`, mistakes 2 and 4), left unbuilt as "likely" and "small" by `spinsfix26`, and priced on the same decisions on 2026-12-23.

- Symptom 1: heads-up in Omaha tournaments the small blind plays nearly every hand at 19.9 big blinds and folds half of them at 20.1. Symptom 2: heads-up in Spins at 10 to 15 big blinds the small blind shoves T8o, J5s or 53s into people who call 45% of the time.
- Why it broke (1): the rule of 2026-11-13 replaces the engine's heads-up fold. It was tested at 8, 12 and 20 big blinds with the pot raise only; the last grid depth was written down as `maxStackBB: 20`, a limit of the test that reads like a limit of poker. A 30 big blind test the next day failed for the POT raise against a re-shoving big blind, and the depth was kept instead of the size being questioned. A raise to two big blinds does not lose there (+0.06 +/- 0.05) and earns +0.39 +/- 0.05 against people's answers.
- Why it broke (2): the chart is the equilibrium of two perfect players. The caller's side was never compared with what callers do. The later shove prices (#13949, #14045) keep the same caller and stand aside with two players left or without an ante, which is every heads-up Spin.
- Which check missed it: each law tested its rule at the depths of its own grid, on its own side of the line; no law compared a decision just under a constant with the same decision just over it. The Omaha audit counted folds below 20 big blinds only. The first Spins retest compared different hands on either side of the line and could not separate the action from the hands (+0.68 +/- 0.28, halves not proven).
- Fix (both default OFF): `omahaTournamentHeadsUpFirstInFoldIsPriced` prices the fold against the small raise from 20 to 60 big blinds; `holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate` prices the shove against the measured caller and opens small where it is below the fold.
- Guard: the first law fails when the fold share jumps at 20 big blinds and proves its RED arm on the engine without the option; the second enumerates the caller's hands and fails when a shove below the fold is made.
- Gap (open): not graded. The pot raise under 20 big blinds may itself be too large against people (raise to two: +0.66 against +0.47 in PLO4 at 14 to 20, not proven).
- Gap (open): the heads-up BIG blind has the same line at 20 big blinds: Horses fold 71% to a raise at 20 to 26 against 25% at 14 to 20 (people 32% and 13%). Not priced yet.
- Gap (open): the play-out tool that made these numbers is in the lane folder (`spins27/py`), not in the repository.
