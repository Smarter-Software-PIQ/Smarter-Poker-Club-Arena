# holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: graded once (2026-12-18 12:37 AM Chicago, window 2026-12-17 00:00 to 2026-12-18 00:00 Chicago, graded tree 0ed5fbb857c0) and it fails two bars. B2, scope: 1 option-on against option-off difference outside the node as the bar's own node finder reads it. B4, realisation on held-out calls: mean realised - predicted -0.849 +/- 0.617 bb (n 1,228), where the bar allows 1 standard error. Every other graded bar passed (B0; B3 chips from the decision onward +1.287 +/- 0.216 bb, n 3,074; B5 prize zone +1.625 +/- 0.668, n 252; B6 HVH-TRN2 restricted 44 fixed, 39 newly wrong; B7 cost; B8 determinism, 0 seed-dependent nodes, the bar its predecessor failed). People present: n 29, cannot be judged. The record stands as NOT MET: bars are not re-read after a grade, and a successor is a new option graded on fresh hands. The numbers are in "Evidence" below. Its bars were written and hashed before the option code existed and before any hand of its grade window was read (lane record `plo-lead16-01BNteGa/reraise21/BARS.md`, sha256 `d10a5b62b664cc2e12dde98d9d3a989042b4cf9d035cf152e26e4c1b0a16c4de`, 2026-12-17 Chicago); the grade window is every hand dealt from 2026-12-17 00:00 Chicago, and the one grade ran from `reraise21/job/grade.sh` with the window end 2026-12-18 00:00 Chicago (it refuses below 300 changed decisions; 3,078 changed on the node). This file does not switch anything on.

Built 2026-12-17 by PLO lead-21 worker reraise21 (branch `agent/plo-lead21/reraise21`).

## Why

The predecessor `holdemTournamentOpenerFacingReraiseIsPriced` was graded once (Dec 14 hands) and passed every bar but determinism: chips from the decision onward +0.987 +/- 0.222 big blinds per changed decision (n 2,280), realisation, prize zone, cost, HVH-TRN2 44 fixed / 39 newly wrong. B8 failed at one node (hand `828881f8`, seat 6): the option-off answer there is a non-all-in 4-bet on two seeds and an all in on the third, and the predecessor keeps a non-all-in 4-bet it is handed, so its answer was the 4-bet, the 4-bet and a call. The seed entered through the kept 4-bet (and could enter the same way through the kept all in deeper than 40 big blinds).

## What It Does

The same node and the same measured prices as the predecessor (`HorseHoldemTournamentOpenerReraise.ts`, `.data.ts`; see `holdemTournamentOpenerFacingReraiseIsPriced.md`), run by `HorseLogic.holdemOpenerReraiseFinal` as the last step of the decision. One change: every priced node is answered with the best of fold, call (where legal) and all in (40 big blinds effective or less, never where the call ends the betting), ties fold, then call, then all in, WHATEVER the option-off answer was, a non-all-in 4-bet and a deep all in included, and the answer is written in one canonical form (`fold`; `call` for the call; `all_in` for the all in). So the answer is one function of the cards, the stacks and the measured tables on every seed. A non-all-in raise is never made. Where the node cannot be priced (no measured range or equity) the option-off answer passes through untouched, the same for every answer it is handed. It takes precedence over the predecessor where both switches are on. No random draw, no clock, no identity.

Why the 4-bet is not priced as a fourth candidate: (1) the re-raiser's response to a non-all-in 4-bet is measured on Horses only (fit export Nov 23 - Dec 13: 4,471 answered 4-bets from 986 re-raisers, 3 events with a person re-raising), so the fitted response would be the Horses' own policy; (2) it needs two more measured layers (the realisation of a called 4-bet pot and the answer to a 5-bet: 176 5-bets in three weeks); (3) the engine's own 4-bet size is drawn inside the decision and does not exist on a seed whose option-off answer is a call or an all in.

Receipts: `holdem_tournament_opener_reraise_every_priced_seen`, `_every_kept_seen`, `_every_replaced_raise_seen`, `_every_unpriced_seen`, `_every_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_opener_reraise_every_fold` / `_every_call` / `_every_all_in` at the change site.

## Prior anchor

- Baseline: with no record the re-raiser is the measured population of his cell (each player once); the answer is the best priced action against that cell (the predecessor's tables, unchanged).
- Population weight: the cell's own measurement is pulled toward its parent with the weight of 20 players; a refused cell is its parent.
- Own record: his re-raise share over the population's stretches his range only past two standard errors at 10 or more opportunities, bounded 0.5-3 (`rejamOwnScale`).
- No unshown cards: the engine reads only the deciding Horse's own cards and the fitted shares; the fit read the re-raiser's class only where he put chips in.

## Evidence

One build, one grade (lane `reraise21/job/grade.sh "2026-12-18 00:00"`, launched by the lane lead through the lane's grade guard, finished 2026-12-18 12:37 AM Chicago; guard status CLEAN: job exit 0, no sub-step failed, every expected output has rows; verdict file `reraise21/job/runs/end-2026-12-18_00-00/verdict.txt`, copied whole):

```
lines 43248 (refused by the driver {'bounty_figures_missing': 129}), arm errors 0; option nodes in the job 6291; changed 3078, graded 3074; moves {'call->all_in': 601, 'fold->call': 837, 'raise->call': 106, 'call->fold': 327, 'fold->all_in': 734, 'all_in->call': 320, 'raise->all_in': 48, 'all_in->all_in': 100, 'all_in->fold': 1}
B0 replay part: option false vs absent differences 0: PASS (the repo flag-off check is recorded in LOG.md)
B2 scope: {'REPORTED_off_non_all_in_raise_replaced': 158, 'REPORTED_kept_answer_stood_or_off_seed_mix': 35, 'outside_node_preflop': 1, 'REPORTED_not_graded_off_4bet_not_played': 4}, errors 0: FAIL
B3 chips from the decision onward: n 3074, mean +1.287 +/- 0.216; without the most frequent person (in 16 of the changed hands) n 3058, +1.297 +/- 0.217: PASS
B3 people present: n 29, -0.150 +/- 2.076; without the most frequent person n 13, +0.406 +/- 2.551: cannot be judged (n < 50)
  reported call->all_in: n 601, +2.965 +/- 0.638
  reported fold->call: n 837, +1.077 +/- 0.381
  reported raise->call: n 106, -4.117 +/- 2.706
  reported call->fold: n 327, -0.163 +/- 0.655
  reported fold->all_in: n 734, +2.452 +/- 0.276
  reported all_in->call: n 320, -0.289 +/- 0.321
  reported raise->all_in: n 48, +1.101 +/- 1.795
  reported all_in->all_in: n 100, +0.000 +/- 0.000
  reported all_in->fold: n 1, +1.460 +/- nan
  reported non-all-in re-raise: n 2564, +1.475 +/- 0.257
  reported all-in re-raise: n 510, +0.338 +/- 0.156
  reported re-raiser a person: n 15, -0.787 +/- 3.480
  reported Horse-only hands: n 3045, +1.300 +/- 0.217
B4 realisation, held-out calls: n 1228, mean realised - predicted -0.849 +/- 0.617 bb: FAIL
B5 prize zone: n 252, +1.625 +/- 0.668 (losses x the option's pairwise factor): PASS
B7 cost on 300 priced nodes: median on/off 0.764, p99 1.614, on median 0.82 ms (the law test's ratio is recorded in LOG.md): PASS
B8 determinism: nodes where off is one action over the seeds and on more than one: 0: PASS
B6 HVH-TRN2 restricted (the repo scorer): changed 115, fixed 44, newly wrong 39: PASS

B0 also needs the repo flag-off check (LOG.md, PR) and B1 the law test (PR CI); B7 also the law ratio (law test).
VERDICT: Evidence NOT MET (B2 scope; B4 realisation, held-out calls)
```

Graded build and inputs (the run's `tree.txt`): tree `0ed5fbb857c08b653f2d3353d410a5bf2f5e8271`, the head of #13561; window 2026-12-17 00:00 to 2026-12-18 00:00 Chicago; bars `d10a5b62b664cc2e12dde98d9d3a989042b4cf9d035cf152e26e4c1b0a16c4de`; driver `9faa4aff513848e660c6e8534ac0c6ebe6f4b3eaca99e1597f235d369f4af7ea`; grader `1ddb8f45abbd1af981f8bcc52c9a8e606199df44074d4d2224efe08da37ce3b2`; fit `b9d0cdaa5dde8104ae0e10eb1f47405abbe0fa7646100deb4f811fdc2b032383`; switch-state file `5f61d90ece4da82d9456cfcbb275a8959a74616ab7967d50aaaf392750da12f9`. Against the merged commit `5f97efc7c60`: 13 of the pull request's 14 files are identical to the graded tree; `server/src/engine/HorseLogic.ts` differs by the 15 added and 7 removed lines of #13558, merged to `main` between the pin and the merge (`realIcmInputs` takes chips instead of big blinds; it sits under the pairwise factor this option reads in the prize zone). The verdict covers the graded tree.

**B2, the one row outside the node.** Read from the grade's replay output (`G.replay.jsonl`) and the job's own copy of the hand: hand `721d1ef3-1ef0-4600-a15b-7ee42c0f6eee`, seat 3, the small blind, preflop, Horses only, not a bounty event, blinds 200 / 400. Seat 6 limps first in, five players fold, the small blind raises to 1,542 over the limp, the big blind folds, and the limper re-raises to 4,800 (not all in; 3,258 more to call into 7,142). The option-off answer is a fold on all three seeds; the option-on answer is a call on all three (call +0.070 bb, fold 0, all in not priced; range cell `raise|3|other`, realisation cell `oop|0`, factor 1; receipts `holdem_tournament_opener_reraise_every_priced_seen` and `_every_call`). The bars define the node as the FIRST raise of the hand, "nobody limped or raised before it" (`reraise20/BARS.md`, kept by `reraise21/BARS.md`), and the grade's node finder, written from the public actions, does not mark this decision: the hand is in the job's control sample (1 hand in 25.6 of the hands whose preflop action is not folds, one first-in raise, folds, a re-raise). So the engine priced a raise over a limper that the limper re-raised as if it were an open facing a re-raise. It is the only one of the 43,248 replayed decisions where the option priced anything outside a marked node; the control sample holds 1,084 hands, so the count in the whole window is not measured.

**B4, where the shortfall sits.** The bar: on held-out production calls of a non-all-in re-raise, |mean(realised - predicted)| at most 1 standard error, n at least 200. Measured: the calls returned +0.222 +/- 0.617 bb each against the option's predicted +1.071 bb (n 1,228), so the call price reads 0.849 bb high, 1.4 standard errors. The predecessor's grade, on the same tables one window earlier, measured +0.508 +/- 0.828 (n 1,023). By the option's own realisation cell (postflop position and stack-to-pot after the call), read from the replay output after the grade and so a description, not a bar and not a finding to build on by itself: stack-to-pot 1.5 or less, in position -1.928 +/- 0.996 (n 248) and out of position -1.844 +/- 0.799 (n 315); 1.5 to 3, +0.409 +/- 1.488 (n 221) and +0.232 +/- 1.300 (n 211); 3 to 6, -4.995 +/- 3.139 (n 79) and +2.955 +/- 2.292 (n 70); deeper (the parent cells), -0.144 +/- 3.481 (n 50) and +2.113 +/- 11.486 (n 34). Twelve of the 1,228 calls have a person dealt in.

Before the grade: development replay only (Dec 14 hands, every one already seen by the predecessor's grade; NOT a grade), recorded in the lane log `reraise21/LOG.md` and #13561.

## Replay

- Replay: fixed 45; newlyWrong 15; changed 115; unchanged 5960; unjudged 17; set HVH-TRN2 full; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 44; newlyWrong 39; changed 115; unchanged 5960; unjudged 27; set HVH-TRN2 restricted; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657

## Tests

`server/src/engine/aHoldemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer.law.test.ts`: the best-action choice ignores the option-off answer (ties fold, call, all in) and an independent spot's EVs; registration and receipts; the 828881f8 node gives one answer for every answer it can be handed (fold, call, three 4-bet sizes, all in) while the predecessor mixes; the same node through `HorseLogic.decide` gives one answer on 12 seeds and with Math.random replaced; off is off; a priced node answers only fold, call or all in; with both switches on the successor answers; a blind facing an open and cash untouched; every grid node (changed or not) gives one answer on seeds 1, 7, 42; cost at most 1.5x. `server/src/engine/aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`: the generic final-step law (below).

## Off Status

- Off status: dead. Its one grade (2026-12-18) failed B2 and B4; superseded by holdemTournamentReraisedOpenerAllInIsRobustlyPriced.
