# omahaBombPotFacingBetIsPriced: Authority For The Live Switch

**State: OFF.** Registered by migration `20261203234036_horse_option_register_bomb_pot_facing_bet_is_priced`; default OFF in source, read `=== true`; scopable per game with `horse.omahaGameScope.omahaBombPotFacingBetIsPriced`. **Evidence NOT MET for PLO5; Evidence NOT MET for PLO4 (not gradeable, untouched).** v1 failed the cost law (5.3x / 5.5x against 3) and the held-out call-call-fold bar (-9.26 +/- 3.03 bb, n 44). v2 passes both (cold cost 2.15 / 2.08; call-call-fold +10.10 +/- 5.65 bb, n 23) and fails the guard harness: value-only bettor -1.51 +/- 0.19 and bluffer -1.25 +/- 0.20 bb per spot, almost all of it raises v2 no longer makes (OFF's rolled raises become calls) plus folds against a bettor who bets everything. PLO6 and single-board bomb pots are out of scope. Graded once per version against bars b412832a (v2 on build 65c612e7, 2026-12-04); not re-graded since. The option's own price is seeded per node, so the seed never moves it; on 24 of 1,073 in-scope nodes the ON action still differs across seeds because the price fell inside its error and the action the rules arrived at stands, and that action moves with the engine's Monte Carlo equity estimates (simulateEquity and the correlated two-board sampler; attribution 2026-12-05: pinning those estimates alone removes all 24, pinning every declared roll or the V38 indifference draw removes none).

Built 2026-12-03 by PLO-OWNER lead-14 worker BOMBPOT, v2 2026-12-04 by worker BOMBPOT2 (Claude session 013U37bYtUc8C81tjcZc7MBN) on the owner's order of 2026-12-03 5:07 PM CST ("review this hand, and fix the Horses' bomb pot playing", hand #61913728).

## What It Does

PLO5 cash, high only, a bomb pot dealt on exactly two boards, flop/turn/river, the Horse facing a wager. After every facing-bet rule the decision is priced against the contenders: the bettor and the players who matched him, plus each player still to act at people's measured bomb-pot continue rate (flop 14/31, turn 18/31, river 7/28; people-present PLO5 bomb pots 2026-11-19T23:30Z to 2026-11-26T23:30Z), the pot growing by his call. EV(call) = sum*k P(k) R E(in+k) (pot + toCall (1+k)) (1 - deduction) - toCall over every number of further callers. The equity is ONE read of the engine's correlated two-board sampler per node (prefix shares give the equity against every number of further callers from the same deals; a 200-deal first look stops only when every test clears by 3 errors; seeded from the node and cached per node). The bettor's hand is drawn from the top of his band by people's measured bomb-pot betting in the same window (flop 23/61, 21/61 at a bet of at least 0.67 pot; turn 15/43, 13/43; river 9/24, 8/24; a raiser 4/90), ranked on the current boards by made-hand category plus strong draws. Fold <-> call only beyond the sample error; a pot raise only when the call is profitable and the equity against the contenders with the bettor in his raising range clears one half by its error. The V36 freeroll raise roll and the V86 hash raise stand aside in scope. Receipts `omaha_bomb_pot_priced*{call,fold,raise}`; a changed action is recorded per hand under the receipt of its new action.

## What Was Measured

Bars written and hashed before the v1 build (`l14-bombpot/BARS.md`, sha256 b412832a08cc8d1b060a33bc613011a38f49fa94aa645d040e9d177193966782), the same bars for v2. One build, one grade each (2,502 Horse postflop nodes of 212 people-present bomb pots, seeds 1, 7, 42, live switch rows, memory off; harness 4,000 synthetic spots).

| bar                                                         | v1 (graded 2026-12-03)                | v2 (graded 2026-12-04, build 65c612e7)                              |
| ----------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------- |
| F2 nothing changes out of scope                             | PASS, 0                               | PASS, 0 of 4,287 node-seeds                                         |
| C1 cost law (cold in v2: cache cleared before every decide) | **FAIL** 5.3x / 5.5x                  | PASS 2.15x / 2.08x                                                  |
| D1 direction, D2 no V36/V86 roll in scope                   | PASS, PASS                            | PASS, PASS                                                          |
| H1 the owner's hand                                         | PASS (seat-4 fold -> pot raise 10/10) | PASS (seat-4 fold -> call 10/10; seats 3, 1 fold; river call)       |
| R1 held-out realised, valued changes                        | PASS +9.96 +/- 2.78 bb, n 275         | PASS +6.16 +/- 4.56 bb, n 262 (35 raise changes unvalued)           |
| R2 held-out call-call-fold line                             | **FAIL** -9.26 +/- 3.03 bb, n 44      | PASS +10.10 +/- 5.65 bb, n 23                                       |
| G1 value-only bettor                                        | PASS +0.88 +/- 0.13                   | **FAIL** -1.51 +/- 0.19 bb per spot                                 |
| G2 bluffer                                                  | PASS +3.53 +/- 0.27                   | **FAIL** -1.25 +/- 0.20 bb per spot                                 |
| S1 sizes                                                    | 650 raises, pot raise or cap, legal   | 42 raises (all with equity >= 0.5 against the raising range), legal |

The flag-off check, the slow-tail law and the law tests are in the pull request. Nothing was re-tuned after either grade.

## Prior anchor

- Baseline: break-even. A fold is worth 0 from the decision on; a fold becomes a call only where EV(call) clears 0 by its sampling error, and a call becomes a fold only where it falls below 0 by that error; within the error the rules' action stands. A raise needs EV(call) > 0 and equity of at least one half (plus its error) against the bettor's raising range.
- Population weight: PEOPLE-ONLY rates (people's bomb-pot continue rates and betting shares by street and size, PLO5 two-board hands of the fit week 2026-11-19T23:30Z..2026-11-26T23:30Z; Horse actions never enter the fit), used at full weight. The weight is NOT reduced when people are on the exploitable side of the baseline: a known gap, and the guard harness failure (a bettor who bets everything) is where it shows. The v3 proposal in the lane record replaces the hard betting-share cut with a weighted range.
- Own record: no per-opponent record is read in v2 (the same population read for every bettor; no identity). An opponent's own record dominating once it has a real sample is the v3 proposal, not built.
- No unshown cards: the fit reads public actions and amounts only (people's bets and continues); at decision time the option reads the public state, the deciding Horse's own cards and the engine's band read of each opponent (no hole cards of anyone else).

## Replay

- Replay: NOT RUN (the repository's audited-decision sets carry no bomb-pot decision: the hand audit grades none (audit.mjs skips bomb pots), so off against on is uninformative there; the held-out realised replay of 2,502 real bomb-pot nodes is above and in plo-lead7-01TLQer8/l14-bombpot)
