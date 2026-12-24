# holdemRiverBluffFoldIsPricedByPosition: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222064544_horse_option_register_holdem_river_bluff_by_position`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code and before the first hand of the grade window (lane record `plo-lead16-01BNteGa/rivbluff24/BARS.md`, sha256 `ba8b2bf7b015d16f9c6a5738aaac1490d10d0a192c455589df3bcb810eaab618`, amendment A1 included), on hands dealt from 2026-12-23 00:00 Chicago; one grade runs once from `rivbluff24/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-22 by PLO lead-24 worker rivbluff24. Successor candidate of the fold read inside the live `holdemRiverBluffIsPricedOnPeople` (ON since 2026-11-28); it acts only while that option is on and does not edit its table. Root cause: `docs/horse-root-causes.d/holdem-river-bluff-fold-had-no-position-and-no-reader.md`.

## The Defect It Answers

The live option prices a heads-up NLH cash river bluff on people's folds of 2026-10-01 to 2026-11-26 by the Horse's line and the bet's size, counting answers. Measured again with a separate parser (rivbluff24, cash, people's first answers to heads-up river first bets, each person counted once):

| Dec 8 - Dec 21                | live table | people folded | people, answers |
| ----------------------------- | ---------- | ------------- | --------------- |
| in position                   | 50%        | 49%           | 42, 118         |
| out of position               | 50%        | 39%           | 45, 148         |
| out of position, turn bet     | 44%        | 46%           | 38, 92          |
| out of position, turn checked | 58%        | 22%           | 31, 52          |

- The error is NOT position alone: it is the bluff from out of position after a checked turn. After a turn bet the table still fits.
- The crowd changed: of the 42 people answering river bets on Dec 15-21, 6 had answered one before. The table fitted both positions through Dec 14 (out of position +1 +/- 4 points on 174 answers of Nov 27 - Dec 14).
- Position is real inside one person's own answers (same person, in position minus out of position, folds above break-even): +9 +/- 4 points on Nov 1 - Dec 21, +24 +/- 8 on Dec 15-21, +4 +/- 3 before. Out of position after a checked turn people folded 17 points MORE than break-even through Dec 14 and 20 LESS since: this is the present crowd, not a law of poker, so the read is a rolling one.

## What It Does

Scope, hook, range, equity, error margin, blockers or range advantage, and sizes are the live option's (`HorseLogic.holdemOpeningPriced`, river, the brain's check with nothing to call). Two differences:

1. **His fold** is the live multiplier for the line and size times `rho`, the recent crowd's ratio for the Horse's position and line (`HorseHoldemPeopleRiverFoldRecent.ts`, `HorseHoldemPeopleRiverFoldRecentTables.json`). `rho = parent x (F + k g) / (E + k g)` over people, each one unit, k = 10; two-sided. **Mix-of-people test:** a cell is read only with 10 or more people, nobody over 0.30 of its answers, and actual minus expected beyond one standard error on the same side with everybody and without the most frequent person. Else its parent: position and line, then position, then 1 (the live average). This build: in position 1 except after a checked turn 1.11; out of position 0.83, after a turn bet 1.01, after a checked turn 0.50. His own lifetime record then moves the fold exactly as today, so an over-folder is still bluffed.
2. **A hand that beats no holding he can have** (it plays the board) bluffs only when the tie price of `HorseHoldemRiverChopAndRaise` gains: a tying hand almost never folds, and the live price counts his ties as folding. Known hands: f7775137, 1ed7f388, 28192a25.

Not included, measured: the TURN. The live turn option bets only after a checked flop, and there people fold what its table says (in position 40% against 39%, out of position 32% against 37%, each person once, Dec 8-21). A position ratio on the turn added about 100 bluffs in the forward test worth -3 to +8 +/- 8 pots per 100.

With `holdemRiverChopBetAndRaiseCallArePriced` also on, this option checks a board-playing option bluff first; that one still acts on the brain's own bets and on raises.

Receipts: `holdem_river_bluff_by_position_changed` (per hand: the live price's action and this one's), `holdem_river_bluff_by_position_tie_check`.

## What The Table Pools

Computed by the fit (`poolsOf`) from the same answers and stored in the table as `pools`, each person once.

- One ratio for every bet size: what is left of the folds is the same at every size (p 0.70, 266 answers).
- Kept apart: position after a checked turn (+9 +/- 7 points in position, -35 +/- 7 out of position, p under 0.0001) and, out of position, the line (turn bet +2 +/- 6 points, p under 0.0001).
- Position alone, over all lines, is not proven different between people in this window (p 0.22): the spot that is wrong is out of position after a checked turn.
- The hand the bettor holds is not a key and cannot be tested: people never see it.

## Prior anchor

- Baseline: equilibrium, the fold a minimum-defence player gives the bet, under the live table (unchanged).
- Population weight: PEOPLE-ONLY answers of the last 14 days, each person counted once, 10 pseudo-people of the parent; a cell that fails the mix-of-people test is not read.
- Own record: his own lifetime river answers of that size, 19.9 pseudo-answers of people's price (unchanged).
- No unshown cards: public actions only; the only hole cards read are the deciding Horse's own.

## What Was Measured Before The Window (not the grade)

- **Forward test, honest reading.** On Nov 27 - Dec 21 answers, with the ratio refitted every day on the 14 days before, a zero-equity bluff of each size really seen: the ratio removed 44 bets worth +5 +/- 14 pots per 100 (no gain shown), and predicted folds a little better (Brier +0.0053 +/- 0.0026 over the live table). While the crowd stood still it cost a little; when the crowd changed it saved. The value rests on what the grade window shows.
- **Development replay** (recorded live option bets of Nov 28 - Dec 21; two of its weeks are in the fit; decides nothing): 82 bets against people, 68 reproduced by the live step; 26 stop. All 18 out of position after a checked turn stop; the 21 recorded there returned 0.42 +/- 0.11 pots LESS than checking. In position 30 of 30 bets by hands that beat something stay (3 board-playing hands stop). Against Horses 156 of 169 stay. Over all bets 84% stay.
- **Watch: zero in one spot.** Out of position after a checked turn no option bluff against a person of ordinary record remains. The brain's own bluffs there stay, and so do bets into people whose record shows they fold.

## Replay

- Replay: NOT RUN (the replay does not reproduce a Horse's river decision with nothing to call, so the audited replay cannot say what the brain would do; the grade reprices the recorded bets of the live option, `rivbluff24/job/replay.mts`. Bets this option would ADD cannot be graded until that is fixed and are not claimed)

## Tests

`server/src/engine/aHoldemRiverBluffFoldIsPricedByPosition.law.test.ts`: every cell read or refused by the stated test; the fit counts one person once, no Horse, and expects exactly the live module's price; seven recorded bets (off identical, alone inert, on stops, keeps or tie-checks with its receipts, tournaments untouched); an over-folder still bluffed, a station never; no random draw; cost on/off under 1.5 (measured 1.01).

## Refit, Watch And Rollback

- Weekly: `node scripts/ops/holdem-fold-price-vs-actual.mjs --days 14`. A STALE cell this option bets on (exit 11) means the crowd changed again: refit (`node scripts/ops/horse-measured-table-refit.mjs --table holdem-people-river-fold-recent --window <the newest 14 days>`), new reproduction record, a new option or a new grade as the refit rules say (`docs/ops/horse-measured-table-refits.md`).
- Rollback: `node scripts/ops/horse-option-switch.mjs set holdemRiverBluffFoldIsPricedByPosition off` returns the live price exactly.

## Off Status

- Off status: booked 2027-01-14. rivbluff24/RUN-GRADE.sh: one build, one grade, on the hands of its window.
