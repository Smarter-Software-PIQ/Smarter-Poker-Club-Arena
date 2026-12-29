# The Tiny-Bet Census: One File Per Rule

Read by `server/src/engine/everyFoldOfACallKnowsTheTinyBetLine.law.test.ts`. Every rule that can turn a call into a fold facing a wager says here how it treats a call at a token price. One file per rule, so two open pull requests never change the same file.

File name: `<kind>.<name>.json`, where the kind is `fold` (a reference exit, `fold.f.price_fold.json`), `stage` (a stage of the wager rules) or `step` (a name of `HORSE_DECISION_STEPS`).

- `class`: `token-line` (it reads the one token line), `own-line` (it has its own written line) or `folds-no-call` (it hands a standing call back unchanged; steps only).
- Also `class`: `no-fold-inside` (the function holds no fold at all) or `prices-the-call` (it compares what the call costs with what it wins on its own estimate; it can still fold a token call when that estimate is under or near the price, so it is not proven safe). Both need `file` (the engine file), `fn` (the function in it; a reference fold priced in place may leave it out) and `quote` (the deciding line).
- `why`: one sentence, read in the code.
- `folds-no-call` also needs `fn` (the function the step runs) and `guard` (the line in it that hands the call back, quoted whole). The law finds both in `HorseLogic.ts` and works the condition out for a standing call and for an all-in that only calls: it must hand both back whatever else is true. A step whose code can fold a call is refused here, however its guard reads.

A rule without a file fails the law unless it is in the frozen open lists of 2026-12-28 inside the law; those only shrink. Giving such a rule its file is enough to take it out. A file for a rule that no longer exists fails the law too.
