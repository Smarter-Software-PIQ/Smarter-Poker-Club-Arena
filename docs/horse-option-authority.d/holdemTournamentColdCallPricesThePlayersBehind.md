# holdemTournamentColdCallPricesThePlayersBehind: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261222080213_horse_option_register_cold_call_prices_the_players_behind.sql`). **Evidence NOT MET**: graded twice on hands never seen before, NOT MET both times. First grade (2026-12-24 12:34 AM Chicago; window 2026-12-23 00:00 to 2026-12-24 00:00 Chicago; graded tree 1861d3d8db25; lane `coldcall24/job/runs/end-2026-12-24_00-00/verdict.txt`). Every value bar passed and the verdict is NOT MET on bar B11 alone (the pair with `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls`): 6 of 54,461 decisions as that grade read them. Those six are decisions the option-off code draws, read with one seed's note against three seeds' answers; one seed at a time none is broken (`docs/horse-root-causes.d/a-pair-was-judged-on-three-seeds-with-one-seeds-owner.md`). The verdict stands as recorded and the option stays OFF; the hands of that day never grade it again. Second grade, of the unchanged decision code (2026-12-26 02:21 AM Chicago; window 2026-12-25 00:00 to 2026-12-26 00:00 Chicago; graded tree 22bdf46c695a; lane `succ27/A/job/runs/end-2026-12-26_00-00/verdict.txt`; bars lane `succ27/A/BARS.md`, sha256 f8f1cdf4, hashed before any hand of that window existed): every other bar passed and the verdict is NOT MET on bar B8 alone (determinism): 9 of 45,589 decisions have one answer with the option off and more than one with it on over the seeds 1, 7, 42. The cause is real and is not the grader's reading: beside `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole`, which was switched on between the two windows, the first-caller table's seeded draw picks which of two priced owners answers, and they disagree (`docs/horse-root-causes.d/the-first-caller-tables-draw-chose-between-two-priced-owners.md`). No re-read: the verdict stands, the option stays OFF, and the hands of Dec 23 and Dec 25 never grade it again. **It must not be switched on beside `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` as built** (lane lead ruling, 2026-12-26); a successor with one owner for that pair is ordered, bars before code (section "Second grade" below). Its bars (lane `coldcall24/BARS.md`, sha256 7e6ac017) were hashed before this wiring; the pricing model was drafted before them as the measurement's valuation model, which the bars say.

Built 2026-12-22 by PLO lead-24 worker coldcall24 (branch `agent/plo-lead24/cold-call-players-behind`) on the owner's order of 2026-12-21 to find and fix the Horses' mistakes. Standing rulings it keeps: no blanket rule (a price, not a list of weak hands), Horses are not made passive, a stack of 20 bb or more facing an all in of under 3 bb calls with almost anything, identity never selects a strategy.

## Second grade (2026-12-26): NOT MET on determinism beside the knockout option

One run by the lane's grade guard (status CLEAN), on the hands of 2026-12-25 Chicago, live switch rows of that day (the knockout option ON), seeds 1, 7, 42, each Horse on its own memory restarted at every recorded engine boot (28 boots, 23,555 public hands). Big blinds a decision, board luck of all ins removed, standard error clustered by Horse and by hand, the larger.

| Bar                                                   | Result                                                                                                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0 off = absent                                       | PASS: 0 of 45,589 decisions differ                                                                                                                              |
| B2 scope                                              | PASS: outside the node 0, out of scope 0, anything but call to fold 0, errors 0                                                                                 |
| B3a the removed calls lose                            | PASS: -0.714 +/- 0.132 (n 1,164)                                                                                                                                |
| B3b without the most frequent person                  | PASS: -0.726 +/- 0.132 (n 1,153)                                                                                                                                |
| B3c events without heads                              | PASS: -0.834 +/- 0.201 (n 605)                                                                                                                                  |
| B3d events with heads, heads counted                  | PASS: -0.583 +/- 0.169 (n 559)                                                                                                                                  |
| B3e no class of removed calls proven winning          | PASS: none                                                                                                                                                      |
| B4a the kept calls                                    | PASS: +1.278 +/- 0.119 (n 2,539)                                                                                                                                |
| B4b kept calls that cover a live head                 | PASS: +2.004 +/- 0.324 (n 712)                                                                                                                                  |
| B4c kept calls priced under half a big blind          | PASS: -0.145 +/- 0.168 (n 823; the bar is mean + 2 SE at or above 0)                                                                                            |
| B4d the removed are worth less than the kept          | PASS                                                                                                                                                            |
| B5 not passive                                        | PASS: the option still makes 4,275 of 5,600 calls (76.3%; the bar is 55%); nobody behind 0 of 3,458 differ; the owner's rule 0 of 234 differ; other decisions 0 |
| B6 the players behind tighten                         | PASS: at half the answers the removed calls are priced -0.251; the 271 of 1,164 that turn above 0 there really earned -0.374 +/- 0.317                          |
| B7a real finish, simulated 400 times each way         | PASS: prize fold - call +0.69 +/- 3.96 bp (n 174); cash rate before the money +3.16 +/- 1.13 points (n 149)                                                     |
| B7b simulated fields                                  | PASS: 300 pairs; in the money on - off -0.0100 +/- 0.0058; prize an entry -0.0027 +/- 0.0023 (the bar is mean + 2 SE at or above 0)                             |
| B8 determinism                                        | **FAIL: 9** decisions with one answer off and more than one on                                                                                                  |
| B9 cost                                               | PASS: on / off median 1.02, p99 1.30 on 2,381 priced nodes                                                                                                      |
| B11 the pair with the prize price, one seed at a time | PASS: 0 broken seeds of 136,767; the prize price priced 1,903 seeds on 646 decisions and took 366 calls this option would have given up                         |
| B11L the pair law on the graded tree                  | PASS: 3 tests                                                                                                                                                   |

Reported apart, no bar: removed calls at tables with a person dealt in -0.010 +/- 0.498 (n 106), kept +1.285 +/- 0.381 (n 195). B1, B10 and B12 are laws in CI; B0c (the Dec 23 regression set) is in the lane log.

The nine are one spot: a No Limit Hold'em bounty tournament, preflop, a Horse's first decision facing a lone first-in all in of 3.3 to 4.7 big blinds with 3 to 6 players behind. On the seen hands of Dec 23, replayed on the graded tree: 0 such decisions with the knockout option absent and 18 with it on; every one of their 54 seed rows is either the table drawing the call and this option folding it (26) or the table drawing the fold and the knockout option's exact-head chart calling it (28) (lane `det28/LOG.md`).

**Not beside the knockout option as built.** With both on, the answer in that spot follows the draw and not a price. This option alone, and the knockout option alone, add no such dependence. The successor is built in two steps, by the lane lead's ruling of 2026-12-26: the conflict set is first measured on seen hands with heads counted to choose its one owner, then the option is built on bars hashed before its code, with its pair and regression bars replayed on the switch rows live that day. The measurement (lane `coldcall29`, seen hands of Dec 23 and Dec 25 only): the two prices disagree on 838 decisions in 696 hands, most of them with no draw (the table folds, the exact-head chart calls, this price would fold and is never asked); where production called them in the free-buy progressive knockout events the call is worth -1.272 +/- 0.537 bb against the fold with the heads collected counted (n 181), which by the rule stated beforehand makes this price the owner. That is a measurement on seen hands, not a grade, and the owner is the lane lead's to rule.

## Why

- The leak and its independent confirmation: `docs/horse-root-causes.d/the-first-caller-table-priced-the-jammer-alone.md`.
- Hands dealt 2026-12-16 to 2026-12-21 Chicago (66,707 first-in all ins; big blinds a hand, board luck of all ins removed, clustered by player): 31,901 Horse first calls with somebody behind. The price is calibrated on them (by tenth, priced -1.54 / real -1.68, -0.75 / -1.00, -0.25 / -0.39, +0.54 / +0.28, +1.77 / +1.71, +3.68 / +3.30). The 9,690 it gives up lose -0.825 +/- 0.042, the 22,211 it keeps earn +1.207 +/- 0.035. Table fitted on Dec 16-18 and read on Dec 19-21: -0.818 +/- 0.058 (n 4,970) and +1.192 +/- 0.049 (n 11,575).
- With heads: kept calls that cover the all in earn +1.37 +/- 0.07 in progressive events, +1.62 +/- 0.32 in plain ones and +2.67 +/- 0.42 once mystery chests are open; it gives up 12%, 10% and 4% of them. At tables with a person dealt in the calls it gives up lose -0.32 +/- 0.26 (n 284: not proven alone).

## What It Does

At the first-caller table (`HorseLogic`, NASH CALL VS JAM), where that table answers CALL and `holdemColdCallBehindPrice` finds somebody who can still act; pricing in `server/src/engine/HorseHoldemTournamentColdCallBehind.ts`:

- Each player behind, in the order they act, folds, calls or moves over the all in at the measured rates of a player who faces a CALLED all in (callers so far, role, chips to add, stack share); up to `COLD_CALL_MAX_OPPONENTS` (3) opponents; ways less likely than `COLD_CALL_MIN_BRANCH` (0.002) are not followed.
- A move over it: the Horse gives up its call or calls the rest, whichever is worth more; callers with chips left give theirs up.
- Side pots layer by layer; dead money, blinds and antes in the first; one opponent: class equity against his range, two or three: the computed multiway table. The all in is read from the measured classes of first-in all ins by players behind and size.
- Heads: the exact-head arithmetic (`exactHeadChips`): progressive, the half paid in cash now; plain, all of it; mystery, the mean of the unopened chests while the chests are open, nothing before. Only from a player the Horse covers. A live head that cannot be read: the call stands.
- The call becomes the fold only where it is worth less than folding, by more than `COLD_CALL_CLEAR_SE` (1) standard error of the range and the answers together, and still is with every answer behind at `COLD_CALL_BEHIND_RATE_MARGIN` (0.75) of its rate.

Unchanged: nobody behind; every fold of the table; satellites; All-In-Or-Fold; cash; the short all-in rule and the crumbs rule. An event with an incomplete stage record is priced, because chips need no stage; its own flags are read from the row the engine holds, and where it is a satellite or its kind is not known the call stands.

Order (`docs/horse-option-preemption.json`): `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls` owns a call it prices; this option then does nothing. It clears the bounty-head options' chart cell when it folds, because the heads are already in its price.

Receipts: `holdem_tournament_cold_call_behind_priced_seen`, `_unpriced_seen`, and the per-hand rule receipt `holdem_tournament_cold_call_behind_fold` at the change site.

## Drift and refit rule

`horse-measured-table-pull.mjs` (kind `nlh-tournament-first-in-all-in`), then `npx tsx scripts/holdem-tournament-cold-call-behind-fit/fit.ts --pages <dir> --check` from `server/`: how often the players behind come in now, over what the table says, each player once. Read it weekly, and seven days after this option, the prize price or any option that changes answers to an all in is switched on.

- REFIT (exit 11): the ratio less two standard errors is below 0.75, the margin the option stands on. Refit at once, as a new default-OFF option (`docs/ops/horse-measured-table-refits.md`); until it is graded the lead decides whether this one stays on.
- WATCH (exit 10): outside 0.88 to 1.12 beyond error. Refit within two weeks. A ratio above 1 means the option gives up too few calls, never too many.
- The weekly drift read of all measured tables covers the cells (`holdem-tournament-cold-call-behind`).

## What The Table Pools

Declared with its tests as `pools` in the option's declaration (2026-12-22, worker mergetrain26, seen hands of Dec 16-21 only; each player one cluster).

- One table and one price for every hand class the Horse calls with, and for entry open and closed: the price misses by the same amount in each (p 0.54 over five strength groups, n 31,901; p 0.64 open against closed). The miss is -0.20 bb: the price is a little kind to calling in every class.
- Kept apart: the all in's hand classes by players behind it (p under 0.0001).
- Not kept apart, and they differ: answers behind of people and of Horses. People go on 10.6 +/- 2.7 points less often than Horses in the same cells (441 answers, 40 people). The label is never read (identity never selects a strategy); the option folds only what still loses with every answer behind a quarter rarer.

## Prior anchor

- Baseline: every player behind is the measured population of his cell (callers so far, role, chips to add, stack share); each player once; 30 players a cell, none over 30%.
- Population weight: none; a thin cell reads the next broader one.
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards; the all-in ranges are every all in a Horse made, called or not; no person's cards or class are in the pull.

## Evidence

Graded once, 2026-12-24 (window: the hands of 2026-12-23 Chicago; 54,461 replayed decisions; arms off / on / offf / prize / both; seeds 1, 7, 42): **Evidence NOT MET (B11)**.

- Passed: removed calls -0.855 +/- 0.122 bb (n 1,178; without the most frequent person -0.846 +/- 0.123; events without heads -0.901 +/- 0.196, n 599; with heads -0.807 +/- 0.142, n 579); kept calls +1.464 +/- 0.095 (n 3,381; covering a live head +1.949 +/- 0.170, n 1,428); not passive (the on arm keeps 77.3% of the off arm's calls; nobody behind 0 of 4,394 differ; the owner's 20+ bb rule 0 of 267 differ); explicit off = absent on all 54,461; scope 0; determinism 0; cost on / off median 1.02, p99 1.38; simulated finishes not below zero.
- Failed as read: B11, 6 decisions. Cause: the grader's reading, not the hand-off (root-cause record above). Replayed one seed at a time, 0 of those 18 seed runs break the order.
- A second grade on hands never seen, with B11 read one seed at a time and nothing of the option changed, is prepared by lane worker succ27 (`succ27/A/BARS.md`); whether an unchanged build is graded again is the lane lead's ruling. Until a grade is MET the option stays OFF.

Before the grade only seen-data work (hands dealt up to 2026-12-21), recorded above and in the lane log `coldcall24/LOG.md`; none of it is a grade.

## Replay

- Replay: NOT RUN (graded once on its own bars, 2026-12-24: Evidence NOT MET on B11 as read; no audited set of first calls with players behind exists in the repo, so no audited-decision scorer row was part of its bars)

## Tests

`server/src/engine/aHoldemTournamentColdCallPricesThePlayersBehind.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentColdCallPricesThePlayersBehind.md`. `tests/unit/coldCallBehindDrift.test.ts` holds the drift check. `server/src/engine/aHoldemTournamentAllInCallPairHasOneOwnerPerSeed.law.test.ts` holds the pair with the prize price one seed at a time.

## Off Status

- Off status: booked 2026-12-26. Its first grade (coldcall24, 2026-12-24) was Evidence NOT MET on bar B11 alone, a fault of the grader's reading (#14224); one last grade of the unchanged build on unseen hands from 2026-12-25 (lead ruling of 2026-12-24).
