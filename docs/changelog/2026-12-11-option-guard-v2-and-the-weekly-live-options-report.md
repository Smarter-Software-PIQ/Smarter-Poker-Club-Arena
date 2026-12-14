# Option guard v2 and the weekly report of every option that is on

December 11, 2026.

## What was missing

The option guard could judge an option only when the action it replaced was a fold, and only for options switched on
in the last 14 days. On December 10 it could not judge 13 of 22. On December 11, 56 of the 77 options that were on had
written no per-hand record in 28 days, so nothing said what they earn on fresh hands.

## What changed (tools only; no Horse decision changes)

- `node scripts/ops/horse-option-guard.mjs --v2`: every kind of change is valued, ON minus OFF, from the changed
  decision on. The arm the live hand did not play is estimated against that opponent's own called-and-shown hands of
  the same game, street, line and size, with an each-player-once prior when he has too few.
  `docs/ops/horse-option-guard-v2.md`. Without `--v2` the first guard runs exactly as before, so the daily runner does
  not change.
- `scripts/ops/horse-live-options-replay.sh`: the replay path. One replay of every decision with production as it is
  finds where each option acted; only those decisions are replayed with the option off. It judges the options that
  keep no per-hand record, names the changed decision exactly and knows the replaced wager's size.
- `node scripts/ops/horse-live-options-report.mjs`: one page for every option that is on, ranked worst first, saying
  which layer judged each option and, in plain words, why an option could not be judged.
  `docs/ops/horse-live-options-report.md`.
- The verdict words are OK, WATCH, ROLLBACK-CANDIDATE (2 standard errors below zero over at least 30 valued changed
  decisions against people, with all people or without the top person) and NOT JUDGEABLE with the reason.

## Why the first live run of v2 did not finish, and the fix

Three quarters of the time went to the five-card evaluator, and the prior lookups scanned the whole store for every
priced line. The evaluator now reads two tables filled from the same evaluator (all 2,598,960 five-card hands return
the same value) and the lookups use an index. Pricing went from a projected half hour to about two minutes. No
estimate changed.

## Two corrections to the method, stated because they move estimates

- A player's record is now kept per game. Before, his Hold'em and Omaha hands shared one cell.
- A hi-lo game (plo8) is refused instead of being priced as a high-only game.

## Root cause

`docs/horse-root-causes.d/an-option-switched-on-by-a-past-grade-was-never-re-measured.md`.
