# satelliteSeatEquityDecidesBeforeChips: Authority For The Live Switch

**State: OFF-ONLY** (held off-only since 2026-12-10, superseded by `satelliteSeatEquityDecidesOnce`, which makes the same decisions at a bounded cost; it can never be switched on and stays registered as the record). Registered by migration `20261210084807_horse_option_register_satellite_seat_equity_decides_before_c`. **Evidence NOT MET**: its one pre-registered grade (2026-12-10, 2:33 to 2:38 AM Chicago) passed every decision bar, including the locked seat-at-risk bar the successor option failed (298 of 334 folded, 89.2%, bar 80%), and failed the speed bar B9 (on/off decide-time median 1.63, bar 1.5; p99 10.8, bar 3). The grade is a simulation (real satellite end-games re-dealt), Horse-vs-Horse only, with no people evidence. This file does not authorize switching the option on.

Built 2026-12-10 by PLO lead-17 worker nlh-sat (branch `agent/plo-lead17/nlh-sat-seat-equity`, grade commit `e3ba92cf284`). It supersedes, as one option, `satelliteAllInIsPricedOnSeatEquity` and `satelliteSeatHolderAllInIsPricedOnSeatEquity` (PR #13061, both Evidence NOT MET), which are left unchanged.

## Root Causes

1. Context: a satellite's award plan (`tournament_satellite_entitlements`) is written when entry closes, 60 to 80 minutes into a rebuy satellite. Until then `deriveContext` records `satellite_award_depth_unavailable`, the context is incomplete and `trustedTournamentContext` hides it, so no satellite read runs. 4,713 of the 4,763 `context_incomplete` hands of AUDIT2's 15 satellites were dealt before their plan existed (SQL, hand_history against the plan's created_at); the other 50 within 30 seconds after it (cache refresh).
2. Calls: the successor priced a seat factor but left the chip paths answering. Of its 10 kept seat-at-risk calls (job runs/gradeS2-e726860171 receipts): 5 answered by the Nash call against a lone jam, 4 by the tournament all-in call price, 1 by a later path over the price's fold. 9 of 10 were multiway, and most were at risk through the blind runway, which Malmuth-Harville does not model.

## What It Does

- `TournamentBrainContext` carries `satelliteProvisional`: the plan the pool funds now (the materializer's own arithmetic: seats = min(field, max(configured, floor(pool / ticket))), the left over to the next place), from the pool so far and the ticket value frozen at the start (`tournament_satellite_economic_snapshots`, one row read only while the plan is not frozen). Data only; no other field changes.
- On, `satelliteDecisionContext` completes a decision context whose only gaps are the not yet frozen plan (and a pending rebuy prompt) from that plan.
- On, in the outermost frame of `HorseLogic.decide`, before any other path: a stack that holds a seat (place inside the seats, ties against it), near the seats (1.6 players or fewer per seat, or three busts or fewer to go), with no rebuy or re-entry open, facing a preflop all-in, calls only where its seat equity beats the fold over the engine's own all-in call scenarios. Seat equity (`HorseSatelliteSeatEquity`): Plackett-Luce finishing order on each stack above the blind runway ((1.5 + ante) x (2 x busts needed + 2) big blinds), the award ladder in seats, 2,000 fixed draws. Where seat equity cannot tell call from fold (within 0.003 seat) the same scenarios decide in chips. Its first-in raise or jam is kept only where losing it leaves the seat safe or seat equity beats the fold.
- Stacks under the seat line are out of the gate's scope and keep every path.

Receipts: `satellite_provisional_context_seen`, `satellite_seat_equity_call_seen`, `satellite_seat_equity_fold_seen`, `satellite_seat_equity_open_kept_seen`, `satellite_seat_equity_open_folded_seen`, `satellite_seat_equity_declined_seen`; per hand `satellite_seat_equity_decided`.

## Evidence (one grade, bars written and hashed before the replay)

Lane record `plo-lead16-01BNteGa/nlh-sat/`: `BARS.md` (sha256 `9bbe23b23ad37c4eb24041516ca6a9c3b20b467264ec1f6c55e2aaf7dbe63a52`), run `job/runs/grade-e3ba92cf28/`. Cut date: no NLH satellite started after AUDIT2's last (Dec 9 8:15 PM Chicago) by the grade, so the set is every Horse preflop decision of the 28 NLH satellites completed since Dec 8 (13 never graded before, AUDIT2's 15) with hero's cards re-dealt from the unseen cards: 12,168 replicas, context rebuilt per hand with the tree's own `deriveContext` (incomplete before the plan, as live). Control: 323 non-satellite tournament decisions.

| bar                                                   | result                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| B1 flag-off                                           | full set, origin/main 3ff0fcc against the grade commit: 0 differences in 34,254 decisions. PASS                          |
| B2 safety                                             | 0 errors; 0 of 323 control decisions changed. PASS                                                                       |
| B3 fidelity                                           | off arm reproduces 1,991 of 2,102 recorded actions on real cards (94.7%). PASS                                           |
| B4 locked seat-at-risk calls folded (at least 80%)    | 298 of 334 (89.2%); 13 new events 135/157, AUDIT2's 15 163/177; multiway 208/240, heads-up 90/94. PASS                   |
| B5 seat equity of changed calls/folds                 | n 170 (58 nodes): +0.113 +/- 0.018 seats each (plain Malmuth-Harville +0.070 +/- 0.013); 139 fixed, 15 newly wrong. PASS |
| B6 gate under the line                                | fired at 0 non-holder nodes. PASS                                                                                        |
| B7 first-in jams under the line (at least 95% of off) | 724 against 723 of 2,101 (100.1%). PASS                                                                                  |
| B8 context complete                                   | 11,153 of 11,153 satellite hands with the option on (1,590 off). PASS                                                    |
| B9 speed                                              | median 1.63 (bar 1.5), p99 10.8 (bar 3); slowest on 474 ms against slowest off 400 ms (max clause PASS). FAIL            |
| B10 guard tests                                       | law test 9 of 9. PASS                                                                                                    |
| cost law (ratio below 2, written before the grade)    | 2.25 telemetry off, 2.03 on: fails, the same finding as B9                                                               |

Changes under the seat line come only from the completed context before entry closes (class D, reported separately): 236 of 4,488 sampled nodes, 193 of them a raise resized.

## Why it is slow, and the successor

The gate asks the rest of the decision only for its think time (so the action clock does not change) and builds the all-in call scenarios itself. Correction by nlh-sat2 (profiled 2026-12-10, the cost law's locked call spots: off 0.42 ms, on 1.12 ms): at those spots the production decision is answered by the Nash call against a lone jam before the all-in call price runs, so production makes no range-equity estimate there and there is nothing to reuse; the cost is the gate's own full estimate (about 0.8 ms) plus the second decision (about 0.4 ms), whose action the gate then replaces (its think time is the replaced action's: a timing tell).

Successor: `satelliteSeatEquityDecidesOnce` (nlh-sat2, `docs/horse-option-authority.d/satelliteSeatEquityDecidesOnce.md`): decided once, think time of the final action, each estimate stopped once its certain interval settles the verdict. Its grade found its decisions identical to this option's on every node (12,168 satellite and 323 control) and its speed median 0.80, but p99 3.61 against the bar of 3: Evidence NOT MET. This option is held OFF-ONLY (superseded); its cost law file now holds the successor (an off-only option needs none).

## Prior anchor

- Baseline: the finishing-order model of the event's own award ladder on the real stacks and the blind runway; with seat equity flat, the chip price on the same scenarios.
- Population weight: none. No population rate is fitted.
- Own record: not read by the gate; the ranges in the pot are the engine's existing range tables.
- No unshown cards: none read. The gate uses public stacks, the award ladder and the Horse's own cards; the grade's cards are re-dealt from cards nobody showed.

## Replay

- Replay: NOT RUN (no audited decision set holds satellite decisions; the lane replay above is 12,168 re-dealt satellite decisions and 323 control decisions)

## Tests

`server/src/engine/aSatelliteSeatEquityDecidesBeforeChips.law.test.ts`. Its cost law (written by nlh-sat before the grade, ratio 2) measured 2.25 and is carried, same spots and ratio, by `server/src/engine/aSatelliteSeatEquityDecidesExactlyIsFast.law.test.ts` (renamed from aSatelliteSeatEquityDecidesOnceIsFast when Once was held OFF-ONLY, nlh-sat3 2026-12-10), which now holds the successor (an off-only option needs no cost law).

## Off Status

- Off status: dead. Locked off-only: Evidence NOT MET on speed (B9 median 1.63, p99 10.8; cost law 2.25 against 2); superseded by satelliteSeatEquityDecidesOnce.
