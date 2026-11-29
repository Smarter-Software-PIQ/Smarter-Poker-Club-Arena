# omahaRiverBluffIsPricedOnPeopleFolds: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261129205843_horse_option_register_bluff_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverBluffIsPricedOnPeopleFolds`.

**Evidence: see "What Was Measured" (grades of 2026-11-29); graded with `omahaRiverBluffRollIsPriced` as the pair "RC".** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

Every Omaha priced bluff rule (the river bluff priced on blockers, on range advantage, the three-way river bluff) sits in the wager_rules node and changes only a final CHECK into a bet. Upstream of them a Horse whose hand is not betting for value reaches a bet through unpriced draws: fixed frequency tables rolled against a random number (the flop/turn semi-bluff table, the heads-up river table with its leads, the multiway river table, the V7 barrel-plan rolls, the V17 river probe), and persona dials hashed against the spot (the V86 probes and combo-draw pump). A rolled bet never meets a price. On 8,540 real PLO4/PLO5 decisions with nothing to call in hands with a person (Nov 24 10:30Z to Nov 29 20:30Z; replay of main da0b17fb with the live switch rows, 3 seeds, memory off) the river table and multiway table make 26 / 47 and 11 / 6 bet-seeds (PLO4 / PLO5, all but 4 air) beside 66 / 286 by the priced river rules; the flop/turn table 172 / 204 (draws), the V86 probes 27 / 38. Live flush receipts on 2026-11-29 (all games): river table bets 1,082, river leads 193, multiway table 11, V86 range probe 77. Recorded heads-up river bets against people that the replay gives to the river table fold 44% against a 45% break-even (PLO5, n 9); those it gives to the priced blocker leg fold 81% against 45% (+72.83 +/- 18.47 bb a bet, n 27).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), heads-up river, nothing to call, a final check, inside the river opening price of `omahaRiverBluffIsPricedOnBlockers` (HorseOmahaRiverOpeningBet.ts): the MATH leg. The price is unchanged (his measured river range for the line, exact card removal, the Horse's showdown share kept by the check, his card-removed fold share from his own record -> people's population for the line and size -> equilibrium, the error of that share). Where the blocker leg (the Horse's cards RAISE his fold share) does not hold, the best bluff size whose EV beats the check by more than that error, the Horse winning under half when called, is bet (`omahaRiverOpeningMathBluff`). Card removal stays inside the price: cards that unblock his folds lower the fold share and so the EV. Receipt `omaha_river_bluff_priced_on_people_folds`. Only a check into a bet; never multiway, never facing a bet, never a raise. Lane rule: late-street bluffs are math-, blocker- or range-advantage-dependent: this leg is the math one.

No identity input (person or Horse, name, account), no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

Pending in this file: the harness cards and the memory-on real-node replay are recorded below as they finish (bars written before any grade in the lane record).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- River bluffs it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. Where his record and people's cell are thin, his fold share is the balanced B / (P + B) of the size (the river opening price, `OMAHA_RIVER_OPENING_EQ_FOLD`), and on the flop and the turn the V38 EV engine's minimum-defence fold share.
- Population weight: PEOPLE-ONLY. The river price reads people's answers to heads-up river first wagers for the Horse's line and the size (`omahaPeopleFoldMultiplier`, HorseOmahaPeopleFold.ts, fit on answers by people only), shrunk by k = 27.8 river answers.
- Own record: his own lifetime public river fold record (small and big wagers) moves the share as it grows.
- No unshown cards: the price reads public actions and cards people showed; at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: NOT RUN (as of 2026-11-29 no replay of this option on real audited decisions, off against on, scored by server/scripts/audited-decision-replay.ts with --row, is recorded for it)
- Note (2026-11-29): the evidence is the memory-on real-node replay and the fixed-harness grades above.
