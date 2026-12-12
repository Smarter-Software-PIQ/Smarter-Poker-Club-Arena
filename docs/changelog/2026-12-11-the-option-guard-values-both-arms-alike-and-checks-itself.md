# The option guard values both arms alike and checks its estimator before any verdict (2026-12-11)

An independent check (lane worker verify19) found guard v2's estimate of aggressive lines biased upward on known
ground: turn raises +50 +/- 16 bb per decision (n 65), flop raises +33 +/- 9 (n 280), river raises +113 +/- 45
(n 20), bets +5 to +11. Its weekly report had named omahaPricedRaiseNeverMakesNonNutRaise a rollback candidate on
that estimate.

The causes were fixed at the source in `scripts/ops/horse-option-guard-price-lib.mjs` and
`scripts/ops/horse-option-guard-v2-lib.mjs`:

- **Responses by line type.** His responses are counted by the line type he faced (jam / raise / bet) and its size.
  A jam is no longer priced on his fold rate to raises.
- **Continuing range.** His range when he continues is his shown hands that continued against that line type, kept
  apart by whether he bet first. It is no longer his calls of other people's bets.
- **Re-raise branch.** Bets and raises have one: the Horse calls only when it pays.
- **Symmetric comparison.** Both arms are valued by the same estimator. The realised result of the played arm is kept
  apart and is used only against an exact 0 (a fold).
- **Calibration gate.** On every page: per line type, predicted minus realised on decisions where that line really
  happened must be within 1 SE of zero (n printed). Otherwise the changes that need that line are NOT JUDGEABLE,
  never ROLLBACK-CANDIDATE.

Report only. No switch, no engine change. docs/ops/horse-option-guard-v2.md.
