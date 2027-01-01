# holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on. Its declaration (lane record `plo-lead16-01BNteGa/gate3/DECL-POSTFLOP.md`, sha256 `656a59c3b0820fad...`, 2026-12-28 Chicago) was hashed before the option existed in code and countersigned by lead-28; its valuation is read with `gate3/DECL-AMEND-VALUATION.md` (sha256 `da155be58f3533c4...`, countersigned).

Built 2026-12-28 by PLO/NLH lane worker gate3 (branch `agent/plo-lead28/postflop-read-call-kept`) on lead-28's order.

## Why

After the flop the maniac call-down turns a fold into a call on how often this bettor bets when checked to. The all-in call price (`holdemTournamentAllInCallIsPriced`, on) runs after it, on ranges narrowed by his betting line as a regular's would be, and folds that call again. Seen in the live route trails of 2026-12-23 and 2026-12-24 (two calls after the flop, both against a person). Root cause: `docs/horse-root-causes.d/after-the-flop-the-all-in-price-folded-a-call-priced-on-the-bettors-own-betting.md`.

## What It Does

No-limit hold'em tournaments, flop, turn and river, facing an all-in (`HorseLogic.opponentReadPostflopCallStands`, at the step `holdem_all_in_call`): where the call standing at the all-in call price is the very call the maniac call-down just made, and the all-in call price would fold it, the call stands. A fold the read left, a call the all-in price makes, a raise, every preflop decision and every other game: unchanged. No identity, no card of his, no random draw. It is separate from `holdemTournamentAllInPriceKeepsTheOpponentReadCall` (preflop); neither turns the other on.

Receipt: `opponent_read_postflop_call_kept_over_all_in_price`.

## Prior anchor

- Baseline: the all-in call price's own answer, kept wherever the standing call was not made on the bettor's own record.
- Population weight: none of its own; the read behind the call is the live opponent read (its own start and weight).
- Own record: the bettor's measured bet-when-checked-to rate, engaged at 0.90, as the maniac call-down already reads it.
- No unshown cards.

## Evidence

Not graded. Law (RED off, GREEN on, through `HorseLogic.decide`; no change with the opponent memory off, against a player with no record, or against one who bets as others do).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run; the spot is rare: the lane record gate3 counts it in the live route trails)

## Tests

`server/src/engine/aPostflopReadPricedCallIsNotFoldedAgain.law.test.ts`, `server/src/engine/aPostflopReadPricedCallIsNotFoldedAgainIsFast.law.test.ts` (on under 1.5 times off), `server/src/engine/aPriceThatReadsThePlayerIsNotOverturnedByOneThatDoesNot.law.test.ts` (the order of the pipeline).

## Off Status

- Off status: needs a test. Built 2026-12-28; its window opens at the first midnight Central after the code is live with the option in shadow, bars P1 to P7 of the countersigned declaration. The spot is rare and the window may end too thin. The lane lead (lead-28) books the test and rules on the switch.
