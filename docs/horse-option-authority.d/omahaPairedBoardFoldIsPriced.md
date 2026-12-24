# omahaPairedBoardFoldIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222173533_horse_option_register_paired_board_fold_priced`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/pairedfold25/BARS.md`, sha256 `bc35683c949ae2e54f9ed80317b9aa459930a173f51c29d429a09230ea6530fc`, amendment 1 `63c94c143687c96d7b16c82e1074fc5ec9d3af5941f5b9e7d5b0a4c4a25db570`), on hands dealt from the first Chicago midnight after the grade tree's pin; one grade runs once from `pairedfold25/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-22 by PLO lead-24 worker pairedfold25. Owner 2026-10-25: a Horse must not call off a stack on a paired board without a full house. Owner 2026-11-15: that rule is rewritten: no blanket rules; folds and calls depend on the hand, the player and the pot size to value, "NOT ALWAYS FOLD TO A BIG BET". PLO6: if it is not the nuts it is probably not good. Root cause and guards: `docs/horse-root-causes.d/paired-board-fold-was-never-priced.md`.

## What It Does

PLO4, PLO5 and PLO6, cash and tournaments, high only, one board, no bomb pot; the flop, the turn and the river, except the PLO6 river (owned by `plo6RiverFacingBetIsPricedOnShownHands`). It acts only where the paired-board fold (`HorseLogic.pairedBoardFold`, `ploPairedBoardMustFold`: below a full house, a committing bet, a price of 0.15 or more) is about to turn a call into a fold.

1. **Hand.** The exact share of unseen two-card holdings that make a better Omaha hand than the Horse's on this board, the Horse's own cards and known dead cards removed, so its blockers to the full houses and quads count (`pairedFoldBeatenShare`).
2. **Range.** A measured table (`HorseOmahaPairedBoardFoldPriceTables.json`): the mean all-in equity that hands of that share had against the actual cards of the bettors of the same cell: game group (PLO4/5, or PLO6 on its own rows), cash or tournament, street, first bet or raise, bet size (under 45%, 45-80%, 80% of the pot or more), heads-up or multiway; its error clustered by bettor. A cell prices a call only with 30 decisions and 10 bettors; a thinner cell backs off to the pooled heads-up/multiway cell, then to the pooled cash/tournament cell, and otherwise prices no call. One table for every bettor: no identity is read.
3. **Price.** call / (pot + call), the part of an all-in the Horse cannot match left out, plus the tournament survival premium x sqrt(stack share of the call), exactly as `omahaPairedBoardFoldRespectsPrice` adds it.
4. **Chips behind.** A call that ends the betting (all in, the river, or the bettor all in heads-up) is priced at its all-in equity. A PLO4/PLO5 call with chips behind on the flop or turn is charged the measured shortfall of such calls against their all-in equity plus one error. In PLO6 no such call is on record, so with chips behind the fold stands.
5. **Decision.** equity - 2 errors - charge >= price: the fold stands aside and the call it was given stands (the rules after it still judge that call: on the PLO4/PLO5 turn and river the expected-value rule may fold it by its own price). Otherwise the fold runs exactly as before, with the receipt of its cell. A raise never stands aside. A full house or better is never touched. It never turns a call into a fold.

Per-hand rule receipt `omaha_paired_board_fold_priced_changed`; telemetry `omaha_paired_board_fold_priced_stood_aside`, `_no_cell_stood_aside`, `_vetoed_after_standing_aside`, `_fold`, `_thin_cell_fold`, `_plo6_chips_behind_fold`, `_raise_folded`. The response validator needs no change: standing aside is no transition in the wager-rules node, and the fold it leaves is the transition already admitted.

## Prior anchor

- Baseline: the paired-board fold as it runs today (every hand below a full house folds a committing bet), with its existing exceptions untouched after this one.
- Population weight: the measured table above, fitted on Horse bettors only (every live opponent a Horse, every card known from the Horses' own dealt cards; a person's unshown cards are never read). People's bets enter only as a direction check on shown, not mucked, hands.
- Own record: none read. The bettor's own betting frequency is not in the price (open gap in the root-cause file: among Horse bettors it moves the equity by nothing measurable, and a person's cards are known only when shown).
- No unshown cards: at decision time the deciding Horse's own cards, the board, known dead cards and the public state; no identity input.

## What Was Measured Before The Window (not the grade)

Every Omaha hand with a paired board, 2026-11-22 to 2026-12-22 (69,828 Horse decisions facing a wager; 8,371 in the fold's own population with a Horse bettor and every card known).

- Hands beaten by at most 2% of holdings, flop: all-in equity above the price by 0.19 +/- 0.05 (PLO4/5 cash, n 50, folded 86%), 0.41 +/- 0.03 (PLO4/5 tournaments, n 95, folded 89%), 0.20 +/- 0.04 (PLO6 cash, n 55, folded 98%), 0.39 +/- 0.05 (PLO6 tournaments, n 38, folded 89%). Turn and river: at or under the price (PLO4/5 cash turn -0.005 +/- 0.050, n 52).
- Held out (table fitted on Nov 22 - Dec 14, applied to Dec 15 - 22): of 263 recorded folds the rule made on a call, the price stands 24 aside: charged edge +0.215 +/- 0.072 of the final pot, +32.6 +/- 20.6 bb each; the 239 it leaves folded are break-even (+0.011 +/- 0.019). Over every fold of the rule's population: 151 of 1,590 stand aside at +0.204 +/- 0.034; the rest are at -0.080 +/- 0.008.
- Replay of the build on Dec 19 - 21 (1,549 nodes the fold reaches, production switch rows of Dec 22, inside the fit window so not evidence): 35 decisions change, all fold to call, none call to fold; absent and false are identical at every node. 34 with every card known: charged edge +0.165 +/- 0.042. Five of the 34 hold trips or better: on the PLO4/PLO5 cash river the expected-value rule folds the trips this price would call (27 nodes), by its own price.
- Chips behind: committing calls that did not end the betting realised 0.072 +/- 0.034 of the final pot less than their all-in equity in PLO4/5 cash (n 248) and 0.003 +/- 0.044 less in tournaments (n 135); all-in calls realise their equity.
- Tournaments are covered (every game, every street but the PLO6 river), priced in chips plus the survival premium, not in prize money. On the 260 tournament folds the rule recorded on Dec 14 - 22 the table (in sample, survival premium left out) prices 81 as calls: 70 where the fold replaced a call, which stand aside (charged edge +0.177 +/- 0.029, +3.6 +/- 0.8 bb), and 11 where it replaced a raise, which still fold.
- NOT fixed: 7161d380 and 42afb6e9, two of the hands that started this work, still fold (the fold replaced a raise, in a cell too thin to price).
- People (shown, not mucked, hands only; biased toward calling): equity above the price by 0.21 +/- 0.10 (beaten by at most 2%, n 14), 0.13 +/- 0.06 (2-5%, n 66), 0.11 +/- 0.04 (5-15%, n 105), -0.11 +/- 0.03 (over 15%, n 23): the same direction as the Horse-bettor table.

## Replay

- Replay: NOT RUN (the grade replays every paired-board facing-bet node of its window with the production switch rows, arms off / on / false, five seeds; see the bars)

## Tests

`aPairedBoardFoldIsPriced.law.test.ts` (six real Horse nodes of Dec 19-21: three folds that become the priced call, a fold of trips under its price, a PLO6 fold with chips behind and a fold of a raise, each with its receipt; no fold of trips or better by this function without one; off is off; one function of the node; scope; the table's form; cost under 2x).

## Watch And Rollback

If trialled: any option receipt outside an Omaha paired-board facing-bet decision, a decision over 50 ms, or changed decisions (Horse bettors, every card known) whose charged edge is below zero over 40 decisions: roll back.

## Off Status

- Off status: booked 2026-12-27. pairedfold25/RUN-GRADE.sh: one build, one grade, on the hands of its window from 2026-12-24.
