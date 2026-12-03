# omahaBombPotFacingBetIsPriced: Authority For The Live Switch

**State: OFF.** Registered by migration `20261203234036_horse_option_register_bomb_pot_facing_bet_is_priced`; default OFF in source, read `=== true`; scopable per game with `horse.omahaGameScope.omahaBombPotFacingBetIsPriced`. **Evidence NOT MET for PLO5; Evidence NOT MET for PLO4 (not gradeable, untouched).** The held-out call-call-fold bar failed (-9.26 +/- 3.03 bb per changed node-seed, n 44) and 446 of 721 held-out changes are raises the realised bar cannot value; the guard harness passes but checks down after the street. PLO6 and single-board bomb pots are out of scope.

Built 2026-12-03 by PLO-OWNER lead-14 worker BOMBPOT (Claude session 013U37bYtUc8C81tjcZc7MBN) on the owner's order of 2026-12-03 5:07 PM CST ("review this hand, and fix the Horses' bomb pot playing", hand #61913728).

## What It Does

PLO5 cash, high only, a bomb pot dealt on exactly two boards, flop/turn/river, the Horse facing a wager. After every facing-bet rule the decision is priced against the contenders: the bettor and the players who matched him, plus each player still to act at people's measured bomb-pot continue rate (flop 14/31, turn 18/31, river 7/28; people-present PLO5 bomb pots 2026-11-19T23:30Z to 2026-11-26T23:30Z), the pot growing by his call; the equity is the engine's correlated two-board sample with its own postflop bands (whole dealt range, narrowed by the action). EV(call) = sum*k P(k) R E(in+k) (pot + toCall (1+k)) (1 - deduction) - toCall. Fold <-> call only beyond the sample error; a pot raise only when the call is profitable and the equity against the contenders is above one half by more than its error. The V36 freeroll raise roll and the V86 hash raise stand aside in scope. Receipts `omaha_bomb_pot_priced*{call,fold,raise}`; a changed action is recorded per hand under the receipt of its new action.

## What Was Measured

Bars written and hashed before the build (`l14-bombpot/BARS.md`, sha256 b412832a08cc8d1b060a33bc613011a38f49fa94aa645d040e9d177193966782). One build, one grade (2,502 Horse postflop nodes of 212 people-present bomb pots, seeds 1, 7, 42, live switch rows, memory off).

| bar                                                                       | result                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| F2 nothing changes out of scope (2,502 nodes incl. PLO4/PLO6, first bets) | PASS, 0                                                                              |
| D1 direction, D2 no V36/V86 roll in scope                                 | PASS, PASS                                                                           |
| H1 the owner's hand                                                       | PASS: seat-4 flop fold -> pot raise 10/10; seats 3 and 1 still fold; river jam 10/10 |
| R1 held-out realised, valued changes                                      | PASS +9.96 +/- 2.78 bb, n 275 (446 raise changes not valued by the bar)              |
| R2 held-out call-call-fold line                                           | **FAIL** -9.26 +/- 3.03 bb, n 44                                                     |
| G1 value-only bettor / G2 bluffer (4,000 synthetic spots)                 | PASS +0.88 +/- 0.13 / PASS +3.53 +/- 0.27 bb per spot                                |
| S1 sizes                                                                  | pot raise (72 bb) or the stack/cap (90 bb), all legal                                |

The cost law, the flag-off check and the law tests are in the pull request. Nothing was re-tuned after the grade.

## Replay

- Replay: NOT RUN (the repository's audited-decision sets carry no bomb-pot decision: the hand audit grades none (audit.mjs skips bomb pots), so off against on is uninformative there; the held-out realised replay of 2,502 real bomb-pot nodes is above and in plo-lead7-01TLQer8/l14-bombpot)
