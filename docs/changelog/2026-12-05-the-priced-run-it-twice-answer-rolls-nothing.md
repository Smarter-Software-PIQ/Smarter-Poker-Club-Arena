# The Priced Run It Twice Answer Rolls Nothing (horseRunItTwiceIsPriced, Default OFF)

HORSE DECISIONS lane, 2026-12-05. No decision changes in production: the option is OFF, unregistered and has no switch row, and with it OFF every answer is byte-identical (the existing 302,400-input identity test).

## Why

Owner, 2026-12-03: "there are never to be random coin flips in Horse decisions; everything is always decided by math."

This lane audited its five dark priced options against the all-games roll census (#12660, `server/src/engine/HorseDecisionRollSites.census.json`). Four of them (`horseSlowplayIsPriced`, `v17PosIsPriced`, `v17ShortDeckIsPriced`, `v78NoCommittingBluffRaiseIsPriced`) hold no draw. The fifth did: `HorseRunItTwicePriced.ts` rolled a hash of (horse, hand number) against the measured rate, once for "more than one run" and once for "three runs".

## Why It Was There And Why Nobody Saw It

Running a board more than once does not change anyone's expected share of the pot (rake and jackpot are taken once), so the option priced the choice at the rate people choose it and then reproduced that rate with a roll. The roll was written as a local FNV hash called `bucket01`, so that a replay would answer the same way. Replayable is not the same as decided: the same Horse in the same public spot answered differently from one hand to the next. The census scanner recognises a draw by its name (`fastRandom`, `rand`, `*Hash01`, `unitHash` and so on), and `bucket01` is not one of them, so the census never listed it. The rule that serves today with the option OFF (`HorseRunItTwice.ts`, a 5-in-10 hash gate and a 1-in-4 hash gate named `bucket`) is invisible to the scanner for the same reason.

## What Changed

- `server/src/engine/HorseRunItTwicePriced.ts`: the answer is the side of the priced value. More than one run exactly when the measured rate, moved by at most 0.5 logit by the Horse's own fixed preference, is at least one half (`RUN_IT_TWICE_MAJORITY`); three runs exactly when people's measured P(3 | multi) in the cell is at least one half. `bucket01` is deleted and the hand number is no longer read by the priced answer.
- `server/src/engine/HorseRunItTwicePriced.test.ts`: three new tests and one rewritten.
  - No coin flip: over 40 Horses, both roles, five equities, five pot sizes and two or three players all in, the answer equals the side of the priced value and is identical on 40 hand numbers; both answers occur in each role.
  - Three runs only where the measured P(3 | multi) is at least one half (injected curve), one run where the measured rate is a clear minority.
  - A guard over all five of this lane's priced modules: the census's own scanner finds no draw, and no hash-to-unit construction exists under any name.
  - The engine receipt test now expects the three-run receipt not to fire on the committed curve (largest measured P(3 | multi) is 0.457) and pins that fact, so a recompiled curve that crosses one half fails the test and is looked at.
- `docs/horse-option-authority.d/horseRunItTwiceIsPriced.UNREGISTERED.md`: the "No Draw" section: the defect, the rule, what is given up, and that the declared replay must be run again before any switch-on.
- `docs/horse-option-authority.d/horseSlowplayIsPriced.UNREGISTERED.md`: "The Coin Flip It Removes": the census draw `V2-slowplay` that the option replaces, and the two size jitters of the sizing lane that still run in that spot with the option ON.

## What Is Given Up

- Inside one public cell the Horses no longer reproduce people's frequency: a cell people run twice 57% of the time becomes a multi-run for every Horse whose own preference keeps the rate at or above one half (0.622 or more: every Horse; 0.378 or less: none).
- No priced answer is three runs on today's curve.
- The replay recorded in the authority doc (multi share inside the band, overall share, three-run count, single-run share) was measured on the rolled version. It has to be run again on this version, against a bar declared before the run, before the option is registered or switched on. No re-grade was run here: the change only removes a draw inside an option that is OFF.

## Proof The New Tests Fail On The Old Code

With `HorseRunItTwicePriced.ts` restored from main and the new test file kept, the three new tests fail (answers differ across hand numbers; the injected curve does not give three runs on every hand; the guard finds the FNV constants and `Math.imul`), and the engine receipt test fails (the three-run receipt fires). They pass on the new code.

## Not Changed, Reported To The Owners Instead

- The census scanner and the census file (PLO lead-14's law): the scanner's name list misses locally named hash draws. `HorseRunItTwice.ts` (`bucket`, live in every cash game) is one; a search for the FNV offset constant in the Horse decision folders finds others in other lanes' files. Adding them would raise the frozen class A count, which that law forbids, so it is the census owner's call.
- `HorseRunItTwice.ts`, the rule that serves today: unchanged. Its replacement is this option.
- The river fold-to-raise prior (0.537 in `server/src/engine/holdemEmpiricalPriors.ts`) against people's measured rate: unchanged, reported with the re-measured numbers (river answers are still under 100, and other lanes' modules read the prior).
