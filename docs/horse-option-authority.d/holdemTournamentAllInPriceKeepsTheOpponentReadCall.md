# holdemTournamentAllInPriceKeepsTheOpponentReadCall: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its declaration (lane record `plo-lead16-01BNteGa/gate28/DECL-ORDER.md`, sha256 `c7db02183c80895e...`, 2026-12-27 Chicago) was hashed and countersigned by lead-28 before any hand of its window; the code draft existed and the option had not been compiled or run.

Built 2026-12-27 by PLO/NLH lane worker gate28 (branch `agent/plo-lead28/read-credible-is-not-withheld`) on lead-28's order, after the owner's complaint of the same day (heads-up Sit & Go 63482f63).

## Why

With the read of the all-in player engaged, the reference's own preflop price called his re-jam three times (hands 63565460, 62, 68: equity 0.511, 0.460, 0.468 against prices 0.419, 0.433, 0.435) and the all-in call price (`holdemTournamentAllInCallIsPriced`, on), which runs later and prices every re-jam at one fixed width by stack depth, folded each again. Two rules priced one decision and the one that read nothing about the player won. Root cause: `docs/horse-root-causes.d/a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md`.

## What It Does

No-limit hold'em tournaments, before the flop (`HorseLogic.opponentReadCallStands`, at the step `holdem_all_in_call`): where the call standing at the all-in call price is the very call that the reference's preflop price (exit `p.price_call`, made on the raiser's own measured width; a presumed read never sets it) or the maniac call-down made, and the all-in call price would fold it, the call stands. A fold the read left, a call the all-in price makes, a raise, every decision after the flop and every other game: unchanged. No identity, no card of his, no random draw.

`server/src/engine/HorseStepOrder.ts` records which rules of the reference pipeline price on the opponent's own record and every rule that runs after them, each with its status.

Receipt: `opponent_read_call_kept_over_all_in_price`.

## Prior anchor

- Baseline: the all-in call price's own answer, kept wherever the standing call was not made on the raiser's own read.
- Population weight: none of its own; the read behind the call is the live opponent read (its own start and weight).
- Own record: the raiser's measured raising width, as the reference's price already reads it.
- No unshown cards.

## Evidence

Not graded. Law (RED off, GREEN on, through `HorseLogic.decide`) and the replays in the lane record `plo-lead16-01BNteGa/gate28/` (see the pull request for the counts).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the owner's 20 hands and a pre-Dec-14 heads-up set are replayed with the live switch rows in the lane record gate28, reported in the pull request)

## Tests

`server/src/engine/aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts` (the structure of the pipeline; RED off / GREEN on; a fold the read priced stays a fold; no read, no change; off equal to absent and to a truthy non-boolean), `server/src/engine/aPriceThatReadsThePlayerIsNotOverturnedIsFast.law.test.ts` (on under 1.5 times off).

## Off Status

- Off status: needs a test. Built 2026-12-27; its window opens at the first midnight Central after the code is live with the option in shadow, not before 2026-12-29, bars O1 to O6 of the countersigned declaration. The lane lead (lead-28) books the test and rules on the switch.
