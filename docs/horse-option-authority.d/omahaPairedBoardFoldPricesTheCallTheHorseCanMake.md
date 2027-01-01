# omahaPairedBoardFoldPricesTheCallTheHorseCanMake: Authority For The Live Switch

**State: OFF, RETIRED 2026-12-28.** Superseded by a plain repair: the paired-board fold itself now reads its 15% line on the call the Horse can make (`docs/horse-root-causes.d/the-paired-board-fold-priced-a-call-the-horse-could-not-make.md`), so this option can change nothing and is never switched on. **Evidence NOT MET:** its one grade, booked for 2027-01-23, was withdrawn by the lead before any hand of its window was read. That is neither a pass nor a fail. The text below is the record as it was built. It shipped dark (default OFF in source, read `=== true`; registered by migration `20261225070709_horse_option_register_paired_board_fold_callable_price`); its bars (lane record `plo-lead16-01BNteGa/hupair31/BARS.md`, sha256 `8a4e169c53395381ce1e67b40ab5befeef544486c41010a831aea9b42e07715c`) were written and hashed before any option code.

Built 2026-12-25 by PLO lead-26 worker hupair31. Owner: a 20 bb+ stack calls an all-in under 3 bb; a cheap all-in call is priced, never folded by a blanket rule; no blanket rules. Root cause and guards: `docs/horse-root-causes.d/the-paired-board-fold-priced-a-call-the-horse-could-not-make.md`.

## What It Does

PLO4, PLO5 and PLO6, cash and tournaments, high only, one board. The paired-board fold (`HorseLogic.pairedBoardFold`, `ploPairedBoardMustFold`) leaves a call that needs under 15% equity to the brain. It read that price on the whole bet faced. With the option on it reads it on the call the Horse can make (`pairedBoardCallablePrice`): the bet faced capped at the Horse's stack, over the pot less the part of every other bet the Horse cannot match.

- Under the line: the fold stands aside and the decision the brain already priced stands.
- At or over the line: the fold runs exactly as before, and every other exception of the fold is untouched.
- A bet within the Horse's stack: the same number either way, so nothing changes.
- It never turns a call into a fold, reads no card and no identity, and draws no random number.

Off (unset, false, a truthy non-boolean): the fold reads the whole bet faced, exactly as before.

## Receipts

`omaha_paired_board_fold_callable_price_stood_aside` (one per decision where the fold stood aside); per-hand rule receipt `omaha_paired_board_fold_callable_price_changed` (fold to the standing action).

## Prior anchor

- Baseline: the paired-board fold as it runs today, with its 15% line read on the whole bet faced.
- Population weight: none. The option holds no table and no fitted number; the 15% line is the rule's own.
- Own record: none read.
- No unshown cards: public chip counts only (the Horse's stack and street bet, the other seats' street bets, the pot, the bet faced).

## What Was Measured Before The Window (not the grade)

- cheapfold21 forward read, Chicago days Dec 17 - 23 (Omaha tournaments, flop and turn, the call all-in at an effective price under 15%): 61 folds, 59 priced, calling worth +135.5 bb (SE 58.4). 38 carry the paired-board fold in their decision record; 36 priced, +120.7 bb (SE 56.2); first half +13.4 (n 18), second half +107.3 (n 18); PLO4 +97.2 (n 23), PLO5 +8.8 (n 5), PLO6 +14.8 (n 8). All Horse-only hands but 2 (every card known).
- The fold test recomputed on the stored nodes: 40 firings, mean whole-bet price 0.227, mean callable price 0.071, mean stack 1.66 bb, bet faced 8.9 times the stack; with the option's input 40 of 40 do not fire.
- The engine's prize utility preferred the call in 30 of the 31 records that hold it.
- Volume: about 5 such decisions a day since Dec 11 (Omaha tournament hands fell from 6,852 - 12,480 a day to 872 - 2,115).

## Bars (hashed before the option code)

`hupair31/BARS.md`: B1 total value of the changed decisions above 2 SE with at least 100 priced; B2 both 14-day halves above 0; B3 Horse-only (every card known) above 0; B4 no game and not cash under -2 SE at 30 or more; B5 the prize utility prefers the call in at least 90%; B6 scope (0 changed decisions with the bet within the stack, outside Omaha or on an unpaired board; 0 calls turned into folds); B7 every changed decision under 0.15 on the callable price; B8 off is off; B9 cost under 2x; B10 owner rules. Window: Chicago days 2026-12-26 to 2027-01-22 (28 days by `scripts/ops/horse-grade-bar-power.mjs`), one run on or after 2027-01-23.

## Tests

`server/src/engine/aPairedBoardFoldPricesTheCallTheHorseCanMake.law.test.ts` (three real nodes, the line, in-stack identity, off is off, the arithmetic, the source, the cost).

## Replay

- Replay: NOT RUN (the changed decisions are computed exactly from the stored node on the pinned tree, no replay and no random draw; see the bars)

## Evidence rows

Evidence NOT MET: the one grade has not run. The option stays OFF until it passes; a fail or a refusal keeps it OFF.

## Off Status

- Off status: dead. Superseded on 2026-12-28 by the plain repair of the paired-board fold; its booked grade was withdrawn unread.
