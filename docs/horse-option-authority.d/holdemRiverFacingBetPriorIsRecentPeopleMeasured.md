# holdemRiverFacingBetPriorIsRecentPeopleMeasured: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261221182251_horse_option_register_holdem_river_facing_bet_prior_recent_p`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/holdemfb24/BARS.md`, sha256 `bfd27df3b2b97981d6383c3972b7b587ecb18823a29713de5d266ea359983721` (A1 corrected only the readiness date estimate)), on hands dealt from 2026-12-24 00:00 Chicago; one grade runs once from `holdemfb24/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-21 by PLO lead-24 worker holdemfb24 (owner orders: no blanket rules, every threshold a price; "the stats need to be used against human players, not horses"; who a player is never selects a strategy). Successor candidate of the live `holdemRiverFacingBetPriorIsPeopleMeasured` (ON since 2026-11-29), whose table and code path are not edited. Root cause: `docs/horse-root-causes.d/measured-tables-go-stale.md` (section "The live Hold'em river facing-bet table measured a crowd that left").

## Off Status

- Off status: booked 2027-02-20. holdemfb24/RUN-GRADE.sh (bars holdemfb24/BARS.md, hashed before the code): not graded; its window opened 2026-12-24 00:00 Chicago and it needs 20 changed decisions with a person, about 2.5 a week, so an earlier run answers NOT READY and uses nothing up.

## The Defect It Answers

The live option prices a Horse's NLH cash river call or fold facing a heads-up first bet on `HorseHoldemFacingBetPeoplePriorTables.json`: people's shown river first bets of 2026-10-22 .. 11-27. On hands of 2026-12-07 .. 12-21 (refit24 drift read, each player one unit) that table drifted in 55 of 111 judgeable cells (chance about 6). People's called cash river first bets: 0.64 not-top (55 bets, 23 people) against 0.38 stored (144 bets, 40 people; reproduced exactly). Bet-weighted, each person once: 0.56.

Why (holdemfb24, measured before any fit; lane LOG, `out-1ab.json`): **who bets, not how**. Only 5 people bet in both windows (14% of the old bets, 9% of the new); 18 newcomers are 0.64 not-top (50 bets) and 35 leavers were 0.37 (124 bets); the new window with the 5 stayers held at their old rate reads 0.62 against 0.64 as played. The stayers' own change, +0.22 +/- 0.33 per person (5 people), cannot be read. The old window's largest bettor (30 bets, 21% of its cash bets, 0.13 not-top: a value bettor) is absent from the new one. People differ from each other beyond chance over both windows (permutation p 0.0025; old window 0.008; new window alone 0.32).

Consequence on the Dec 7-21 decisions (price replay of every recorded Horse fold or live-option call facing a heads-up cash river first bet, 247 decisions, the live module reproduced on 247 of 247; the bettor's own record as of the decision from has_human showdowns; the grade's own `job/replay.mts`): with this option's table 21 decisions change (19 fold to call, 2 call to fold), 5 with a person (3 people), 16 with a Horse bettor. The person changes valued against the recent range: +16.1 +/- 8.7 bb (against the stored range -3.5). The Horse-bettor changes valued exactly on Horse-held cards: -28.7 bb (6 of 16 win; the replay holds no Horse-only hand, so Horse bettors' own records are incomplete). A bet-weighted refit with no person rule changed 23 decisions, 7 with a person, and its 16 Horse-bettor changes lost -324.8 bb exactly (2 of 16 win): heavy value bettors set its cells. The change is small: about 2.5 decisions a week with a person.

## What It Does

Exactly the live option's scope and price (NLH cash table and Lightning, one board, heads-up at the bet, facing the river's FIRST bet, the brain's FOLD becomes a call when the call's value clears its error; never folds a brain call, never raises, nothing facing a raise), with the population cells read from `HorseHoldemFacingBetPeoplePriorRecentTables.json` (`HorseHoldemFacingBetPeoplePriorRecent.ts`, `HorseLogic.holdemRiverFacingBetOnRecentPeople`):

1. **A rolling window.** Fitted by the repository fit on the 14 days before the fit (this build: 2026-12-07 06:00Z .. 2026-12-21 18:00Z, declared before the fit). The next refit is one command and a PR: `node scripts/ops/horse-measured-table-refit.mjs --table holdem-facing-bet-people-prior-recent --rolling-days 14`, copy the scratch table to `server/src/engine/`, record its reproduction (`--reproduce`) and its window in the declaration.
2. **Each person counted once.** A river cell is the mean of its bettors' own region shares (`--each-person-once`); its count is its people; the 20 pseudo-units of each shrink step stand against people.
3. **No cell one person owns.** A river cell is read only with at least 5 people and no person above 0.30 of its bets; otherwise its parent (size x line x pot -> size x line -> size, cash -> size, all formats -> the equilibrium anchor). Read in this build: any-format size cells (4), cash a<40 (all, b, b|single, x), b40-70, c70-110, c70-110|x. Refused (people / largest share): every size x line x pot cell but a<40|b|single, and a<40|x|single (6 / 0.33), b40-70|b, b40-70|c, b40-70|x (4 / 0.40), c70-110|b (2 / 0.67), c70-110|c (3 / 0.33), d>110 (3 / 0.33) and every d>110 line.
4. **His own record as today.** The bettor's own shown river bets of the line and size against K = 9.5 pseudo-bets (the live measured between-bettor strength); the new window does not measure a different one (its people show no spread beyond chance).

On, it supersedes the live table (the live path is skipped when this option is on; when it is off the live path runs exactly as before). Reads no other option's switch (the off mean-error margin is not read). Receipts `holdem_river_recent_people_prior_{call,fold_stands,own_record_read,unpriced}`; per-hand rule receipt `holdem_river_recent_people_prior_call`.

Shared lines touched: `HorseLogic.ts` imports `holdemFacingBetRecentOwnShares`; the decidePostflop gate of the live option gains `opts.holdemRiverFacingBetPriorIsRecentPeopleMeasured !== true &&` with this option's own gate before it; the new method sits after the live one. `scripts/ops/holdem-people-facing-bet-prior-fit.mjs` gains `--each-person-once` (without it the output is byte-identical: the live table still reproduces 276 of 276). `horse-measured-table-refit.mjs` gains `--rolling-days` and a first fit with no stored table; `horse-measured-table-fits.mjs` and `horse-measured-table-drift-lib.mjs` gain this table's fit and drift adapter.

## Prior anchor

- Baseline: equilibrium, the indifference bluff share `s / (1 + 2 s)` of a bet of `s` pots (the live anchor).
- Population weight: PEOPLE-ONLY river first bets of the last 14 days, shown cards only, each person counted once, cells under 5 people or with one person over 0.30 of their bets refused for their parent; 20 pseudo-units per level.
- Own record: his own shown river first bets of that line and size, 9.5 pseudo-bets of people's cell (the live measured strength).
- No unshown cards: cells and the store hold cards shown at showdown only; the only hole cards read at the decision are the deciding Horse's own.

## What Was Measured Before The Window (not the grade)

- Held-out calibration (bar B3, run once before any grade): fitted 2026-12-07 06:00Z .. 12-17 06:00Z, tested on people's called cash river first bets of 12-17 06:00Z .. 12-21 18:00Z (39 bets, 15 people): actual 0.440 not-top, predicted 0.336, error -0.103 +/- 0.108 (limit 0.245): PASS. The stored table on the same bets: 0.384, error -0.056 +/- 0.109. The refit is not shown better than the stored table out of sample: that is for the grade to read.
- Horse folds to people's river first bets (Dec 7-21 cash, 82 folds): the folded hand was ahead of the stored table's implied range 8 times, of the recent table's 17 times.

## Replay

- Replay: NOT RUN (the grade's bar B8 replays every recorded Horse fold or live-option call facing a heads-up NLH cash river first bet of the grade window with the committed price, stored against recent; the audited replay sets hold no recorded river fold, as for the live option)

## Tests

`server/src/engine/aHoldemRiverFacingBetPriorIsRecentPeopleMeasured.law.test.ts`: the table (each person once, declared window, no Horse bet); the reader (every failing cell refused and its parent read; own record with the live K; determinism, nothing drawn from fastRandom); the live option's nine recorded nodes (off identical for absent, false and truthy non-booleans; on a call or the fold with its receipt; with the live option also on the live path never fires; a tournament copy untouched; a bettor shown with air is called and with the nuts is not; a bet into two players not priced); the live method's text carries nothing of this option; cost on/off under 1.5, read only when both sides have settled, with a real-cost mutant that must fail it. Measured 1.50 to 1.61 on 2026-12-24 (three settled readings) before `holdemFacingBetRegionWins` sorted its 990 holdings without a comparator, 1.19 to 1.28 after; the live option reads the same function and gains the same time, and its answers are the same numbers (400 rivers against the first form, and the flag-off replay).

## Watch And Rollback

Set the switch row off (`node scripts/ops/horse-option-switch.mjs set holdemRiverFacingBetPriorIsRecentPeopleMeasured off`). Rollback triggers for a live trial: calls added against people losing more than 2 standard errors below zero after 30 added calls, any error receipt, or the weekly drift read (`horse-measured-table-drift.mjs --all`) exiting 11 on this table.
