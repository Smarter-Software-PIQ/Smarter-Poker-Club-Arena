# holdemTournamentColdCallPricesThePlayersBehind: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261222080213_horse_option_register_cold_call_prices_the_players_behind.sql`). **Evidence NOT MET**: graded once (2026-12-24 12:34 AM Chicago; window 2026-12-23 00:00 to 2026-12-24 00:00 Chicago; graded tree 1861d3d8db25; lane `coldcall24/job/runs/end-2026-12-24_00-00/verdict.txt`). Every value bar passed and the verdict is NOT MET on bar B11 alone (the pair with `holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls`): 6 of 54,461 decisions as that grade read them. Those six are decisions the option-off code draws, read with one seed's note against three seeds' answers; one seed at a time none is broken (`docs/horse-root-causes.d/a-pair-was-judged-on-three-seeds-with-one-seeds-owner.md`). The verdict stands as recorded and the option stays OFF; the hands of that day never grade it again. Its bars (lane `coldcall24/BARS.md`, sha256 7e6ac017) were hashed before this wiring; the pricing model was drafted before them as the measurement's valuation model, which the bars say.

Built 2026-12-22 by PLO lead-24 worker coldcall24 (branch `agent/plo-lead24/cold-call-players-behind`) on the owner's order of 2026-12-21 to find and fix the Horses' mistakes. Standing rulings it keeps: no blanket rule (a price, not a list of weak hands), Horses are not made passive, a stack of 20 bb or more facing an all in of under 3 bb calls with almost anything, identity never selects a strategy.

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
