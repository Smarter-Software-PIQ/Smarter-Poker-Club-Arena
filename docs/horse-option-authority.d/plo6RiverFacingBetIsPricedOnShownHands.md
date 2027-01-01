# plo6RiverFacingBetIsPricedOnShownHands: Authority For The Live Switch

**BARRED (lead-28, 2026-12-28): not to be switched on.** Its table is fitted on every bettor unlabelled and people are under 5% of its players. The owner's order of 2026-11-26 is that measured tables come from people only. It stays OFF until a people-only table is shown or the owner changes that order.

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261221022652_horse_option_register_plo6_river_shown_hands`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/plo6river24/BARS.md`, sha256 `bd8036bc51ec9536122429f02dbc922caec6fedfa61a5488c0da147479fba931`), on hands dealt from 2026-12-22 00:00 Chicago; one grade runs once from `plo6river24/job/grade.sh` through the lane's grade guard. Nothing here claims MET. Prediction recorded before the window (lane LOG): bar B3 (value-only bettor) fails by construction for a population-range price that adds calls (held-out Dec 14-20: -56 pot units over 3,494 nodes); the lead decides whether to grade.

Built 2026-12-20 by PLO lead-24 worker plo6river24 (owner orders: PLO6 audited and improved fully; decide from the price, the cards and measured data, never a blanket rule; who a player is never selects a strategy). Successor of `plo6RiverFacingBetIsCompositionPriced` (#13010, NOT MET: borrowed PLO4 bettor cells). Root cause and guards: `docs/horse-root-causes.d/plo6-river-facing-bet-family.md`.

## What It Does

PLO6 cash (table), one board, no bomb pot, no All-In-Or-Fold, no hi-lo, pot-limit, the RIVER; the Horse faces the first wager of the river, or a raise of its own river wager; heads-up or multiway with at most four other live players.

1. **The bettor's range is what PLO6 bettors show.** The strength histogram (share of unseen six-card holdings that beat the shown hand, the river-opening bins) of PLO6 cash river wagers answered by a CALL and shown at showdown, by kind (first wager / raise) and size (pot share: up to 0.35, 0.6, 0.85, over), the turn line when that cell qualifies; every bettor unlabelled; each player counted once (the mean of the players' own histograms). Wagers answered by a fold or a raise are not read (after a raise whether his hand is seen depends on his hand). Fit: `scripts/ops/plo6-river-shown-composition-fit.mjs` on Nov 1 - Dec 20 2026 (7,387 wagers, 1,347 read, `HorsePlo6RiverShownRangeTables.json`).
2. **PLO6 only; dominated cells refused.** A cell with one player over 0.30 of its wagers or of its read hands, or under 20 players with a read hand, is refused: no change. No PLO4/PLO5 cell exists (law `aPlo6RiverPricingReadsNoOtherGame`).
3. **Equity.** Heads-up exact (six-card card removal over the strength bins, `omahaOpeningBinsOnBoard`). Multiway: a card-seeded sample of 1,200 disjoint showdown sets; the bettor and players already in drawn from the cell, players still to act uniform over the unseen holdings; each other player from his own seeded stream (`HorseOmahaFieldDraws`, source `plo6ShownRiver`).
4. **Error and the band.** Error = the spread of the equity over the cell's per-player histograms / sqrt(players), plus the sampling error multiway. price = call / (pot + call). A fold becomes the call when equity - price >= 2 errors; a call becomes the fold when price - equity >= 2 errors. Inside the band, or with no usable cell, the decision stands. A raise is never made or removed. Where the call is priced, the paired-board fold stands aside. Outermost of the PLO6 river facing-bet chain.

Per-hand rule receipt `plo6_river_shown_priced_changed`; telemetry `plo6_river_shown_priced_called`, `_folded`, `_paired_fold_not_run`. The response validator admits the change only under the decision's own option, re-run on the request (`plo6ShownAdmits`).

## Prior anchor

- Baseline: the engine's existing PLO6 river answer (V58/V59, the paired-board fold and the category tables); the option replaces fold <-> call only outside the error.
- Population weight: the PLO6 shown-hand table above (people are under 5% of its players; no person cell is measurable: at most 16 read players, top share 0.18-0.67).
- Own record: none read (no per-bettor record of PLO6 river shown hands exists in the engine).
- No unshown cards: the deciding Horse's own cards and the public state; no identity input.

## What Was Measured Before The Window (not the grade)

Fit and measurement data end 2026-12-20 23:59 Chicago; the grade window starts 2026-12-22 00:00.

- First table (raise-answered wagers that later folded put in the weakest bin, the plo6-river-v2 rule): on Dec 14-20 Horse-only river nodes its added calls lost 4.8 bb each (n 563); predicted equity 0.53, realised 0.24. Fixed at the source (only called wagers read).
- Held-out (table fitted to Dec 13, tested on Dec 14-20, 3,550 river facing nodes, production switch rows of Dec 20): 274 judged changes with every opponent's cards known (Horse bettors): +14.2 +/- 5.4 bb per changed decision (z 2.6); fold -> call 226 at +13.5, call -> fold 48 at +17.1. Still optimistic: predicted 0.50, realised 0.36 (price 0.26). No person-bettor change had known cards.
- Simulated bettors over all 3,494 nodes: value-only -56 pot units (off -54, on -110: fails bar B3); bluff-heavy +147 (passes B4; folds 2,812 -> 2,628).
- Cost: verdict median 0.5 ms (max 6.1 ms multiway); on/off decision ratio median 0.99, p95 1.10.

## Replay

- Replay: NOT RUN (the grade's bar B6 replays the HVH48 auditor C PLO6 set with the judge resolved on 2026-12-20: a change counts only where the option-off arm is seed-stable; see the root-cause file)

## Tests

`aPlo6RiverFacingBetIsPricedOnShownHands.law.test.ts` (five real Horse-only nodes: heads-up fold -> call and call -> fold, multiway fold -> call, a call of a raise -> fold, a node inside the band standing; every change outside 2 errors; validator admits exactly the change; off is off; one function of the node; scope; cost under 3x), proven to fail with the rule removed (4 of 9). `aPlo6RiverPricingReadsNoOtherGame.law.test.ts` (no cross-game range, no dominated cell, no blanket river fold over the priced call), proven to fail with a borrowed literal and a 0.35 cell.

## Watch And Rollback

If trialled: any receipt outside PLO6 cash river, a decision over 50 ms, or a person-bettor result below zero over 30 changed decisions: roll back.

## Off Status

- Off status: booked 2026-12-25. plo6river24/RUN-GRADE.sh, tried weekly; needs 150 changes, 20 of them facing a person (likely 2027-01-12).
