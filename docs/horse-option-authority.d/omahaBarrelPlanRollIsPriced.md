# omahaBarrelPlanRollIsPriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261201102410_horse_option_register_barrel_plan_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaBarrelPlanRollIsPriced`.

**Evidence NOT MET (2026-12-01, grading in progress).** The bars are written in `plo-lead7-01TLQer8/l12-random/BUILD.md` before any grade; this file records the results as they are read. Do not switch it on while this line says NOT MET.

Built 2026-12-01 by PLO-OWNER lead-12 lane random (session 01BNteGY) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l12-random/BUILD.md`.

## The Defect It Answers

After the flop/turn frequency table (omahaFlopTurnBluffRollIsPriced, NOT MET) and the river tables (omahaRiverBluffRollIsPriced with omahaRiverBluffIsPricedOnPeopleFolds), the remaining unpriced bluff draws on the flop and turn are persona dials and the V7 barrel plan: the V86 persona probe that overrides a V38 check, the V86 nut combo-draw pump, and on the turn the barrel plan's continuation roll (0.52 x bluff scale) after a planned bluff and its give-up roll (0.8) after an unplanned one. The plan itself is drawn (0.35) when the Horse bluffs or semi-bluffs, and the V38 turn scare-card blocker read depended on it. Re-audit on main 7196431f (lane random, 7 days Nov 24 - Dec 1, PLO4/PLO5 cash, memory-on replay of every Horse decision in hands with a person and a sample of Horse-only hands, plan state injected): per day the give-up roll checks 3.6 (PLO4) / 7.0 (PLO5) decisions with a person in the hand and 405 / 144 Horse-only, of which 1.7 / 3.1 and 235 / 109 are spots where the priced engine would bet; the continuation roll 2.2 / 3.5 rolls with a person (0.7 / 0.8 bets) and 233 / 81 Horse-only. The persona probe and pump: under one roll a day with a person, about 12 a day Horse-only each.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), heads-up flop and turn, nothing to call: the V86 persona probes (range c-bet or probe, scare-card blocker probe, bully counter), the V86 nut combo-draw pump and the V7 turn barrel-plan continuation and give-up rolls do not roll; the V38 EV engine prices the bet against the check (mixing only inside its EV indifference window). The V38 turn scare-card blocker read no longer depends on the drawn plan. The flop/turn frequency table is not this option's; the river (including the river barrel plan) is omahaRiverBluffRollIsPriced's; the plan is still drawn and recorded, so the river logic is unchanged. Multiway (two or more opponents) nothing changes (3% of the plan rolls). Receipts `omaha_bluff_roll_priced_v86_probe`, `_combo_draw_pump`, `_barrel_plan`, `_scare_blocker_plan`.

No identity input, no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## Tests

`HorseOmahaBarrelPlanRollIsPriced.law.test.ts` (111 real decisions, fast and second look, tables and Lightning; fails when a site returns to a roll: mutation-checked), `anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts` (ratio 1.23 / 1.18, limit 3).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- Turn bets it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. The V38 EV engine's minimum-defence fold share for every size.
- Population weight: the V38 EV engine's fold model as live (no new people table is read by this option).
- Own record: his read inside V38 as live.
- No unshown cards: at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 3; unchanged 2694; unjudged 2; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 2697 of 2697
- Note (2026-12-01): the audited node replay holds no barrel-plan state (the plan lives in the Horse mind, not in the node), so the V7 continuation and give-up rolls are not reached there; the rows say little. The evidence is the memory-on real-node replay with the plan injected (lane BUILD.md G4) and the fixed-harness grade.
