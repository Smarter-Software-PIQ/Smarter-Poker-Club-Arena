# omahaFlopTurnBluffIsLinePriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261130050431_horse_option_register_flop_turn_bluff_is_line_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaFlopTurnBluffIsLinePriced`.

**Evidence: see "What Was Measured".** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk), job B of the lead's ruling of 6:00 PM CST (the people fold level) and job C of the lead's order of 11:00 PM CST (the line price) on Dan's order of 2026-11-29 2:12 PM CST ("CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)"). Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

The V38 EV engine prices a Horse's heads-up flop and turn bets with mdfFold s / (P + s) x foldMul, and foldMul starts at OMAHA_EV_FOLD_MODEL foldOverMdf (PLO4 1.289, PLO5 1.458), a ratio fitted on every seat of every pot pooled: mostly multiway answers, mostly Horses. Heads-up, people fold at about the equilibrium: on 27,759 PLO4/PLO5 people hands (Oct 28 to Nov 29) people's answers to the first flop or turn wager sit at 0.88 to 1.18 times s / (P + s) by size. So V38 credits his fold 30 to 50% too high and over-bluffs: live heads-up PLO5 flop c-bets lose -9.20 +/- 2.67 bb a bet against people (n 237 answers, Nov 27 to 29), and V38's own recorded heads-up flop bets against people fold 15% against a 24% break-even (-6.67 +/- 1.81 bb a bet, n 160). It is also why `omahaFlopTurnBluffRollIsPriced` (the flop/turn rolls yield to V38) fails its evidence alone.

## What It Does

PLO4/PLO5 cash in the priced scope (`omahaPricedInScope`: tables and Lightning, one board, high only, no bomb pot), heads-up, the flop or the turn, nothing to call: V38's fold share to every bet size s into the pot P he sees is m x s / (P + s) (never above 1), m = his record -> people's cell -> 1 (see Prior anchor). It replaces the whole multiplier chain (pooled foldOverMdf, his read over the pooled population, V53, V86, style) for that bet; the hand's card-removal delta still applies inside V38. Multiway, facing a bet, the river and tournaments are unchanged. THE LINE: a one-street price misses what a heads-up bluff earns later (job B measured it: the people fold level alone cost the over-folder -5.0 to -6.8 bb/100, because a flop bet that loses on its own street opens turn and river barrels that people fold at their own measured rates, PLO5 river barrel 67% against a 39% break-even). So V38's called branch of the bet carries the value of his best zero-equity later barrel (flop bet: the turn barrel and its river; turn bet: the river barrel), each at sizes 1/3, 1/2, 3/4 and pot capped by the stack behind, at folds in the same evidence order (his first-wager fold records on that street -> people's turn table / river table -> equilibrium), never below 0 (he can always check), weighted by the share of the called branch he does not already win at showdown (1 - his equity). With `omahaFlopTurnBluffRollIsPriced` also on, every rolled heads-up flop/turn bluff (FT table, V86 probe, combo pump, V7 turn barrel) yields to this price: no PLO4/PLO5 heads-up flop or turn bluff is drawn by a roll. Receipt `omaha_flop_turn_line_priced`. No identity input, no size rule, no clamp (the engine's own existing bounds on a fold share are unchanged).

## What Was Measured

Pending: recorded as the grades finish.

## Prior anchor

- Baseline: equilibrium. An unmeasured or thin cell is m = 1: his fold share is the minimum-defence s / (P + s).
- Population weight: PEOPLE-ONLY heads-up answers to the first wager of a PLO4/PLO5 cash flop or turn (HorseOmahaV38PeopleFoldTables.json, scripts/ops/omaha-v38-people-fold-fit.mjs, 27,759 hands Oct 28 to Nov 29 2026, public actions only): size cell shrunk to the anchor, pot-type cell to the size cell, line cell to the pot cell, each by k = 27.8 answers at the cell's equilibrium fold.
- Own record: his durable public fold-to-bet counters (HorseMind.foldToBetCountersOf) move people's multiplier by d / dPop, d his read shrunk by 16 pseudo-opportunities to the person population dPop (PLO4 0.4235, PLO5 0.4297, OMAHA_FLOP_BET_PERSON_FOLD_FIT).
- No unshown cards: the fit reads public actions only; at decision time the option reads the public state and the deciding Horse's own cards.

## Replay

- Replay: NOT RUN (as of 2026-11-29 no replay of this option on real audited decisions, off against on, scored by server/scripts/audited-decision-replay.ts with --row, is recorded for it)
