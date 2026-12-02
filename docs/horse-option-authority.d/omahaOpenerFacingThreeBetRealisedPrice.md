# omahaOpenerFacingThreeBetRealisedPrice: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** GRADE PENDING: this paragraph is rewritten with the one grade of the pre-registered bars B1 to B10. This file does not authorize switching the option on: switches are made only by the lead through the delivery path. Game scope key: `horse.omahaGameScope.omahaOpenerFacingThreeBetRealisedPrice`.

Built 2026-12-02 by PLO-OWNER lead-13 worker PREFLOP (session 01TLQer8; scratch `plo-lead7-01TLQer8/l12-preflop/`, BUILD.md from "LEAD-13 WORKER RESUMES"; bars written 2026-12-01 16:13Z before any grade and unchanged).

## What It Does

PLO4/PLO5 cash (tables and Lightning), preflop: the Horse opened and faces exactly one 3-bet (heads-up or multiway), fold legal, chips behind. The final answer is the largest of fold (0), call and the pot-size 4-bet. Each continue is priced by the anchor verdict of the priced defence (`HorseOmahaPreflopReraiseDefence.omahaPreflopDefenceVerdict`: the Horse's exact cards against the 3-bettor's own measured width, his fold share to a 4-bet over the people prior, the fitted realization model; no fixed margin, so the V53 0.10 / 0.05, the PLO5 domination 0.06 and the maniac 0.03 do not enter) plus the realised-chip residual of the branch's own matched class times the chips in play (pot after the call plus effective chips behind). Out of position the call is priced like every branch. Cells an aces option answered stand. Receipts `omaha_opener_three_bet_realised_fold`, `_call`, `_raise`, `_changed` (acted).

## The Measured Table

`HorseOmahaOpenerThreeBetRealisedPrice.data.ts`, generated from 1,778 Horse decisions where the Horse opened and faced one 3-bet from a PERSON (PLO4/PLO5 people-present cash, 2026-11-20 19:12Z to 2026-12-01 15:00Z, the Horse's own stored preflop cards from `smarter_private.horse_dealt_hole_cards`). Residual of a continue = (realised bb from the decision on minus the anchor's EV of the action taken) / chips in play. Three levels, every weight tau^2 / (tau^2 + SE^2) by method of moments, no hand-set prior: level (game, side, branch) shrunk to 0; cell (heads-up or multiway, equity band, SPR band) shrunk to its level.

| level (share of chips in play) | n       | measured                      | after shrinkage |
| ------------------------------ | ------- | ----------------------------- | --------------- |
| PLO5 out of position, call     | 243     | +0.079 +/- 0.023              | +0.066          |
| PLO5 out of position, 4-bet    | 235     | +0.038 +/- 0.039              | +0.024          |
| PLO5 in position, call         | 406     | -0.017 +/- 0.015              | -0.016          |
| PLO5 in position, 4-bet        | 243     | +0.082 +/- 0.041              | +0.051          |
| PLO4 (all four)                | 5 to 29 | all negative, SE 0.07 to 0.33 | -0.02 to -0.24  |

## Why A Branch Mean Cannot Price Hands Outside Its Own Range (lead-13 ruling, 2026-12-02)

Every residual was earned by hands the serving policy sent down that branch: Horses 4-bet their best hands and call the next tier. A branch's level therefore says nothing about hands the policy never sent down it. The residual applies only inside the branch's own observations (the cell has n >= 2 and the node's equity lies inside the cell's observed equity range); anywhere else the anchor prices alone, never the level.

## Root Cause

See `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, section omahaOpenerFacingThreeBetRealisedPrice: fixed V53 constants fitted on 88 hands on 2026-10-24 and never refitted; the lead-12 rebuild's hand-set prior erased the measured out-of-position signal.

## Grades

- Replay: NOT RUN (the repository audited sets hold no preflop decision; B8 was scored on the lane's own-card hand audit of the same 1,778 nodes, below)

Pending (one grade, bars B1 to B10 as written).
