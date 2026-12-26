# plo6RiverFacingBetIsCompositionPriced: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261209002001_horse_option_register_plo6_river_facing_composition`; switchable `off / shadow / on_shadow / on`. **Evidence NOT MET for PLO6 cash: pre-written bars A1, B1 and D1 failed; A3, D2 and D3 too few to judge (see "What Was Measured").** This file does not authorize switching the option on; it lands as the record of one build and one grade. Switches are made only by the lead through the delivery path.

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. This supersedes the 2026-11-19 "PLO6 never" notes for PLO6 work done under that order. Lead ruling the same day: the river only (the turn stays out until an exact turn evaluation is cheap enough); V58/V59 and the PLO6 paired-board fold are fixed rules in scope to be replaced by priced decisions.

Built 2026-12-08 by PLO lead-16 worker plo6-river-v2 (session 01BNteGa). Successor to `plo6FacingBetIsLinePriced` (v1, PR #12988, NOT MET). Lane record: `plo-lead16-01BNteGa/plo6-river-v2/` (LOG.md; bars `bars/BARS-B.md`, sha256 1637efc61c0a77a9e667ea5ecbe3b94aa419667e19087108a49413b019b7139c, written before the build; results `gradeB/grade.json`, `gradeB/hvhC/score.txt`, `gradeB/cost.log`, `out/flagoffB.log`, `out/mutationsB.log`; composition input `data/comp_*.txt`).

## The Defect It Answers

PLO6 river answers to a wager are taken by category rules (V58/V59 random-hand beat share, the paired-board fold) that read neither the bettor nor the price: Horses fold 73-85% to people's river bets at every size (break-even 20-52%) and win 17.2% of the calls they make (n 58, 24.0% needed). v1 priced the call against the hand-set `plo6V2Spot` range and lost to bluffers. Root cause: `docs/horse-root-causes.d/plo6-river-facing-bet-range-was-hand-set.md`.

## What It Does

PLO6 cash heads-up river facing his bet or his raise of the Horse's bet (`HorsePlo6RiverFacingComposition.ts`): his range is the strength histogram of people's SHOWN river wagers by kind, line and size, each player counted once (`HorsePlo6RiverFacingCompositionTables.json`, `scripts/ops/plo6-river-facing-composition-fit.mjs`; folded or mucked wagers in the weakest bin, uncontested wagers not read), from the first cell that passes the dominance rule (top1 <= 1/3, top3 <= 2/3, >= 5 players), merging line+size -> size -> line -> all, sources PLO6 -> PLO4+PLO5 -> PLO4 -> PLO5. **Read today: PLO6 for first bets of 0.35 pot or less (6 players) and the agg line (6 players); PLO4 people's composition everywhere else (PLO5 and the PLO4+PLO5 pool are one player's play: 93% / 70% of their wagers).** Equity: exact six-card card removal; error: the spread of the equity over the cell's per-player histograms / sqrt(players). A fold becomes the call, or a call the fold, only when P(the alternative is better) >= 0.75 (0.674 SE); where the call is priced the paired-board fold stands aside. Never makes or removes a raise; multiway and the turn are untouched. Receipts `plo6_river_facing_composition_changed` (per hand), `_called`, `_folded`, `_paired_fold_not_run`.

## What Was Measured (graded once, bars written before the build)

v1's node set R_all (24,921 PLO6 cash turn/river facing-wager Horse decisions since 2026-11-20, 0 arm errors), replayed with `server/scripts/audited-node-option-replay.ts`, seeds 1,7,42, memory off, production switch rows plus `plo6EquityBudgetIsMeasured: true` in BOTH arms. Changed: 793 river nodes (fold -> call 638, call -> fold 155), 0 turn nodes; 767 of the 793 face a Horse bettor.

| Bar                                                                                              | Result                                                                                                                                                                                                                                                 | Verdict |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| A1 river over-fold closes (<=0.35 and 0.35-0.6: -10 pts)                                         | <=0.35: 0.765 -> 0.735 (n 34); 0.35-0.6: 0.735 -> 0.441 (n 34)                                                                                                                                                                                         | FAIL    |
| A2 no class below break-even - 0.05                                                              | river <=0.35 0.735 vs 0.235; 0.35-0.6 0.441 vs 0.334; >0.85 0.725 vs 0.504 (0.6-0.85 n 18)                                                                                                                                                             | PASS    |
| A3 without the dominant player                                                                   | river classes n 2-24                                                                                                                                                                                                                                   | TOO FEW |
| B1 value-only bettor, river                                                                      | -29.83 +/- 2.14 bb per changed heads-up node (793)                                                                                                                                                                                                     | FAIL    |
| C1 bluffer, river                                                                                | +20.79 +/- 2.24 (793)                                                                                                                                                                                                                                  | PASS    |
| D1 real cards, all changed                                                                       | -13.59 +/- 3.71 bb (793; Horse bettors 767: -12.16 +/- 3.81)                                                                                                                                                                                           | FAIL    |
| D2 person bettors                                                                                | -55.56 +/- 9.18 (26 < 30)                                                                                                                                                                                                                              | TOO FEW |
| D3 person bettors without the dominant player                                                    | -40.0 +/- 21.7 (5 < 30)                                                                                                                                                                                                                                | TOO FEW |
| E Replay (HVH48-C PLO6)                                                                          | fixed 18; newly wrong 9; changed 30                                                                                                                                                                                                                    | PASS    |
| F flag-off --set full, origin/main vs HEAD (the branch on the merged #12990/#12995/#12988 stack) | 0 differences / 34,254 decisions                                                                                                                                                                                                                       | PASS    |
| G seed stability                                                                                 | the estimate is exact (no seed): 793 / 793 identical verdicts across 5 recomputations, max SD 0                                                                                                                                                        | PASS    |
| H cost (180 real PLO6 river facing nodes)                                                        | tail 1.02, max 1.01, alloc 1.07, alloc tail 1.01                                                                                                                                                                                                       | PASS    |
| T0 river only                                                                                    | 0 changed turn nodes                                                                                                                                                                                                                                   | PASS    |
| I1 measured cells                                                                                | 0 of 793 changed nodes read a dominated cell; cells: plo4 b/vsAgg/all 251, plo6 b/agg/all 157, plo4 b/chk/all 157, plo4 r/vsAgg/all 66, plo4 b/vsAgg/s4 60, plo6 b/all/s1 53, plo4 b/all/s4 34, plo4 r/all/all 8, plo4 r/vsAgg/s1 4, plo45 r/chk/all 3 | PASS    |
| I2 the 0.75 rule                                                                                 | 0 of 793 changed nodes inside the band                                                                                                                                                                                                                 | PASS    |

## Verdict And Why It Failed

NOT MET. The measured composition the rule reads is mostly PLO4 people's (the PLO6 people cells qualify only for small bets and the agg line), and PLO4 people's shown river wagers are far bluffier than the bettors PLO6 Horses face: the PLO4 all-lines bet cell holds 45% of its per-player mass in the weakest bin, against 3% in the (dominated) PLO6 people cell, and 767 of the 793 changed nodes face Horse bettors, whose river bets are 0.2% air. Counting each player once gives a low-volume PLO4 player with one bluff the same weight as a regular; the 0.75 band measures the spread across players, not the gap between the PLO4 population and the bettors actually faced, so it did not stop the calls. Result: it pays value bettors (B1 -29.8, D1 -13.6) while gaining against bluffers (C1 +20.8): the mirror image of v1. The over-fold closed only at 0.35-0.6 pot. Work on this build stopped here (one build, one grade).

For a next build (not done): a composition must describe the bettors the Horse actually faces; with today's PLO6 traffic the only population that qualifies is PLO4 people, which does not. Candidates the lead may rule on: a composition conditioned on the bettor's own shown river record (public, per player), or the rule acting only on people bettors with a PLO6 cell behind it.

## Replay

Scorer-written row (both arms with plo6EquityBudgetIsMeasured; `gradeB/hvhC/score.txt`):

- Replay: fixed 18; newlyWrong 9; changed 30; unchanged 10087; unjudged 3; set HVH48 auditor C PLO6 cash (placed from decisions.csv, meta rebuilt from the Horse's own cards); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 10117 of 10117

## Tests

`aPlo6RiverFacingBetIsPricedOnAMeasuredComposition.law.test.ts` (real nodes bff7bb66 fold -> call and b61ab943 call -> fold, naming the option; a price 0.3 SE inside the error leaves the decision; every cell read passes the dominance rule and the fit counts players once; turn, multiway and PLO5 outside the spot; cost < 3x). Proven to fail with each part removed (no 0.75 margin; dominance not read; wager-counted fit; wiring removed): `out/mutationsB.log`.

## Watch And Rollback

- Not to be trialled on this evidence. If ever trialled: any change outside PLO6 cash heads-up river, any raise made or removed, any error or decision over 50 ms: roll back.

## Prior anchor

- Baseline: people's shown river wager composition, each player counted once, first dominance-passing cell (PLO6, then PLO4+PLO5, PLO4, PLO5); no hand-set prior is read.
- Population weight: PEOPLE-ONLY shown hands (cards with mucked = false only).
- Own record: none (the composition is the population's; no per-opponent read).
- No unshown cards: the deciding Horse's own cards and the public state only. No identity input.

## Off Status

- Off status: dead. Its one grade failed bars A1, B1 and D1. It also borrows PLO4/PLO5 numbers (its shown-hand cells are theirs); superseded by plo6RiverFacingBetIsPricedOnShownHands.
