# omahaFacingBetDefenceIsShownStrengthPriced: Authority For The Live Switch

Evidence NOT MET (one build, one grade, 2026-12-10, PLO lead-17 worker defend-v2; bars written and hashed before any grade run, sha256 b1c94c3e044d9571f71773d44e4f3374280624c910aeed27baf5591ddee74027, which carry defend-v1's bars unchanged, sha256 e3a38c618390269cbc993b73aac2225561f5c1587aa4337476c07c8d0427bb3b). Graded exactly as shipped: every bettor priced alike, Horse-bettor nodes reported apart. Passed: flag-off (0 differences in 34,254), the cost law (ratio 1.37), the minimum (275 changed decisions against people), receipts and scope, the real-hand segments and total (+6,226 bb, n 199), the fold rate by size, river calls after an earlier check-raise (16 to 16 of 34), the simulated bluffer (pooled +38.8 +/- 19.4 bb/100, z +2.00, at the line), Horse-bettor nodes (-9.1 +/- 7.9 bb, n 105, inside tolerance) and the straddle share (0.540 against 0.556, n 1,276). FAILED: the changed decisions judged at showdown (59 fixed against 93 newly wrong; 2 against 9 without the dominant player), the repo hand audit (100 against 129, -944 bb; 5 against 10), the simulated value-only bettor in PLO4 (-13.8 +/- 4.6 bb/100, z -3.00; defend-v1 -22.9) and the replay speed bar against LIVE (p99 598 / 1,881 ms off / on, measured while the grading machine was swapping; against PM 9.8 / 12.1 ms). Not fit for a switch-on and not fit for watch-only (a safety bar, the value-only bettor, failed). Stays OFF.

- Graded-Code: sha256 d583c695f57163d57a885caec38e307a514d8563d3b423a8447af2a728efb539; files server/src/engine/HorseOmahaShownDefence.ts, server/src/engine/HorseOmahaShownDefence.data.ts, server/src/engine/HorseLogic.ts; graded 2026-12-10 on b22cc100e298

## What It Does

PLO4/PLO5 cash, turn and river, heads-up at the node, the Horse facing a bet or raise, inside `omahaFacingBetEv`'s verdict (a call or a fold, never a raise). Every bettor is priced alike (owner rule 8). Default OFF in source (read `=== true`). Successor of omahaFacingBetIsDefendedAtIndifference (PR #13058), built on its head; that option's code and record are untouched.

1. Cell: the strength histogram (8 bins of the share of holdings that beat the shown hand on that board) of people's shown wagers by street, line (first bet / fires again / bet after his own earlier check-raise / raise / check-raise) and size, each player counted once (nobody above 30%), with the delete-one-player jackknife covariance and the spread between players. Fitted on hands before the cut 2026-11-28 00:00Z only (31,596 hands, 57 people, 1,609 shown wagers, 34 cells served, 6 refused). A refused cell falls to its parent, a raise never reads a bet cell, and a bet after his earlier check-raise reads only its own size cell (on the river all of them are refused: the standing verdict stands).
2. Price: the Horse's exact share against each strength bin (river: percentile; turn: exact per-bin counts over every river card).
3. Band: 2 standard errors of this hand's EV: the error of people's mean plus, on plain bets only, the spread between players; his own lifetime shown record moves the weak part only from 30 shown wagers and beyond 2 standard errors.
4. Decision: whole band above the price calls, whole band below folds; a straddle is ranked within the measured row of straddling positions (development nodes only) and continues inside the price-indifference frequency. No draw.

## Prior anchor

- Baseline: break-even. The call is anchored to its own price: the Horse's exact share against each strength bin times people's shown-strength histogram, against the standing omahaFacingBetEv verdict's realization, rake and margin; a straddling band continues at the price-indifference frequency (1 - risk / (risk + reward) of his wager). Where no cell is served (refused to the root, or a bet after his own earlier check-raise whose size cell is refused) the rule does not price the node and the standing verdict stands.
- Population weight: PEOPLE-ONLY shown wagers (no Horse play enters the fit, so a Horse population on the exploitable side cannot shape it), each player counted once and nobody above 30% of a cell, fitted on hands before 2026-11-28 00:00Z; the cell carries its jackknife error and, on plain bets, the spread between players, so the band, not a point fit, decides, and a raise line is never priced looser than what people showed.
- Own record: the bettor's own lifetime shown record moves the histogram's weak part only from 30 shown wagers and beyond 2 standard errors; then his own sampling error is the band (HorseOmahaDefendPrior.omahaDefendRecordRead).
- No unshown cards: the fit reads only hands people showed at showdown; at decision time the rule reads the public state, the bettor's public lifetime counts and the deciding Horse's own cards.

## Receipts

`omaha_shown_defence_priced`, `omaha_shown_defence_band_call`, `omaha_shown_defence_band_fold`, `omaha_shown_defence_indifference_call`, `omaha_shown_defence_indifference_fold`, `omaha_shown_defence_parent_cell`, `omaha_shown_defence_record_read`, `omaha_shown_defence_changed`. With the option off none fires.

## Rollback

Set this option off (one switch row, lead only). Nothing else changes.

## The One Grade (2026-12-10)

Bars `defend-v2/grade/BARS.md` (hash above), scorer hashes `defend-v2/grade/SCORER.sha256`, results `defend-v2/grade/out/SCORE-live.txt`, `SCORE-pm.txt`, `defend-v2/grade/spar/` (lane folder `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/`). Instrument: the memory-on replay with the as-of lifetime HUD, seeds 101 to 103, of the recorded Horse turn / river decisions facing a wager in hands created at or after the hold-out cut 2026-11-28 00:00Z through 2026-12-10 06:00Z (3,446 nodes, 2,320 against a person, 0 errors), against LIVE and PM. Nothing of the hold-out was used to build.

| bar                                                          | measure                              | against LIVE                                                              | verdict        | against PM                                      |
| ------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------- | -------------- | ----------------------------------------------- |
| B1 flag-off                                                  | 10e2dd9a9ae vs b22cc100e29, full set | 0 differences in 34,254                                                   | PASS           | same code                                       |
| B2 speed                                                     | cost law; replay ms off / on         | ratio 1.37; p50 5.42 / 6.94, p99 597.66 / 1,881.36 (n 1,600)              | **FAIL** (p99) | p99 9.78 / 12.08 PASS                           |
| B3 showdown, with / without the dominant player              | changed person nodes judged          | 59 fixed, 93 newly wrong / 2, 9                                           | **FAIL**       | 34 / 37 FAIL; 3 / 1 thin                        |
| B3r hand audit, with / without                               | changed nodes priced                 | 100 / 129 (-943.9 bb) / 5 / 10                                            | **FAIL**       | 73 / 56 PASS; 2 / 4 thin                        |
| B4 value-only bettor                                         | option's Horses vs live, bb/100      | PLO5 -9.1 +/- 7.6 (z -1.20); PLO4 -13.8 +/- 4.6 (z -3.00)                 | **FAIL**       | not run                                         |
| B5 bluffer                                                   | pooled                               | PLO5 +32.7 +/- 29.9; PLO4 +43.2 +/- 25.4; pooled +38.8 +/- 19.4 (z +2.00) | PASS           | not run                                         |
| B6 dominant player before Dec 4 / from Dec 4 / everyone else | bb per valued changed decision       | +45.0 +/- 20.8 (n 150) / -9.7 +/- 29.3 (n 34) / -12.7 +/- 10.9 (n 15)     | ok / ok / ok   | -31.9 +/- 29.0 (n 72) FAIL / +13.5 (n 19) / n 7 |
| B6 total                                                     | sum over valued decisions            | +6,226.1 bb (n 199)                                                       | PASS           | -1,777.8 bb (n 98) FAIL                         |
| B7 fold rate by size                                         | on / indifference                    | 0.13 / 0.22, 0.44 / 0.34, 0.61 / 0.48, raise 0.70 / 0.56                  | PASS           | same                                            |
| B8 river calls after his earlier check-raise                 | calls of 34 nodes                    | 16 to 16                                                                  | PASS           | 23 to 23 PASS                                   |
| B9 minimum                                                   | changed person nodes                 | 275 (263 fold to call, 12 call to fold)                                   | PASS           | 152                                             |
| B10 receipts                                                 | changed without the receipt          | 0                                                                         | PASS           | 0                                               |
| A2 Horse bettors                                             | bb per valued changed decision       | -9.10 +/- 7.92 (n 105; 152 changed of 1,126)                              | PASS           | +4.0 +/- 8.9 (n 47)                             |
| A3 straddle share                                            | defended vs indifference             | 0.540 vs 0.556 (n 1,276; person 0.540 vs 0.551, n 843)                    | PASS           | same                                            |

Hand 66675616 (reported, not a bar): the river node facing the raise is priced and the option calls it (`omaha_shown_defence_band_call`, `omaha_shown_defence_record_read`); live folded.

What the result says. The three verified causes are fixed at the source: straddles are defended at the frequency (0.54 against 0.56, where defend-v1 called 0.83), raise lines are no longer looser than people showed (river calls after a check-raise unchanged at 16 of 34; defend-v1 18 to 33), and the value-only loss fell from -22.9 to -13.8 bb/100. The added calls still lose at showdown more often than they win and still pay a value-only bettor in PLO4: the remaining fold-to-call changes are mostly against the dominant player, whose betting range since Dec 4 is value-heavy (lane worker woowoo-deep: the hands the Horses folded to his turn and river bets since Dec 4 have negative call value at every node), so folding there was right.

## Replay

- Replay: NOT RUN (the audited-decision-replay scorer has no placed audit set on the grading machine; the changed decisions were priced with the repo PLO hand audit library instead, bar B3r above: 100 fixed, 129 newly wrong of 229 priced)

## Off Status

- Off status: dead. Its one grade (2026-12-10) was NOT MET.
