# holdemTournamentOpenerFacingReraiseIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: graded once (2026-12-16 11:27 PM Chicago, window 2026-12-14 00:00 to 2026-12-15 00:00 Chicago, graded tree 2512d71c0668) and it fails bar B8, determinism, alone: at 1 node the option-on answer differs over the seeds where the option-off answer does not. Every other graded bar passed (B3 chips from the decision onward +0.987 +/- 0.222 bb, n 2,280; B6 HVH-TRN2 restricted 44 fixed, 39 newly wrong). PLO lead-21 ruling (2026-12-17): the record stands as NOT MET; a successor removes the seed-dependent path as a new option graded on fresh hands. The numbers are in "Evidence" below. Its bars were written and hashed before any hand of its grade window existed (lane record `plo-lead16-01BNteGa/reraise20/BARS.md`, sha256 `89ce4211c36d21bbf609b84ea98b39c983cff1a98a1cf019f654edc121233ba1`, 2026-12-13 9:50 PM Chicago; amended by `BARS-AMEND-1.md`, sha256 `368428486b558d9fb053d3104914c570acd1b64a188c850e5d2fc2360f9f79ee`, written before any grade-window hand was read: the option's description only, the margin removed and the price on the final answer, no threshold changed); the grade window is every hand dealt from 2026-12-14 00:00 Chicago, and the one grade runs later from `reraise20/job/grade.sh`. This file does not switch anything on.

Built 2026-12-13 by lead-20 worker reraise20 (branch `agent/plo-lead20/reraise20`).

## Why

Lane audit nlh7-trn-pre (No Limit Hold'em tournaments, Dec 6-13, hands with a person dealt in): the opener folded 54.2% (333 of 614) to a re-raise that was not all in; 216 of those folds were wrong on the Horse's own cards by the call price alone (475 big blinds in the week, SE 44). The facing-3-bet bars of `HorsePreflop.ts` are a fixed share of the opener's own range, not a price against the re-raiser. People re-raise small only 2.4-3.4% of the time, so nobody is exploiting it yet; the cost falls mostly on Horse-against-Horse play.

## What It Does

Node (`HorseHoldemTournamentOpenerReraise.holdemOpenerReraiseReference`, run by `HorseLogic.holdemOpenerReraiseFinal` as the last step of the decision, on the answer every rule and arbiter has already given): two-card no-limit hold'em tournament, preflop, not All-In-Or-Fold, no straddle or bomb pot; the Horse made the first raise of the hand and faces exactly one re-raise (all in or not) by one player; everybody else folded.

- Fold, call and all in are priced on the Horse's own two cards against the re-raiser's measured re-raise range (`HorseHoldemTournamentOpenerReraise.data.ts`: all in or not, effective depth under 15 / 15-25 / 25-40 / 40+ big blinds, seat group small blind / big blind / other; each player counted once, a cell needs 10 players and no player over 30% of its hands, else its parent), stretched along the strength order by his own record where it clears two standard errors (`rejamOwnScale`).
- The call of a non-all-in re-raise is taken at the measured realisation of the opener's call (realised chips from the decision onward plus the call, over equity against the cell range times the pot after the call; by postflop position and stack-to-pot after the call; a cell needs 100 calls and a bootstrap SE of 0.15 or less).
- The all in (offered only at 40 big blinds effective or less, the owner's 4-bet shove line) is priced at the re-raiser's measured fold to the opener's all-in 4-bet for his depth and seat group; when he calls, he holds the top of his range.
- In the prize zone every loss is weighted by the exact pairwise Malmuth-Harville bubble factor against the re-raiser (`opponentPayJumpFactor`, the engine's existing ICM).
- Where that final answer is a fold, a call or an all in, it becomes the best priced of the three, a function of the state alone. Two-way: a call can become a fold. A non-all-in 4-bet is never made and an option-off non-all-in 4-bet is never replaced. The commit-time run of the hold'em premium rule does not re-rule the priced answer.
- Built first with a 0.10 big blind margin over the option-off answer; the development replay (Dec 13 12:00-2:00 PM Chicago, before the grade window) showed the option-off answer at this node differs between seeds on 58 of 1,085 nodes, so a margin carried that draw into the priced answer (2 nodes gave different answers on different seeds with the option on). The margin was removed and the price moved to the last step of the decision (a priced answer taken earlier could still be changed by later rules differently on different seeds) before the grade; the bars are unchanged.
- No random draw, no clock, no identity: nothing reads whether the re-raiser is a person or a Horse.

Receipts: `holdem_tournament_opener_reraise_priced_seen`, `_kept_seen`, `_kept_raise_seen`, `_unpriced_seen`, `_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_opener_reraise_fold` / `_call` / `_all_in`.

## Prior anchor

- Baseline: with no record the re-raiser is the measured population of his cell (each player once); the answer is the best priced action against that cell.
- Population weight: the cell's own measurement is pulled toward its parent with the weight of 20 players; a refused cell is its parent.
- Own record: his re-raise share over the population's (HorseOpponentExploit posterior) stretches his range only past two standard errors at 10 or more opportunities, bounded 0.5-3 (`rejamOwnScale`, the measured re-jam option's rule).
- No unshown cards: the fit reads the re-raiser's hand class from `ca_hand_facts` (stored because he put chips in) and the opener's class for the realisation; the engine reads only the deciding Horse's own cards and the fitted shares.

## What Was Measured While Building (fit window 2026-11-23 00:00 to 2026-12-13 21:58 Chicago, every NLH tournament hand)

`server/scripts/holdem-tournament-opener-reraise-fit/`: 110,466 heads-up re-raises of a first-in raise (1,033 re-raisers, 33 of them people). Opener calls of a non-all-in re-raise: 23,483, realisation 0.832 +/- 0.024 overall (first half of the window 0.812, second half 0.817; in position 0.869, out of position 0.793). Opener all-in 4-bets answered: 5,685; the re-raiser folds 37.1% overall, 3% under 15 big blinds, 28% at 15-25, 57% at 25-40, 76% deeper.

**A large behaviour change.** On the fit window the option would change 44% of the opener's answers at this node (46,115 of 105,896). Any later switch-on goes through watch-only (shadow) first; this document does not support a direct switch to on.

Development check, in sample (the fit window; not a grade, class-level equity of both real hands, the recorded final answer as the option-off answer): 46,115 of 105,896 priced opener answers would change; +1.23 +/- 0.05 big blinds each (fold to call 15,296, +0.48; fold to all in 14,074, +2.11; call to all in 11,095, +1.74; call to fold 5,348, +0.23 +/- 0.20; all in to call 250, -2.65 +/- 1.20). Development replay of the build on Dec 13 12:00-2:00 PM Chicago (before the grade window; not a grade): 7,809 Horse decisions replayed, 0 errors, 1,091 option nodes, 392 changed, all on the node; option false equals option absent on every node; no seed-dependent answer.

## Evidence

One build, one grade (lane `reraise20/job/grade.sh "2026-12-15 00:00"`, run 2026-12-16 11:27 PM Chicago; verdict file `reraise20/job/runs/end-2026-12-15_00-00/verdict.txt`, copied whole):

```
lines 39548 (refused by the driver {'bounty_figures_missing': 127}), arm errors 0; option nodes in the job 5595; changed 2280, graded 2280; moves {'call->fold': 283, 'fold->all_in': 667, 'call->all_in': 572, 'fold->call': 726, 'all_in->call': 31, 'all_in->fold': 1}
B0 replay part: option false vs absent differences 0: PASS (the repo flag-off check is recorded in LOG.md)
B2 scope: {'REPORTED_kept_answer_stood_or_off_seed_mix': 17}, errors 0: PASS
B3 chips from the decision onward: n 2280, mean +0.987 +/- 0.222; without the most frequent person (in 8 of the changed hands) n 2272, +0.992 +/- 0.222: PASS
B3 people present: n 40, +3.415 +/- 1.492; without the most frequent person n 32, +4.390 +/- 1.276: cannot be judged (n < 50)
  reported call->fold: n 283, -1.405 +/- 0.809
  reported fold->all_in: n 667, +2.174 +/- 0.284
  reported call->all_in: n 572, +1.357 +/- 0.669
  reported fold->call: n 726, +0.560 +/- 0.143
  reported all_in->call: n 31, +0.545 +/- 2.925
  reported all_in->fold: n 1, -2.272 +/- nan
  reported non-all-in re-raise: n 2066, +1.063 +/- 0.243
  reported all-in re-raise: n 214, +0.250 +/- 0.278
  reported re-raiser a person: n 2, +6.720 +/- 3.266
  reported Horse-only hands: n 2240, +0.943 +/- 0.224
B4 realisation, held-out calls: n 1023, mean realised - predicted +0.508 +/- 0.828 bb: PASS
B5 prize zone: n 241, +0.303 +/- 0.617 (losses x the option's pairwise factor): PASS
B7 cost on 300 priced nodes: median on/off 0.743, p99 1.775, on median 0.93 ms (the law test's ratio is recorded in LOG.md): PASS
B8 determinism: nodes where off is one action over the seeds and on more than one: 1: FAIL
B6 HVH-TRN2 restricted (the repo scorer): changed 97, fixed 44, newly wrong 39: PASS

B0 also needs the repo flag-off check (LOG.md, PR) and B1 the law test (PR CI); B7 also the law ratio (law test).
VERDICT: Evidence NOT MET (B8 determinism)
```

Why B8 failed (read from the grade's replay output, `G.replay.jsonl`): hand `828881f8-f894-4477-997b-9cbc13a9195e`, seat 6, preflop. The option prices fold, call and all in, and by its own rule never replaces a non-all-in 4-bet the decision arrived with (`HorseHoldemTournamentOpenerReraise.ts`, the `kept_raise` return). The answer that arrives is the option-off brain's, and at this node it differs over the seeds: on two seeds it is a non-all-in 4-bet, which the option keeps; on the third it is an all in, which the option prices and replaces with the call (call 2.367 bb, all in 2.347 bb, fold 0; pairwise bubble factor 1.466). So the on arm reads raise, raise, call. The off arm counts as one action (raise on all three seeds) because its all in and its 4-bet are the same kind. The seed does not enter the option's own price; it enters through the kept 4-bet.

## Replay

- Replay: fixed 44; newlyWrong 14; changed 97; unchanged 5978; unjudged 12; set HVH-TRN2 full; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657
- Replay: fixed 44; newlyWrong 39; changed 97; unchanged 5978; unjudged 12; set HVH-TRN2 restricted; scorer 6f27c1c445e; source placed verdict-only; arm on vs off; replayed 6075 of 7657

## Tests

`server/src/engine/aHoldemTournamentOpenerFacingReraiseIsPriced.law.test.ts`: the EVs equal an independent calculation to 1e-9 big blinds and the class-range equities an independent 169 x 169 table within 0.02; the tables' shape; the margin and the two-way choice; registration; off is off (absent equals false); only fold, call or all in on the node, never a non-all-in raise; a blind facing an open and cash hands untouched; no random draw (seeds and Math.random); cost at most 1.5x.

## Off Status

- Off status: dead. Its one grade failed B8; superseded by holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer.
