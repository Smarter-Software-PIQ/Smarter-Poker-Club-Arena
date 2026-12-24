# holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request (`supabase/migrations/20261222041026_horse_option_register_all_in_call_priced_on_prize_and_over_c.sql`). Not graded yet: one build, one grade, on hands dealt from 2026-12-25 00:00 Chicago (lane `shortcalls24/job/grade.sh`, run by the lane lead through the lane's grade guard; it refuses below 400 changed decisions, 120 of them near the money). Its bars (lane `shortcalls24/BARS.md`, sha256 a84ba466, `BARS-AMEND-1.md`, f5287525, and `BARS-AMEND-2.md`, 6e7bf247) were hashed before this wiring and before any hand of its grade window existed; the pricing model itself was drafted before them as the measurement's valuation model, which the bars say.

Built 2026-12-21 by PLO lead-24 worker shortcalls24 (branch `agent/plo-lead24/allin-call-prize-pricing`) on the owner's order of 2026-12-21: short-stacked Horses must understand the value and position they are in, how important it is to finish in the money, and protect their stack. Standing rulings it keeps: no blanket rule (the price decides at every stage), Horses are not made passive, a stack of 20 bb or more facing an all in of under 3 bb calls with almost anything, identity never selects a strategy.

## Why

Measured on hands dealt 2026-12-04 to 2026-12-21 11:40 AM Chicago (public records; field stacks from each player's latest stack; exact Malmuth-Harville on the event's real prizes; the runout's luck removed; each player one cluster; hundredths of a percent of the prizes paid):

- Near the money (within 5% of the field, or the bubble) a Horse's cold call of an all in at 15 bb or less loses -13.6 +/- 2.2 (n 1,134) against a free fold and -9.1 +/- 2.2 against a fold charged what waiting really costs, with `holdemTournamentAllInCallIsPriced` ON. An independent check read -14.0 +/- 2.6 (n 1,118).
- Folds give nothing away: 15,012 Horse folds to one Horse all in, both hands known, would have lost as calls at every stage and depth. So this option only removes calls.
- Cause: `docs/horse-root-causes.d/the-all-in-call-price-read-no-prize-and-no-over-callers.md`.
- On the same hands the price tells the calls apart: inside its scope the 3,722 calls it folds lose -12.3 +/- 1.3 each (near the money -20.0 +/- 2.7, n 741), the calls it keeps gain +6 to +8. Seen data, never a grade.
- Omaha: no cell of 100 or more decisions clears 2 standard errors; nothing built.

## What It Does

The LAST step of a preflop decision (`HorseLogic.holdemAllInCallPrizeFinal`; pricing in `server/src/engine/HorseHoldemTournamentAllInCallPrize.ts`, prize value from the open-jam option's exact `PrizeValue` in `HorseHoldemTournamentShortStackOpenJamPrize.ts`, one implementation for both), where the answer puts chips in against an all in, the Horse has not raised, called or limped before in the hand, the effective stack is 25 bb or less (the live price's own limit) and at most three opponents are in the pot:

- CALL: every combination of up to three opponents (the all ins and callers in the pot, then the players behind, each at his measured rate of calling an all in that has been called); side pots settled layer by layer; the all in read from the measured range of its role, a caller as the top of all hands at his measured rate.
- FOLD: the all in is answered by the players behind without the Horse, and the pot goes to one of them: another player's bust is worth money to a Horse that folded.
- Each final state is the Horse's exact prize equity over the whole field (every other table included), by quadrature: no clock, no random draw, the same whatever the order of the field. A stack of 15 bb or less is charged `ALL_IN_CALL_WAITING_SHARE` (0.14) of an orbit's forced bets, fading out between `ALL_IN_CALL_WAITING_FULL_BB` (15) and `ALL_IN_CALL_WAITING_NONE_BB` (21), after a call as after a fold: measured on 60,000 real folds, 0.14 +/- 0.05 of an orbit at 18 bb or less, 0.02 +/- 0.06 at 18 to 30. No seat order enters it, so a dead small blind cannot misplace it.
- Where the fold is worth more by over `ALL_IN_CALL_CLEAR_SE` (1) standard error of the range read, the call, or a re-raise over the same all in, becomes the fold: one answer at a node whatever the engine's draw handed in. Anywhere else the answer stands. It makes no call, raise or all in.

Stands aside: satellites (their own option), All-In-Or-Fold, late registration, re-entry or rebuy open, two or fewer left, an untrusted or incomplete context, cash; the short all-in rule and the crumbs rule keep their calls; a stack of `ALL_IN_CALL_PRIZE_BIG_STACK_BB` (20) or more facing an all in of `ALL_IN_CALL_PRIZE_SHORT_ALL_IN_BB` (8) or less is never made to fold (the seen losses there are small, -3.3 +/- 1.5); a knockout event where the Horse covers an all in, or with a bounty-head option on. In a knockout event where it is covered, the bounty money still in play is counted per chip (a mystery event before its chests open: the whole bounty pool; after they are gone: none). Other constants: `ALL_IN_CALL_MAX_OPPONENTS`, `ALL_IN_CALL_MIN_BRANCH` (`docs/horse-prize-pressure-thresholds.json`).

Order against the other options (`docs/horse-option-preemption.json`): it runs after `holdemTournamentAllInCallIsPriced` (whose code and tables are unchanged) and after the chip Nash first-caller chart, and overturns only their calls; where they fold it does nothing. The re-shove options act on one raise that is not all in, the open-jam option on a hand folded to the Horse: no decision belongs to two of them.

Shared lines edited (unchanged with this switch off): `HorseLogic.ts` imports the module, holds the reader and the final step above `holdemPremiumAggression`, and wraps `holdemShortStackReshoveFinal` in the captured run; the frozen final-step law gains this option's entry.

Receipts: `holdem_tournament_all_in_call_prize_priced_seen`, `_unpriced_seen`, and the per-hand rule receipt `holdem_tournament_all_in_call_prize_fold` at the change site.

## Cost

The law holds a priced decision to 1.5 times the option-off decision. It read 1.19 to 1.73 on the same code (one hosted failure, 2026-12-22), for two reasons, both fixed: the price folded the hand's players into the field anew for every outcome (about 40 per decision), and the whole hand list was timed as one 8 ms block. `PrizeValue.at` now computes once what the outcomes share, and card removal in `equityVsRange` is a table: about 1.23. The law times hand by hand and proves it still fails when a decision is made twice or priced three times. Answers are unchanged: 207,248 prices of real all-in spots, 0 other verdicts, largest difference 6e-16; `equityVsRange` and the open-jam price are the same bits.

## What The Table Pools

Declared with its tests as `pools` in the option's declaration (2026-12-22, worker mergetrain26, seen hands of Dec 16-21 only; each player one cluster). The test prices real Horse first calls of a first-in all in, entry closed, with this module and a one-place payout, so the price is in chips and can be held against what the call earned.

- One table and one price for every hand class the Horse calls with: the price misses by the same amount in each (p 0.52 over five strength groups, n 11,358).
- Kept apart: the answerer's role and the callers so far (both p under 0.0001).
- Seen on the way: in chips the price is kind to calling, by -0.06 +/- 0.06 bb with nobody behind, -0.33 to -0.45 with one to three players behind and -0.79 +/- 0.09 with four or more (n 2,799). So it folds too few calls there, never too many.

## Prior anchor

- Baseline: every player behind is the measured population of his cell (callers so far, kind of all in, role, chips to add, stack share); each player once; 30 players a cell, none over 30%.
- Population weight: none; a thin cell reads the next broader one.
- Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards; the fit reads no hole card.

## Evidence

Not graded. Before the grade only seen-data work (hands dealt up to 2026-12-21 11:40 AM Chicago), recorded in the lane log `shortcalls24/LOG.md`; none of it is a grade.

## Replay

- Replay: NOT RUN (the one grade replays the window's all-in nodes, arms off / on / offf, seeds 1, 7, 42)

## Tests

`server/src/engine/aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls.law.test.ts`: see `docs/laws.d/server-src-engine-aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls.md`. `aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts` probes it with every answer the engine can hand it. `tests/unit/horseTournamentPrizeByDecision.test.ts` holds the weekly read.

## Off Status

- Off status: booked 2026-12-29. shortcalls24/RUN-GRADE.sh; needs 400 changed decisions, 120 and 200 in its two cuts.
