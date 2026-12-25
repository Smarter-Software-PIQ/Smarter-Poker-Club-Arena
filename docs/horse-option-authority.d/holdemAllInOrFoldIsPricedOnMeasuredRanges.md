# holdemAllInOrFoldIsPricedOnMeasuredRanges: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; `off` only: the standing owner hold on All-In-Or-Fold widening, `OFF_ONLY_PATTERNS` in `HorseOptionSwitch.ts`, covers every option named for the format, so the engine and the database refuse `shadow` and `on` until the owner lifts it for this option by name). Registered by its register migration in this pull request. Not graded yet: one build, one grade, on All-In-Or-Fold events started from 2026-12-24 00:00 Chicago (lane `aof24/job/grade.sh`, run by the lane lead through the lane's grade guard; it refuses below its minimums). Its bars were hashed before this code was committed and before any hand of its window existed (`plo-lead16-01BNteGa/aof24/BARS.md`, sha256 `0eea292448ac580ece01e50ec7395cf4fa59a49009708f7386b5dfefcdcef38b`, 2026-12-22 Chicago); they disclose that a prototype was developed on seen hands (Nov 6 - Dec 21) first. No live shadow sample is evidence for it. This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-22 by PLO lead-24 worker aof24 (branch `agent/plo-lead24/aof-priced`) from leak 7 of the lane's tournament preflop audit (`trnpre24/REPORT.md`), under the owner's orders of 2026-12-17 (root causes, not patches) and the standing rulings: no blanket rule, identity never selects a strategy, a stack of 20 big blinds or more calls an all-in under 3.

## Off Status

- Off status: owner hold. Owner hold: All-In-Or-Fold widening: held off-only in the engine and in the database until the owner lifts it by name. Its one grade (aof24/RUN-GRADE.sh) reads recorded hands and lifts nothing.

## Why

Measured on every All-In-Or-Fold hand on file: 90,125 hands, 720,118 decisions, 18 full daily Free Buys of Dec 4-21 (lane `aof24/STEP1.md`). Values are big blinds of prize chips, with every Horse's real cards and the answers players really give; they match 118,000 really played all-ins within 0.14.

- The audit's finding holds between 16 and 40 big blinds: JJ, QQ, KK and AK folded to one all-in gave up 4.8 +/- 0.8 (16-25 bb, n 113) and 6.1 +/- 1.0 (25-40 bb, n 223). Over 40 bb the fold is right against this field (-5.1 +/- 2.3, n 196): it shoves 4 to 6% of hands there.
- The larger leaks are elsewhere. Held out (tables fitted on Dec 4-13, judged on Dec 14-21): folds to two or more all-ins +2.94 +/- 0.14 each (n 1,243), first-in folds +0.87 +/- 0.06 (n 1,983), and all-ins that should be folds +0.58 +/- 0.10 each on what they really won or lost (n 7,692).
- Cause in source: `HorsePreflop.ts` answers the whole format with one strength bar plus 0.006 per big blind, no range and no pot; the priced all-in call stops at 25 bb. Root cause: `docs/horse-root-causes.d/all-in-or-fold-had-one-bar-and-no-price.md`.

## What It Does

Preflop, No Limit Hold'em, a tournament dealt All-In-Or-Fold (`gs.allInOrFold`), not a satellite, not a bounty event. The finished answer (`HorseLogic.allInOrFoldPriced`) is compared with the price of the all-in against the fold (`server/src/engine/HorseAllInOrFoldPrice.ts`):

- each player already all in holds the range players of these events went all in with from his place: first in by players behind and depth; over one all-in by its size, the first shover's seat and the big blind; over two or more by size. Every cell apart for hands with and without an ante: an all-in of the same size is answered 2% of the time without one and 13% with one;
- each player behind answers at the measured rate of his place; up to three opponents, every side pot, exact heads-up equity, the measured multiway table; no draw;
- a lost chip weighs `ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT` (1.12) while rebuys or entry are open (measured 1.08 to 1.21: a rebuy of 1.00 buys chips worth 0.65 to 0.73), and afterwards what the exact prize value of the real field says (`PrizeValue`);
- the price is taken twice: on the measured ranges, and on the ranges of a table where every player prices (`HorseAllInOrFoldSolved.data.ts`, solved from the measured ones). An early-level shove is answered 1 to 2% of the time today, so nearly any hand would steal; that profit ends when the field prices too, and it is not taken.

Both readings beyond 0.1 bb the same way: that answer. Anything else keeps the answer the decision had: a cell under 30 players, more than three all in, no trusted field after entry closed, the ruling on an all-in under 3 bb, stacks over 250 bb.

Constants (`docs/horse-prize-pressure-thresholds.json`): the entries of `HorseAllInOrFoldPrice.ts`.

Order: it reads the finished answer, so where it is on `holdemTournamentAllInCallIsPriced` (which answers calls up to 25 bb there) and `aofClosingSeatNashCall` no longer decide an All-In-Or-Fold table it can price (`docs/horse-option-preemption.json`).

Receipts: `all_in_or_fold_priced_seen`, `_close_seen`, `_unpriced_seen`; per hand `all_in_or_fold_priced_all_in`, `all_in_or_fold_priced_fold`.

## Prior anchor

- Baseline: how often players of these events go all in, by place, from 717,245 decisions of 990 Horses and 29 people; public actions, Horses' own cards, people's shown cards.
- Population weight: each player counts once in a cell; a thin cell leans on the same depth or size over all seats with the weight of six decisions. 99% of the players are Horses, so when this is on the measured table goes stale by its own effect; the second reading is there for that, and the table is refitted (`all-in-or-fold-ranges`) within a month of a switch.
- Own record: none. People who act shove 38% of hands first in at 28 bb and more against the Horses' 8%, and no record of a player's All-In-Or-Fold play exists to read: big hands folded to a person's deep all-in (+15.4 +/- 2.5 bb, n 22) are only partly repaired here.
- No unshown cards: a person's card counts only where `hand_history.showdown` has him with `mucked` false.

## Evidence

Not graded. Seen-data development only (Dec 14-21 with tables of Dec 4-13, not a grade): the figures above; all-ins fall (first in x0.93, facing an all-in x0.89), busts fall by about 229 an event, 40 of them within 1.25x the money or paid; JJ+ and AK facing an all-in at 16-40 bb fold 95 times instead of 177 of 1,106.

## Replay

- Replay: NOT RUN (the one grade replays the window's decisions, arms off / offf / on, seeds 1, 7, 42)

## When The Hold Is Lifted

The registry refuses these declaration entries while an option is held off-only, so whoever lifts the hold adds them in the same change: `handReceipts.ruleReceipts` = `all_in_or_fold_priced_all_in`, `all_in_or_fold_priced_fold`; `costLaw` = `engine/anAllInOrFoldDecisionIsPricedOnMeasuredRanges.law.test.ts` (its cost case is already there); `shadowStage` = `{ "games": ["nlh_tournament"], "streets": ["preflop"] }`; then the acted-receipts generator.

## Tests

`server/src/engine/anAllInOrFoldDecisionIsPricedOnMeasuredRanges.law.test.ts` (against exact pot odds and an independent play-out, both directions, a price at every depth, every input it must read, both readings, the real field near the money, where it stands aside, receipts, no draw, cost at most 1.5x).
