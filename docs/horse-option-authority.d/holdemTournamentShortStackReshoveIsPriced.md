# holdemTournamentShortStackReshoveIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. **Evidence NOT MET**: never graded, and it will not be. This option is superseded by `holdemTournamentShortStackReshoveIsPricedOnEveryAnswer` (#13603, merged default OFF, with its own bars and its own grade on hands dealt from 2026-12-18 00:00 Chicago, no earlier than 2026-12-21). No grade of this build exists, so nothing supports a shadow or an on write: it stays OFF. Its first run (window end 2026-12-17 00:00 Chicago) stopped at the sample minimum before any value was computed; its second (2026-12-18 12:11 AM Chicago) was refused by the job before any hand was read, because the grade worktree had lost its git registration and the job could not check its files against the pinned build 6142cb5a393d; that pinned build also differs from the merged commit in 4 of the pull request's 17 files (see "Evidence"). PLO lead-22 ruling (2026-12-18): not re-run; recorded as ungraded and superseded. Its bars were written and hashed before the option was built and before any hand of its grade window was read (lane record `plo-lead16-01BNteGa/reshove20/BARS.md`, sha256 `b2f0eecd6fd1a9c9eec0af70296ef0abd7c8fc528761c6896a91ec2ea212a3a5`, 2026-12-14 about 12:20 AM Chicago); the grade window was to be every hand with a person dealt in from 2026-12-14 00:00 Chicago, from `reshove20/job/grade.sh`. This file does not switch anything on.

Built 2026-12-14 by lead-20 worker reshove20 (branch `agent/plo-lead20/reshove20`), the lane audit's design F3.

## Why

Lane audit exactfolds20 (No Limit Hold'em tournaments, Dec 6-13, hands with a person dealt in, every Horse decision priced on its own two cards from the private table of every Horse's own dealt cards): a Horse NOT in a blind folded to a raise where a call or a short re-shove alone beats folding 1,378 times in the week (1,748 big blinds, SE 58; 12.3 prize-pool %), the largest proven No Limit Hold'em tournament preflop leak; at 10 big blinds or less 628 of the formerly-unknown folds alone (819 big blinds). The facing-a-raise bars of `HorsePreflop.ts` are fixed shares of the Horse's own range; nothing priced the re-shove against what the raiser opens at his seat and depth and what the players left do against a re-shove.

## What It Does

Node (`HorseHoldemTournamentShortStackReshove.holdemShortStackReshoveReference`, run by `HorseLogic.holdemShortStackReshoveFinal` as the last step of `HorseLogic.decide`'s captured run, on the answer every rule and arbiter has already given): two-card no-limit hold'em tournament, not a satellite, preflop, not All-In-Or-Fold, no straddle or bomb pot; the Horse is NOT the small or big blind and has not acted; before it, folds, ONE first-in raise that is not all in (nobody limped), then only folds and calls that are not all in; effective depth (the Horse's chips against the largest other live stack) 25 big blinds or less.

- Fold, call and all in are priced on the Horse's own two cards. The raiser's range is his measured first-in opening range for his seat (button, cutoff, hijack, earlier) and depth (`HorseHoldemTournamentShortStackReshove.data.ts`: each player counted once, a cell needs 10 players and no player over 30% of its hands, else its parent: depth only, then all; pulled toward the parent with the weight of 20 players). A caller's range is the measured flat-call range for his depth; a player who has not acted holds any hand.
- The call is taken at the measured realisation of a non-blind Horse's call of a single open (realised chips from the decision onward plus the call, over equity against the raiser's cell range times pot plus call; by callers before and stack-to-pot after the call; a cell needs 100 calls and a bootstrap SE of 0.15 or less).
- The all in: each player who can answer (those behind first, then the raiser, then the callers, in table order) folds at his measured fold rate to an all-in re-shove over an open (by role, chips to add and price; fitted Nov 29 - Dec 13 only, after the Nov 22 change in how Horses answer jams); the first to call holds the top of his range; over-calls after a call are not modelled.
- In the prize zone every loss is weighted by the exact pairwise Malmuth-Harville bubble factor against THAT player on the real stack vector (`opponentPayJumpFactor`, the engine's existing ICM).
- Bounty: not priced by this option. The committed-pool head function (#13367 / #13386) is not on main, so bounty pricing stays exactly as today and `holdemTournamentAllInPriceCountsTheBounty` is untouched (this node has no all in to call, so nothing is counted twice). Because a bounty only adds to the all in, in a bounty event an option-off all in that covers a live player is kept (`_kept_bounty_seen`).
- Where the final answer is a fold, a call or an all in, it becomes the best priced of the three, a function of the state alone. Two-way: a call or an all in can become a fold. A non-all-in re-raise is never made and an option-off non-all-in re-raise is never replaced. The commit-time run of the hold'em premium rule does not re-rule the priced answer; the commit-time shove discipline never applies (its re-raise shove line is 25 big blinds effective, the node's own limit).
- Owner rulings: this is a RE-SHOVE over a raise, never an open shove: the ruling against open-shoving 20 big blinds or more from early position does not apply, and nothing here opens. The ruling that 20 big blinds or more calls an all in of under 3 big blinds is untouched (an all-in raise is outside the node).
- Out of scope, untouched: the blinds (`holdemTournamentBlindDefenceIsRobustlyPriced`'s node), the opener facing a re-raise (`holdemTournamentOpenerFacingReraiseIsPriced`'s node), any all in to call, limped pots, deeper stacks, cash.
- No random draw, no clock, no identity: nothing reads whether a player is a person or a Horse.

Receipts: `holdem_tournament_reshove_priced_seen`, `_kept_seen`, `_kept_raise_seen`, `_kept_bounty_seen`, `_unpriced_seen`, `_prize_zone_seen`, and the per-hand rule receipts `holdem_tournament_reshove_fold` / `_call` / `_all_in`.

## Prior anchor

- Baseline: with no record every player is the measured population of his cell (each player once); the answer is the best priced action against those cells.
- Population weight: a cell's own measurement is pulled toward its parent with the weight of 20 players; a refused cell is its parent.
- Own record: none; this option reads no single player's record.
- No unshown cards: the fit reads the raiser's and callers' cards only where they were stored (Horses: the private table of their own dealt cards; people: `ca_hand_facts` where they put chips in); the engine reads only the deciding Horse's own cards and the fitted shares.

## What Was Measured While Building (fit window 2026-11-29 00:00 to 2026-12-14 00:00 Chicago, NLH tournament hands)

`server/scripts/holdem-tournament-short-stack-reshove-fit/`: 149,658 first-in opens (140,474 with the raiser's cards stored, 1,029 raisers); an early-seat open's average hand sits at 0.08-0.13 of the strength order (0 = the best hand, 1 = the worst), the button's at 0.22-0.30. 8,165 flat calls of an open. A non-blind Horse's call of a single open at 25 big blinds or less: 3,866 calls, realisation 0.759 +/- 0.035 (first half of the window 0.795, second half 0.707). 118,166 first answers to an all-in re-shove over an open (1,025 players): the raiser folds 45.8% overall (2% when it costs him under 6 big blinds more, 51% at 10-15, 79% above 15), the blinds behind 80.7%, other players behind 84.8%.

Development replay of the build (not a grade; hands with a person dealt in, Dec 13 6:00 AM to Dec 14 00:00 Chicago, before the grade window and inside the fit window): 205 hands, 1,644 Horse decisions replayed, 0 errors, 233 option nodes, 69 changed, all on the node (56 fold to all in, 12 fold to call, 1 call to all in); option false equals option absent on every decision; no seed-dependent answer; cost median 0.70 of the option-off decision. Valued on the real cards from the decision onward: +0.39 +/- 0.48 big blinds per changed decision (n 69; too few to judge, and the grade's minimum is 400).

## Evidence

Not graded, and superseded: there is no verdict for this option.

- Run 1, `reshove20/job/grade.sh "2026-12-17 00:00"` (2026-12-17 12:19 AM Chicago; output `reshove20/job/grade-2026-12-17.out`): "NOT YET: 393 changed on the node (min 400), 245 with a person still in (min 150); run again with a later end. Nothing was graded." The count step replayed 7,895 decisions (17 refused by the driver; 1,196 option nodes); no bar was computed.
- Run 2, `"2026-12-18 00:00"` (2026-12-18 12:11 AM Chicago; output `reshove20/job/grade-2026-12-18.out`): "REFUSED: the option's files differ from the graded build 6142cb5a393dfba26509c3d18f0967d55a94a840", job exit 5, preceded by git's own "fatal: not a git repository" for the grade worktree. The lane's grade guard reported the run CLEAN (no sub-step crashed; a refusal, not a grade); no hand was read and the one grade was not consumed. Cause: the worktree's registration in the shared clone had been deleted (every lane grade worktree on that drive lost it on 2026-12-17/18; working files intact), so the job's own tree comparison could not run. Lane grade worktrees are locked at pin time since.
- The pin against what merged: the job's pinned build `6142cb5a393d` and the merged commit `282f69b01ab` (#13393) differ in 4 of the pull request's 17 files: one comment line each in `server/src/engine/HorseHoldemTournamentShortStackReshove.data.ts` and `server/scripts/holdem-tournament-short-stack-reshove-fit/gen_data.py` (the same sentence, naming the fit export), two sentences of this file, and `server/src/engine/HorseLogic.ts` (9 other commits on `main` between the two; no changed line names this option). A grade of the pin would have covered the pinned build only (PLO lead-22 ruling, 2026-12-17).
- PLO lead-22 ruling (2026-12-18): this option is not re-run. Independently of the above, the lane's generic final-step law (`aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts`) found that this option keeps some of the answers it is handed (a non-all-in re-raise, an all in that covers a live player in a bounty event, an answer whose own price is not offered), so its answer is not one function of the state (mixed on 116 of 116 of that law's probe nodes; `docs/horse-root-causes.d/holdem-tournament-short-stack-reshove-kept-a-handed-answer.md`); the successor `holdemTournamentShortStackReshoveIsPricedOnEveryAnswer` (#13603) removes those paths and is the build that gets graded.

Before any run. Bars B0-B8 (flag-off including real tournament decisions, arithmetic against an independent calculation, scope, real-hand chips from the decision onward overall, with a person still in and without the most frequent person, the response model against held-out re-shoves, prize zone, HVH-TRN2 restricted plus a frozen Nov 22-29 slice of this spot, cost, determinism) are in the lane record.

## Replay

- Replay: NOT RUN (never graded and superseded by `holdemTournamentShortStackReshoveIsPricedOnEveryAnswer`: run 1 stopped at the sample minimum, run 2 was refused before any hand was read; the HVH-TRN2 restricted row was bar B6 of a grade that did not happen)

## Tests

`server/src/engine/aHoldemTournamentShortStackReshoveIsPriced.law.test.ts`: the EVs equal an independent calculation to 1e-9 big blinds and the class-range equities an independent 169 x 169 table within 0.02; the tables' shape; the two-way choice; registration; off is off (absent equals false); only fold, call or all in on the node, never a non-all-in raise; a blind facing an open, the opener facing a re-raise, a 40 big blind stack and cash hands untouched; no random draw (seeds and Math.random); cost at most 1.5x.

## Off Status

- Off status: dead. Never graded, by ruling; superseded by holdemTournamentShortStackReshoveIsPricedOnEveryAnswer.
