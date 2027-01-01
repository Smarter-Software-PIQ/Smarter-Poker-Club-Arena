# holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its bars (lane record `plo-lead16-01BNteGa/huopen28/BARS-HULINE.md`) were hashed after the code was written and before it was compiled or run, and before any hand of the test window existed.

Built 2026-12-27 by PLO/NLH lane worker huopen28 on lead-28's ruling of the same day (the true repair of the cause found on the owner's complaint, heads-up Sit & Go 63482f63; a second option beside the narrow `holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall`, with its own test because it is the wider change).

## Why

The push/fold chart's first-in case (V27 CASE A) is asked only where the Horse's OWN whole stack is 15 big blinds or less. Heads-up the depth of the game is the smaller stack. On heads-up hands of Nov 14 to Dec 13 2026 with 15 big blinds or less in play, a Horse holding the short stack answered all-in 682, fold 460, small raise 24 (of 1,168); a Horse covering answered small raise 718, fold 148, limp 58, all-in 15 (of 939), and all 92 raise-then-folds were its. Cause: `docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md`.

## What It Does

`HorseLogic.headsUpOpenDepthBB`: in a tournament hand with exactly two players dealt in, one live opponent, not a satellite, not an All-In-Or-Fold table, the tournament context trusted, the depth CASE A is asked at is min(the Horse's whole stack, the opponent's whole stack) in big blinds. Everything after that is what it is today: the 15 big blind line, the chart (the ante table where an ante is in play), the persona's adherence, the mixed cell's draw, the bounty-head options, and every later step. The big blind's answer to an all-in (CASE B) is not touched. With three or more dealt in nothing changes.

How it sits with other options: a rule that answers the node BEFORE the chart is reached keeps answering it (the option only changes what CASE A is asked). Steps that run on the chart's answer afterwards (today, on: `holdemTournamentAllInCallIsPriced` does not act first in; `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` prices the chart's fold with the heads as it does for a short stack) see the same kind of answer they see today from a short-stacked Horse. `nashPushFoldIcm` (off) stands aside heads-up by its own law. It must NOT be on together with `holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate` or `holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen` (both off; they turn chart all-ins into small opens) without a joint replay (lead-28, 2026-12-27).

Receipts: `holdem_tournament_hu_push_fold_line_stack_in_play_seen` (occurrence counter), `holdem_tournament_hu_push_fold_line_stack_in_play_all_in`, `_fold` (per hand).

## Prior anchor

- Baseline: the deep opening routine's answer for a covering Horse, kept wherever two are not dealt in, the stack in play is above 15 big blinds, the chart has no cell for the hand or the persona declines the chart.
- Population weight: none of its own; the chart is the solved push/fold chart already live for the Horse's own short stack.
- Own record: none.
- No unshown cards: public stacks; the chart reads the deciding Horse's own two cards as it does today.

## Evidence

Not graded. Counted without the engine (the no-ante small-blind chart looked up with the deciding Horse's own cards on the 908 covered heads-up hands of Nov 14 to Dec 13 2026 between the last two players): 501 change; small raise to all-in 478 (43 with a person in the hand), small raise to fold 9, fold to all-in 13 (0 against a person), limp to all-in 1; 393 have no chart cell and stay with the deep routine. 361 of the hands had an ante, where live reads the ante table: the all-in count is a floor. Known limits: a measurement on record (firstin24, all tournament hands of Dec 14 to 21, every table size, mostly Horse opponents) found a covering small blind's weak all-ins worse than the same hands opened small (0.49 +/- 0.16 big blinds) and the small open that should be an all-in not proven (+0.32 +/- 0.26); the chart's caller is the equilibrium one, and people call a first-in all-in heads-up more often (spins27: 45% +/- 4 at 10 to 15 big blinds). So the option is judged on results on real cards, heads-up only, split by the opponent's own record, never on the chart's or the engine's own value.

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; no replay of this option had run when this file was written)

## Tests

`server/src/engine/aHeadsUpPushFoldLineReadsTheStackInPlay.law.test.ts` (who holds the spare chips does not change the first-in answer, with its RED arm; satellites, a third player dealt in, All-In-Or-Fold, above the line, the Horse already short and the big blind's answer to an all-in decide as before; off equal to absent and to a truthy non-boolean; nobody's identity; the answer repeats) and `aHeadsUpPushFoldLineReadsTheStackInPlayIsFast.law.test.ts` (cost).

## Off Status

- Off status: booked 2027-01-02. Built 2026-12-27; the wider of two repairs of one cause; not proven on results. Its test is declared and countersigned (BARS-HULINE, lead-28, 2026-12-27, sha256 05868ae65bfd): hands dealt from 2026-12-28 00:00 Central with the option off, the first read at the END of 2027-01-02 00:00 Central if the minimums are met, then daily, the last at 2027-01-11 00:00 Central. Until a pass the option stays off.
