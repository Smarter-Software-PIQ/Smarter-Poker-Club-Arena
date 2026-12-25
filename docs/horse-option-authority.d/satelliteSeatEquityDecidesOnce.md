# satelliteSeatEquityDecidesOnce: Authority For The Live Switch

**State: OFF-ONLY (superseded 2026-12-10 by `satelliteSeatEquityDecidesExactly`, worker nlh-sat3: the same decisions on every node of the same grade set, the heads-up equity exact first, every bar passed including speed; migration `20261210115124` holds this option off-only).** Before that: OFF (ships dark; default OFF in source, read `=== true`; shadow cap). Registered by migration `20261210094115_horse_option_register_satellite_seat_equity_decides_once`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10, 3:45 to 3:49 AM Chicago) made decisions identical to the graded `satelliteSeatEquityDecidesBeforeChips` on every node (12,168 satellite replicas and 323 controls), so it passed every decision bar that option passed, and it passed the speed median (on/off 0.80, bar 1.5) and the max clause, but failed the speed tail: p99 3.61, bar 3. The grade is a simulation (real satellite end-games re-dealt), Horse-vs-Horse only, with no people evidence. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-sat2 (branch `agent/plo-lead17/nlh-sat2-seat-equity-fast`, grade commit `e2e07990fa8`). It is the successor of `satelliteSeatEquityDecidesBeforeChips` (worker nlh-sat, graded the same night, Evidence NOT MET on speed), which stays registered as the record and is held OFF-ONLY (superseded): its commits are the three below this option's in the branch history.

## Why The Graded Option Was Slow

Profiled at the locked call spots of its cost law: off 0.42 ms per decision, graded on 1.12 ms.

1. The production decision at those spots is answered by the Nash call against a lone jam before the tournament all-in call price runs, so it computes no range equity: there were no production scenarios to reuse. The gate built the all-in call scenarios itself, a full 3,000-draw range-equity estimate (2,400 per scenario multiway): about 0.8 ms.
2. Its verdict was final, yet it asked the whole rest of the decision again only for a think time (about 0.4 ms), and that think time belonged to the action it replaced (a fold timed like the call the rest of the decision would have made: a timing tell).

## What It Does

The same decisions as `satelliteSeatEquityDecidesBeforeChips` (see that file for the two defects and the seat-equity model), with the cost removed at the source:

- Decided once. Where the seat-equity verdict answers (a seat holder facing a preflop all-in, or folding a first-in jam that risks the seat), the decision is returned without asking the rest of the decision again. Its think time is computed for the FINAL action by the producer the end of `decide` uses (`HorseLogic.satelliteFinalThinkTime`: the public action time where `horseActionTimeIsPublicOnly` is on, else `computeThinkTime`).
- Settled estimates. The seat equities of fold, win and loss are priced first (they do not depend on the estimate). Each range-equity estimate then runs as `holdemRangeEquityUntilSettled`: holdemRangeEquity's seeded draws in the same order, and every 64 draws the interval the FULL estimate must land in, whatever the remaining draws are, is checked against the verdict; once both ends give the same verdict the rest is skipped. The verdict is monotone in each scenario's equity (winning never leaves less seat equity than losing; the chip price used where seat equity is flat grows with the equity), so an early stop gives exactly the verdict the full estimate gives; a complete run is exactly holdemRangeEquity's number. The first-in jam's caller-range estimate is settled the same way.
- Context completion from the provisional award plan, the scope (seat holders near the seats, entry closed) and the receipts are those of the graded option; the per-hand receipt `satellite_seat_equity_decided` now names this option (the graded option is OFF-ONLY).
- With both options on, the graded option's frame runs.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-sat2/`: `BARS.md` (sha256 `7d0ea13f4de446b8368a936d747c3ebffb7fe0042b4f33e392e79d8958b49512`) applies nlh-sat's bars B1 to B10 unchanged (`BARS-nlh-sat.md`, sha256 `9bbe23b23ad37c4eb24041516ca6a9c3b20b467264ec1f6c55e2aaf7dbe63a52`, the same job, seeds, classes and grader) and adds B11, decision identity with the graded option in the same replay. Run `job/runs/grade-e2e07990fa/`. Shards ran one after another (the lead's Mac load rule) where nlh-sat's ran two in parallel.

| bar                                                   | result                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| B1 flag-off                                           | full set, origin/main ade5a9b1c59 against the grade commit: 0 differences in 34,254 decisions. PASS                                   |
| B2 safety                                             | 0 errors; 0 of 323 control decisions changed. PASS                                                                                    |
| B3 fidelity                                           | off arm reproduces 1,991 of 2,102 recorded actions on real cards (94.7%). PASS                                                        |
| B4 locked seat-at-risk calls folded (at least 80%)    | 298 of 334 (89.2%); 13 new events 135/157, AUDIT2's 15 163/177; multiway 208/240, heads-up 90/94. PASS                                |
| B5 seat equity of changed calls/folds                 | n 170 (58 nodes): +0.113 +/- 0.018 seats each (plain Malmuth-Harville +0.070 +/- 0.013); 139 fixed, 15 newly wrong. PASS              |
| B6 gate under the line                                | fired at 0 non-holder nodes. PASS                                                                                                     |
| B7 first-in jams under the line (at least 95% of off) | 724 against 723 of 2,101 (100.1%). PASS                                                                                               |
| B8 context complete                                   | 11,153 of 11,153 satellite hands with the option on (1,590 off). PASS                                                                 |
| B9 speed (classes A and C, n 6,631)                   | median on/off 0.80 (bar 1.5) PASS; p99 3.61 (bar 3) FAIL; slowest on 29.4 ms against slowest off 72.7 ms (max clause) PASS. FAIL      |
| B10 guard tests and cost law                          | law tests 18 of 18 (the successor's 6, the graded option's 9, the cost law's 3); cost law 1.18 telemetry off, 1.19 on (limit 2). PASS |
| B11 identity with the graded option                   | 0 differences in 12,168 satellite and 323 control nodes (action, amount, per-seed actions over seeds 1, 7, 42), 0 errors. PASS        |

After the grade, one change touching timing only (no decision), forced by the repository's timing laws (a Horse's think time has one producer): the graded commit timed the final action with its own copy of the timing step; the landed code moves decide's timing step body unchanged into `HorseLogic.timingStep` and the satellite frame calls it. Re-checked on the landed commit: flag-off 0 differences in 34,254 decisions (action, amount, full decision JSON, receipts), the law's identity on 588 spot decisions, and identity with the graded option on a 273-node probe of the grade set (0 differences). Speed was not re-measured (one grade).

The speed tail: the 67 decisions past the 99th percentile are 60 class A (40 folds, 20 calls decided by the gate) and 7 class C. Off decides them in 0.76 ms (median, three seeds: the Nash chart answers with no equity at all), on in 3.1 ms: the seat equities and a range-equity estimate that runs to (or near) its end because it sits near the verdict's threshold, or a second multiway estimate. In the same replay the graded option measured median 1.63 and p99 5.26 (its own grade: 1.63 and 10.8).

## What A Successor Needs

The tail is the cost of any range-equity estimate where production makes none. A successor that keeps these decisions identical must price those spots without Monte Carlo where the verdict allows it (for example exact class-against-range equity tables bounding the estimate before it runs) or move the estimate off the decision path. Not built here: one build, one grade. Built as `satelliteSeatEquityDecidesExactly` (see its file).

## Prior anchor

- Baseline: the finishing-order model of the event's own award ladder on the real stacks and the blind runway; with seat equity flat, the chip price on the same scenarios.
- Population weight: none. No population rate is fitted.
- Own record: not read by the gate; the ranges in the pot are the engine's existing range tables.
- No unshown cards: none read. The gate uses public stacks, the award ladder and the Horse's own cards; the grade's cards are re-dealt from cards nobody showed.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 12,168 re-dealt satellite decisions and 323 control decisions)

## Tests

`server/src/engine/aSatelliteSeatEquityDecidesOnce.law.test.ts`, `server/src/engine/aSatelliteSeatEquityDecidesExactlyIsFast.law.test.ts` (this option's cost law until it was held OFF-ONLY; it now names the successor), `server/src/engine/aSatelliteSeatEquityDecidesBeforeChips.law.test.ts`.

## Off Status

- Off status: dead. Locked off-only: Evidence NOT MET on speed (B9 p99 3.61 against 3; median 0.80 passed); superseded by satelliteSeatEquityDecidesExactly.
