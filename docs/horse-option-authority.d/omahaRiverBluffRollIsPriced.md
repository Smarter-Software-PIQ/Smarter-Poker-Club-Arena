# omahaRiverBluffRollIsPriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261129205843_horse_option_register_bluff_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverBluffRollIsPriced`.

**Evidence: see "What Was Measured" (grades of 2026-11-29). It is graded and meant to be switched TOGETHER with `omahaRiverBluffIsPricedOnPeopleFolds` (the pair "RC"): alone it removes river bluffs the priced rules do not replace (memory-on replay: PLO5 river probe heads-up 27.6% -> 20.2% against people's 31%, where a zero-equity bet wins +37.96 +/- 16.14 bb against people), so it is never ON alone.** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

Every Omaha priced bluff rule (the river bluff priced on blockers, on range advantage, the three-way river bluff) sits in the wager_rules node and changes only a final CHECK into a bet. Upstream of them a Horse whose hand is not betting for value reaches a bet through unpriced draws: fixed frequency tables rolled against a random number (the flop/turn semi-bluff table, the heads-up river table with its leads, the multiway river table, the V7 barrel-plan rolls, the V17 river probe), and persona dials hashed against the spot (the V86 probes and combo-draw pump). A rolled bet never meets a price. On 8,540 real PLO4/PLO5 decisions with nothing to call in hands with a person (Nov 24 10:30Z to Nov 29 20:30Z; replay of main da0b17fb with the live switch rows, 3 seeds, memory off) the river table and multiway table make 26 / 47 and 11 / 6 bet-seeds (PLO4 / PLO5, all but 4 air) beside 66 / 286 by the priced river rules; the flop/turn table 172 / 204 (draws), the V86 probes 27 / 38. Live flush receipts on 2026-11-29 (all games): river table bets 1,082, river leads 193, multiway table 11, V86 range probe 77. Recorded heads-up river bets against people that the replay gives to the river table fold 44% against a 45% break-even (PLO5, n 9); those it gives to the priced blocker leg fold 81% against 45% (+72.83 +/- 18.47 bb a bet, n 27).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), the river, nothing to call. The unpriced river bluff rolls do not roll: the heads-up river frequency table (HorseRiverBluffRange, with the river lead bluffs), the multiway river table (HorseMultiwayRiverBluff), the V7 barrel-plan continuation and give-up rolls on the river, the V17 river probe and the generic river ladder. At each of those points the Horse checks, and the final check meets the priced river rules in the wager_rules node (`omahaRiverBluffIsPricedOnBlockers`, `omahaRiverBluffIsPricedOnRangeAdvantage`, the three-way `omahaMultiwayRiverBluffIsPricedOnBlockers`, and with it `omahaRiverBluffIsPricedOnPeopleFolds`), which bet only where the bet beats the check by more than the error of his fold share. Receipts `omaha_bluff_roll_priced_river_table`, `_multiway_river_table`, `_barrel_plan`, `_river_ladder`. Never facing a bet, never a raise, never a value hand (the value ladders run before these sites).

No identity input (person or Horse, name, account), no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

Memory-ON real-node replay (production-shaped learner as lead-10 lane PLX replayD: as-of public history 96,965 hands and the people bet-read export; the live switch rows of 2026-11-29 19:3xZ with the v18 game scopes; seeds 1/7/42; the 1,001 heads-up and multiway river decisions with nothing to call in hands with a person, Nov 24 10:30Z to Nov 29 20:30Z, the deciding Horse's own cards only). Cell = game x line x heads-up; "people" = people's own first-bet rate in the cell and the zero-equity value of a bet against people's recorded answers (public actions only):

| cell (heads-up river) | live bet% | R alone | C alone | R + C | people bet% (n) | zero-equity bb a bet vs people (n answers) |
| --------------------- | --------- | ------- | ------- | ----- | --------------- | ------------------------------------------ |
| PLO5 barrel           | 54.8      | 53.6    | 64.8    | 64.5  | 60 (149)        | +77.75 +/- 12.71 (142)                     |
| PLO5 probe            | 27.6      | 20.2    | 43.4    | 40.4  | 31 (72)         | +37.96 +/- 16.14 (30)                      |
| PLO5 delayed          | 42.9      | 37.6    | 62.4    | 61.4  | 30 (91)         | +27.14 +/- 17.05 (25)                      |
| PLO5 stab             | 66.0      | 61.8    | 66.0    | 61.8  | 41 (86)         | +58.66 +/- 31.39 (30)                      |
| PLO4 barrel           | 50.6      | 48.5    | 53.2    | 53.0  | 56 (39)         | +7.00 +/- 3.85 (78)                        |
| PLO4 probe            | 43.4      | 36.4    | 56.6    | 54.5  | 30 (56)         | +12.82 +/- 6.43 (13)                       |
| PLO4 delayed          | 34.9      | 27.8    | 42.9    | 37.3  | 57 (14)         | +8.90 +/- 2.86 (14, too few)               |

R + C changes 218 bet-seeds up (158 air, 60 medium) and 42 down (39 air, 3 value) of 3,003 river node-seeds (1,001 decisions x 3 seeds); multiway river cells move under 1 point (the three-way priced bluff decides there). No river cell where a zero-equity bet loses against people by more than 2 SE gets more bluffs. R ALONE opens an under-bluff (PLO5 probe 27.6% -> 20.2% against people's 31% where a zero-equity bet wins +37.96 +/- 16.14 bb): R is never on without C. Selection is kept: in both arms the weakest hands bluff most (R + C, PLO5 heads-up river with nothing to call: beats under 20% of random holdings 89%, 20-35% 69%, 35-50% 45%, 50-60% 21%).

Flag-off: 0 differences in 28,000 decisions (`scripts/ops/horse-flag-off-check.sh`, set full, head 352c2a11e3b4 against main 00d71d349ec6, 2026-11-29). Speed: relative-cost law `anOmahaBluffRollIsPricedIsFast`, 60 roll-site decisions: ratio 0.80 telemetry off, 0.83 on (limit 3).

Fixed harness (pair R + C): recorded below.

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
