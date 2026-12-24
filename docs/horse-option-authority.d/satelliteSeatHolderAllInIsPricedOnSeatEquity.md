# satelliteSeatHolderAllInIsPricedOnSeatEquity: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; shadow cap). Registered by migration `20261210065730_horse_option_register_satellite_all_in_priced_on_seat_equity`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10) passed every bar except T4 (locked seats' calls that put the seat at risk: 24 of 34 folded, 70.6%, bar 80%). The grade is in-sample for the option's rule and there is no people evidence. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-phase2 (branch `agent/plo-lead17/nlh-phase2-satellite`, grade commit `e7268601719`). It is the successor of `satelliteAllInIsPricedOnSeatEquity`; that file holds the defect, the measurements and the first grade.

## What It Does

The same seat price (`satelliteSeatBubbleFactor`: loss over gain of the Horse's prize equity in the event's award ladder, Malmuth-Harville on the context's stack vector, 1..5), read only by a stack that holds a seat now: its place in the context's stack vector is inside the seats, ties counted against it, the rule `satelliteRead` uses. A stack under the seat line keeps the chip price it had, because waiting cannot give it a seat. Read by the Nash call against a lone jam, the all-in call price before and after the flop, and the ante-aware open jam. Where the context cannot price or place the stack, the owner declines and the satellite read decides.

Receipts: `satellite_seat_holder_all_in_priced_seen`, `satellite_seat_holder_all_in_price_declined_seen`, per hand `satellite_seat_holder_all_in_priced_decided`.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-phase2/`: `BARS-S2.md` (sha256 `eeed357b87325174946085c702783eedc79c28ecbfd0a55b4003a72717f04065`), `job/runs/gradeS2-e726860171/`. The same 886 satellite nodes and 4,118 control nodes as the first build. The bars disclose that the rule was chosen after the first build's grade on these nodes.

| bar                                                       | result                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| T1 safety                                                 | 0 errors; 0 changed control decisions. PASS                                                                                     |
| T2 fidelity                                               | the off arm reproduces 96.9% of 228 recorded calls of an all-in. PASS                                                           |
| T3 under the seat line                                    | 0 changed decisions at 379 nodes that are not seat holders; 28 of 28 calls kept. PASS                                           |
| T4 locked seats' seat-at-risk calls folded (at least 80%) | 24 of 34 (70.6%). FAIL                                                                                                          |
| T5 seat equity of the changed calls                       | n 47: +0.075 +/- 0.015 seats each (real equity 47.7%, chip price 41.6%, seat price 65.3%; 1.46 bb of chips given up each). PASS |
| T6 fixed / newly wrong                                    | 31 / 4. PASS                                                                                                                    |
| T7 by seat state                                          | locked n 22 +0.026 +/- 0.007; near the line n 19 +0.148 +/- 0.029. PASS                                                         |
| T8 flag-off                                               | see the PR                                                                                                                      |
| T9 cost                                                   | replay median 0.81, p99 1.38; cost law 1.07. PASS                                                                               |

It changed 111 of 886 decisions, all at seat holders: 81 calls of an all-in became folds, 27 first-in jams or raises became folds (counted, not graded: a jam is seen only when it was called), 3 others. Of the locked seats' calls that keep the seat even if lost, 21 of 32 were kept. The 10 seat-at-risk calls it kept are at the factor's cap of 5, where a premium hand still clears the price, or have more than one opponent in the pot.

Limits: Horse-vs-Horse only; cards are known only where shown, so the set holds calls and called jams, not folds; in-sample for the seat-holder rule; the recorded stage of 4,763 of the 5,581 satellite hands is `context_incomplete`, so the live satellite read itself is active only in the end game.

## Prior anchor

- Baseline: the Malmuth-Harville prize equity of the event's own award ladder on the context's stack vector; a factor of 1 is the chip price of the equilibrium tables the three owners already read.
- Population weight: none. No population rate is fitted and nothing measured on Horses or on people enters the price, so there is no weight to reduce when a population is on the exploitable side of the baseline.
- Own record: not read by this price. An opponent's record enters only through the owners that already read it (the jam and call range tables), unchanged.
- No unshown cards: none read. The price uses public stacks, the award ladder and the Horse's own cards; the grade used only cards shown at showdown.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 886 recorded satellite nodes, option on against off, 111 changed, and 4,118 control nodes, 0 changed)

## Tests

`server/src/engine/aSatelliteAllInIsPricedOnSeatEquity.law.test.ts` (both options), `server/src/engine/aSatelliteAllInIsPricedOnSeatEquityIsFast.law.test.ts`.

## Off Status

- Off status: dead. Its one grade failed T4 (24 of 34 locked seats folded, bar 80%).
