# plo6EquityBudgetIsMeasured: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261208220734_horse_option_register_plo6_equity_budget_is_measured`; switchable `off / shadow / on_shadow / on`. **Evidence MET for PLO6 cash on the lane's real-node grade (every pre-written bar passed; see "What Was Measured").** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully. This supersedes the 2026-11-19 "PLO6 never" notes (HorseOmahaOptionGameScope.ts header, HorsePlo45High.ts, omahaCheapCallEquityIsNodeKeyed.md) for PLO6 work done under that order.

Built 2026-12-08 by PLO lead-16 worker plo6-bluff (session 01BNteGa). Lane record: `plo-lead16-01BNteGa/plo6-bluff/` (LOG.md; bars `BARS-NOISE.md`, sha256 1a0032bf1135429cb00dbdf049970bb74563f039320b701812b40ff39c605cc1, written before the build; results `out/gradeNoise.json`, `out/gradeNoise-seeded.json`, `out/measure-noise.json`, `out/timing.json`).

## The Defect It Answers

PLO6 has the smallest Monte Carlo budget of any game (`variantInfo`: 120 samples; PLO5 170, PLO4 220, NLH 450), set by hand for a millisecond budget and never measured against PLO6's margins. On 1,526 real PLO6 person-present Horse facing-bet nodes (30 days to 2026-12-08, the Horse's own cards, against random opponents) the estimate's SD was 0.040 median at 120 samples (flop 0.042, turn 0.040, river 0.037), 0.057 at the governor's 60-sample floor, 0.024 at 360. Nodes whose |equity - price| is within 2 SD: 112 at 60 samples, 51 at 120, 27 at 240, 17 at 360, 14 at 480. In the lane audit re-seeding the estimates alone changed 217 of 1,000 PLO6 mirror pairs.

## What It Does

PLO6 high cash (one board, no bomb pot, not hi-lo, not fixed limit, not a tournament), every postflop decision: the decision runs at equity depth `PLO6_EQUITY_BUDGET_DEPTH` = 2.5 through the equity-depth bracket the second look already uses (`HorseLogic.decideCaptured`, `HorseEval.setEquityDepth`), so every Monte Carlo estimate of the decision draws 2.5x its samples (300 instead of 120); the load governor still applies after the multiplier, and a second look keeps its own depth. Budget only: no rule, bar, range or price changes. Per-hand receipt `plo6_equity_budget_measured` (acted receipt). Determinism (the same node gets the same sample) is `horseEstimatesAreSeededPerNode`'s, which already covers PLO6. Why 2.5: measured decision cost vs depth 1 on 300 real PLO6 postflop nodes: depth 2 median 1.20 / p99 1.87, depth 3 1.45 / 3.08, depth 4 1.65 / 3.46; 2.5 is the largest depth under the 3x relative-cost law.

## Own Option, Or The Seeded Option Plus A Budget

Both are needed, and they are different things. The seeded option removes stream dependence but not the error; the budget removes error. Graded together (reported, no bar): with `horseEstimatesAreSeededPerNode` on in every arm, nodes whose fold/continue depends on the stream are 9 / 9 / 7 (off / on / 20x: class-A dice only), and the budget still fixes 505 node-seeds against 164 newly wrong relative to the seeded 20x reference. The seeded option never changes the budget, so the budget is this separate PLO6 option; with both on, a PLO6 node is decided the same way every time on a 2.5x sample.

## What Was Measured (graded once, bars written before the build)

Grade: 1,526 real PLO6 postflop Horse facing-bet nodes (849 hands, person-present, 30 days, the Horse's own cards: 1,650 shown at showdown plus 442 read from ca_hand_facts for Horse accounts only), memory off (replayAt), live hybrid cash profile, 30 node-mixed seeds, arms OFF / ON / REF (the same model at depth 20), `EQUITY_GOVERNOR=off`, code e27a08ef + this change (decision code identical after the rebase onto 9436288c; main's intervening commits touch NLH and PLO4/PLO5 options only).

| Bar                                                              | Result                                                                                                                   | Verdict |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------- |
| N1 flag-off, set full, origin/main 9436288c vs HEAD 0aff235da4d3 | 0 differences in 34,254 decisions (17,127 states x 2 seeds, 1,600 of them PLO6 cash)                                     | PASS    |
| N2 cost (per-node ON/OFF over 30 seeds)                          | median 1.42, p99 2.19 (limit median 2.0, p99 3); worst single ON decision 22.4 ms (limit 50)                             | PASS    |
| N3 no-harm vs the REF modal fold/continue                        | fixed 405, newly wrong 142 of 45,780 node-seeds; without the most frequent person (680 nodes): fixed 185, newly wrong 62 | PASS    |
| N4 stream-dependent nodes (fold/continue varies over 30 seeds)   | OFF 138, ON 65 (limit 0.8 x 138 = 110); REF 27                                                                           | PASS    |
| N5 scope                                                         | 0 changes and 0 receipts at 5,686 PLO4/PLO5 token nodes (3 seeds); preflop out of scope (law)                            | PASS    |
| N6 receipt and guard                                             | 45,780 receipts in 45,780 ON decisions; law fails with the wiring removed                                                | PASS    |
| Minimum sample                                                   | 1,526 nodes (>= 300)                                                                                                     | PASS    |

By street (fixed / newly wrong): flop 207 / 89, turn 198 / 53, river 0 / 0 (river decisions here do not move with the sample).

Limits: memory off (no opponent reads); the reference is the same model at 20x, not realised chips; facing-bet nodes only (first-to-act and checked-to nodes were not graded); the nodes are where a Horse's cards are known (showdown hands plus the heads-up river nodes read for the river-bluff grade), so they lean to hands that reached showdown; the pre-build SD measurement is against random opponents, not the engine's banded ranges.

## Replay

- Replay: NOT RUN (the option changes no strategy, only how many samples each estimate draws; the audited PLO hand sets hold no PLO6 nodes, and its bars grade it on real PLO6 nodes against the same model at 20x)

## Tests

`aPlo6EquityBudgetIsMeasured.law.test.ts` (real PLO6 node of hand 58466632: 2.3-2.5x Monte Carlo samples, receipt per decision, PLO5 / tournament / preflop identical, cost < 3x). Proven to fail with the wiring removed.

## Watch And Rollback

- If trialled: any receipt outside PLO6 cash postflop, any slow-tail breaker trip, or a decision over 50 ms: roll back.

## Prior anchor

- Baseline: the serving policy itself (its own prices and estimates); no new range, no new price.
- Population weight: none read by the option.
- Own record: none.
- No unshown cards: the deciding Horse's own cards and the public state only; no identity input.
