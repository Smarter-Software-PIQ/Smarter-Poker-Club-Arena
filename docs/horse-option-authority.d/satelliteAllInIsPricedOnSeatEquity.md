# satelliteAllInIsPricedOnSeatEquity: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; shadow cap). Registered by migration `20261210065730_horse_option_register_satellite_all_in_priced_on_seat_equity`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10) failed bars S3 and S4. It makes a stack under the seat line fold calls and jams it must make. Its successor is `satelliteSeatHolderAllInIsPricedOnSeatEquity`. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-phase2 (branch `agent/plo-lead17/nlh-phase2-satellite`, grade commit `1580412773e`) on the owner's order of 2026-12-09 11:12 PM Chicago for a full audit of No Limit Hold'em tournaments.

## The Defect It Answers

`payJumpBubbleFactor` declines every satellite, so the three hold'em all-in owners that read it price a satellite all-in at bubble factor 1, plain chips: the Nash call against a lone jam (which answers before the V37 locked-seat rule is reached), the tournament all-in call price `holdemTournamentAllInCallIsPriced` (which can turn the V37 fold back into a call) and the ante-aware open jam. Measured on the 15 Horse-only satellites that started after the seat-line change (#13005), Dec 8 10 PM to Dec 9 10 PM Chicago, 5,581 hands: seats locked by `satelliteRead`'s own definition (rebuilt from the field's stacks) faced an all-in 253 times and called 27.7%; when the call cost 30% or more of the stack they called 13.6% (n 147), at 12 to 30% they called 35.4% (n 79); 31 of the calls put the seat itself at risk, in 13 of the 15 events; 6 locked seats busted and 7 lost half their stack in 1,778 locked seat-hands. Root cause: `docs/horse-root-causes.d/satellite-all-ins-were-priced-in-chips.md`.

## What It Does

Scope: No Limit Hold'em satellites with a trusted context, more players left than seats and more than two left, a field of 60 or fewer. `satelliteSeatBubbleFactor` (HorseLogic.ts) prices risking the chips against the player who can win them in the event's own award ladder (equal seats and the left-over place): the Horse's prize equity now, after winning and after losing, by Malmuth-Harville on the context's stack vector with common random numbers, as loss over gain clamped to 1..5. Where neither outcome moves the equity by 0.2% of a seat, chips decide. Read by the Nash call against a lone jam, the all-in call price before and after the flop, and the ante-aware open jam; the no-ante charts do not answer in scope. Where the context cannot price it (no stack vector, ladder or identity) the owner declines and the satellite read decides; it never assumes chips. This option prices every stack, including one under the seat line.

Receipts: `satellite_all_in_seat_priced_seen`, `satellite_all_in_seat_price_declined_seen`, per hand `satellite_all_in_seat_priced_decided`.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-phase2/`: `BARS-S.md` (sha256 `c1a1bea492d9286e48c3e89518f2a0cedfd4938b4670b1f4b8f35700d0d26b13`), `job/runs/gradeS-1580412773/`. 886 Horse decisions with shown cards in the end game of the 15 satellites (the recorded stage is complete only there) and 4,118 control nodes; the field's stack vector and the award ladder rebuilt per hand; seeds 1, 7, 42. No person has played a satellite hand since the change, so there is no people evidence.

| bar                                                   | result                                                                                                                                                                              |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1 safety                                             | 0 errors; 0 changed control decisions; a declined receipt on 2 control nodes (person-present satellite hands with no rebuilt context), which the bar's wording did not allow. NOTED |
| S2 fidelity                                           | the off arm reproduces 96.9% of 228 recorded calls of an all-in. PASS                                                                                                               |
| S3 locked seats' calls folded (at least 80%)          | 35 of 66 (53%). FAIL (the bar did not separate calls that keep the seat even if lost)                                                                                               |
| S4 calls of stacks under the line kept (at least 85%) | 12 of 28 (43%); 50 first-in jams of stacks under the line became folds. FAIL                                                                                                        |
| S5 seat equity of the changed calls                   | n 51: +0.081 +/- 0.016 seats each. PASS                                                                                                                                             |
| S6 fixed / newly wrong                                | 34 / 5. PASS                                                                                                                                                                        |
| S7 by seat state                                      | locked n 22 +0.026 +/- 0.007; near the line n 19 +0.148 +/- 0.029. PASS                                                                                                             |
| S8 flag-off                                           | see the PR                                                                                                                                                                          |
| S9 cost                                               | replay median 0.92, p99 2.26; cost law 1.0 to 1.13. PASS                                                                                                                            |

Why it failed: the Malmuth-Harville factor is above 1 for a stack under the seat line (it loses its whole equity by busting and gains less by doubling), and the model has no blinds, so it tells a short stack to fold while it blinds out.

## Prior anchor

- Baseline: the Malmuth-Harville prize equity of the event's own award ladder on the context's stack vector; a factor of 1 is the chip price of the equilibrium tables the three owners already read.
- Population weight: none. No population rate is fitted and nothing measured on Horses or on people enters the price, so there is no weight to reduce when a population is on the exploitable side of the baseline.
- Own record: not read by this price. An opponent's record enters only through the owners that already read it (the jam and call range tables), unchanged.
- No unshown cards: none read. The price uses public stacks, the award ladder and the Horse's own cards; the grade used only cards shown at showdown.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 886 recorded satellite nodes, option on against off, 215 changed, and 4,118 control nodes, 0 changed)

## Tests

`server/src/engine/aSatelliteAllInIsPricedOnSeatEquity.law.test.ts`, `server/src/engine/aSatelliteAllInIsPricedOnSeatEquityIsFast.law.test.ts`.

## Off Status

- Off status: dead. Its one grade failed S3 and S4; superseded by satelliteSeatHolderAllInIsPricedOnSeatEquity.
