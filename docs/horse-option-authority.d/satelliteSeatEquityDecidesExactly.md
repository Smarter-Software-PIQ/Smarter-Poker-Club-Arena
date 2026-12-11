# satelliteSeatEquityDecidesExactly: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; shadow cap). Registered by migration `20261210115124_horse_option_register_satellite_seat_equity_decides_exactly`. **Evidence NOT MET for switch-on** under the repository's bar: there is no replay on real audited decisions (no audited set holds satellite decisions). Its lane record is complete: the one pre-registered lane grade (2026-12-10, 5:53 to 5:58 AM Chicago, real satellite end-games re-dealt, Horse-vs-Horse) passed every bar B1 to B11, speed included (median on/off 0.75, p99 2.71 against the bar of 3), with decisions identical to `satelliteSeatEquityDecidesOnce` and to `satelliteSeatEquityDecidesBeforeChips` on every node. No people evidence; no satellite has been played by people since the seat-line change. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-sat3 (branch `agent/plo-lead17/nlh-sat3-seat-equity-exact`, grade commit `dff9001c20`). It is the successor of `satelliteSeatEquityDecidesOnce` (worker nlh-sat2: every bar passed but speed, p99 3.61 against 3), which is held OFF-ONLY (superseded) as the second record; the first record, `satelliteSeatEquityDecidesBeforeChips` (worker nlh-sat), stays OFF-ONLY too. Their commits sit below this option's in the branch history.

## Why Once Was Slow In Its Tail

The 67 decisions past Once's 99th percentile were seat holders facing an all-in (60) or opening (7) where the production path answers from the Nash chart with no equity at all (off 0.76 ms over three seeds), while the seat frame's settled range-equity estimate still drew deals, up to 3,000, before its certain interval could settle the verdict (on 3.1 ms).

## What It Does

The same decisions as `satelliteSeatEquityDecidesOnce` (see that file and `satelliteSeatEquityDecidesBeforeChips.md` for the seat-equity model, the context completion and the scope), with each HEADS-UP preflop range-equity estimate of the seat frame (the all-in call's first scenario, the first-in jam's widest caller) taken exact first:

- `HorseHoldemPreflopExactEquity` holds, for every pair of the 169 classes (hero H, villain V), the integer S(H, V): over every villain combo of V sharing no card with one combo of H, and every one of the C(48, 5) = 1,712,304 boards, 2 for a win and 1 for a tie. Full enumeration, no sampling (`server/scripts/holdem-preflop-exact-equity-gen.ts`, and its C twin `holdem-preflop-exact-equity-twin.c` that made the integers: 14,365 rows computed on the Mac, 3,780 of them recomputed independently on another machine and compiler, byte-identical; the generator re-checks the exact symmetry on every cell pair and re-enumerated 8 random pairs with the engine's own evaluator: all equal).
- Every combo of a class is a suit permutation of every other and a class is closed under suit permutations, so the table gives the exact equity of the Horse's OWN two cards, card removal included: against a range weighting each compatible combo by its class weight, as holdemRangeEquity's draws do, it is sum w(V) S(H,V) / (2 x 1,712,304) / sum w(V) n(H,V). That is the number the seeded Monte Carlo estimates (its expectation).
- Where every value the settled estimate can land on, the exact equity +/- 5 standard errors of its draws (a draw scores 0, 1/2 or 1, so the standard error is at most sqrt(e(1 - e)/3,000)), gives one verdict, that verdict is final and nothing is drawn. Elsewhere (the band straddles the verdict line) and for every multiway estimate, Once's settled estimate decides unchanged. An estimate lands outside its 5-sigma band on one side about once in 3.5 million (normal tails); the replay found no such case.
- A card the draws cannot place (in the replay, a re-dealt ten written '10') has no exact equity either: the decision is then exactly Once's (the all-in call is unpriced and the decision keeps its paths). The first probe of this build had read '10' as T and differed from Once on one node; fixed at the source before the bars.
- The lane's earlier reference table (`ref/equity169.tsv`, sampled) differs from the exact one by 0.0018 on average and up to 0.0094; it was not used by the engine and stays unchanged in the grader (B5), as the bars require.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-sat3/`: `BARS.md` (sha256 `72dc19fb62444aa7989fbd6173511b8fee9ab6487e0c61e470fb7ffda9cd6212`) applies nlh-sat2's bars B1 to B11 unchanged (`BARS-nlh-sat2.md` sha256 `7d0ea13f...`, `BARS-nlh-sat.md` sha256 `9bbe23b2...`: the same job, seeds, classes, driver and grader byte for byte), with the identity bar B11 checked against both predecessors. Run `job/runs/grade-dff9001c20/`, shards one after another at nice 10. Timing method (B9): the replay driver's wall time (`performance.now()`) around `HorseLogic.decide`, summed over seeds 1, 7 and 42, per node, the on arm over the off arm, classes A and C (n 6,631); arms run per node in the order off, on, once, graded.

| bar                                                   | result                                                                                                                                                                                             |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 flag-off                                           | full set, origin/main c7967faa4c4 against the grade commit: 0 differences in 34,254 decisions (action, amount, full JSON, receipts). PASS                                                          |
| B2 safety                                             | 0 arm errors; 0 of 323 control decisions changed. PASS                                                                                                                                             |
| B3 fidelity                                           | off arm reproduces 1,991 of 2,102 recorded actions on real cards (94.7%). PASS                                                                                                                     |
| B4 locked seat-at-risk calls folded (at least 80%)    | 298 of 334 (89.2%); 13 new events 135/157, AUDIT2's 15 163/177; multiway 208/240, heads-up 90/94. PASS                                                                                             |
| B5 seat equity of changed calls/folds                 | n 170 (58 nodes): +0.113 +/- 0.018 seats each (plain Malmuth-Harville +0.070 +/- 0.013); 139 fixed, 15 newly wrong. PASS                                                                           |
| B6 gate under the line                                | fired at 0 non-holder nodes. PASS                                                                                                                                                                  |
| B7 first-in jams under the line (at least 95% of off) | 724 against 723 of 2,101 (100.1%). PASS                                                                                                                                                            |
| B8 context complete                                   | 11,153 of 11,153 satellite hands with the option on (1,590 off). PASS                                                                                                                              |
| B9 speed (classes A and C, n 6,631)                   | median on/off 0.749 (bar 1.5), p99 2.705 (bar 3), slowest on 72.4 ms against 3 x slowest off 42.9 ms. PASS                                                                                         |
| B10 guard tests and cost law                          | law tests 25 of 25 before the grade (this option's 6, Once's 6, the graded option's 9, the cost law's 3; table, identity on all 169 classes); cost law 0.72 telemetry off, 0.71 on (limit 2). PASS |
| B11 identity with Once and the graded option          | 0 differences in 12,168 satellite and 323 control nodes against each (action, amount, per-seed actions), 0 errors. PASS                                                                            |

## Prior anchor

- Baseline: the finishing-order model of the event's own award ladder on the real stacks and the blind runway; with seat equity flat, the chip price on the same scenarios (unchanged from Once).
- Population weight: none. No population rate is fitted.
- Own record: not read by the gate; the ranges in the pot are the engine's existing range tables.
- No unshown cards: none read. The exact table is pure combinatorics; the grade's cards are re-dealt from cards nobody showed.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 12,168 re-dealt satellite decisions and 323 control decisions)

## Tests

`server/src/engine/aSatelliteSeatEquityDecidesExactly.law.test.ts`, `server/src/engine/aSatelliteSeatEquityDecidesExactlyIsFast.law.test.ts`, `server/src/engine/aSatelliteSeatEquityDecidesOnce.law.test.ts`, `server/src/engine/aSatelliteSeatEquityDecidesBeforeChips.law.test.ts`.
