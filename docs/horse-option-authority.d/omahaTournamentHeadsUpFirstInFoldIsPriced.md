# omahaTournamentHeadsUpFirstInFoldIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-23 by PLO lane worker spins27 (branch `agent/plo-lead25/heads-up-first-in-priced`) on the owner's orders of 2026-12-22 and 2026-12-23 to end the Horses' mistakes in the Spins and harden each fix. Bars hashed before the option code (`304b267b8e5e`, lane `spins27/BARS.md`); amendment 1 (`a3248684b07f`, looser on one point, the lead accepts or strikes it) before any hand of the grade window.

## Why

Heads-up in an Omaha tournament the small blind folds 1 to 9% of its hands first in under 20 big blinds and 44 to 57% from 20. The rule that plays those hands (`HorseOmahaTournamentFirstIn`) was tested at 8, 12 and 20 big blinds with one size, the pot raise, and the last grid depth became its ceiling. Nothing measured says that playing stops paying there.

Same decisions, both actions: 1,156 stored folds at 20 to 60 big blinds (Dec 16 to 21 2026, 80 events), the raise against the fold, each hand played out on 16 to 24 random boards. In big blinds a hand, standard error clustered by event:

| Big blind's first answer                      | Limp           | Raise to 2 bb  | Pot raise      |
| --------------------------------------------- | -------------- | -------------- | -------------- |
| the engine's own                              | +0.39 +/- 0.03 | +0.76 +/- 0.04 | +0.68 +/- 0.05 |
| people's (fold .30, re-raise .24; 90 answers) | +0.05 +/- 0.03 | +0.39 +/- 0.05 | +0.17 +/- 0.07 |
| a hard one (fold .10, re-raise .40)           | -0.09 +/- 0.03 | +0.06 +/- 0.05 | -0.23 +/- 0.07 |

People's answers, raise to 2 bb: PLO4 +0.42, PLO5 +0.40, PLO6 +0.30; halves +0.33 and +0.44; no fall with depth (log depth +0.10 +/- 0.18).

## What It Does

The finished preflop answer of a Horse in the small blind, two dealt and two left, nobody has acted, not a satellite, not all-in-or-fold, one board, PLO4, PLO5 or PLO6, over 20 and at most 60 big blinds effective: where it is a fold, the raise to two big blinds is priced (the game's measured value less one standard error, + .309 for each unit of the hand's percentile from the 30th). Above zero the fold becomes that raise. Nothing else changes: no hand the engine plays, no size, no other street. At today's measured values the price is above zero for every hand of the three games, so in practice every such fold is raised, as under 20 big blinds; a game whose value falls to its error folds again from the bottom.

Receipts: `omaha_tournament_hu_first_in_priced_seen` (occurrence counter), `omaha_tournament_hu_first_in_raise` (per hand, the change).

## Prior anchor

- Baseline: the engine's fold (0).
- Population weight: people's measured first answers in heads-up Omaha tournaments, applied to every big blind alike; the value is read one standard error down.
- Own record: none.
- No unshown cards: the price reads the deciding Horse's own cards only.

## Evidence

Not graded. Known limits: after the first answer people are played by the engine; people's answers were measured to raises of about three big blinds and a two big blind raise may be folded to less (the hard row bounds that); against people alone the node is a few decisions a day.

## Replay

- Replay: NOT RUN (the grade replays decisions of the window; a scope read on 24,988 seen preflop decisions of Dec 16 to 21: 0 differences with the option false, 0 changes outside the node, 0 errors)

## Tests

`server/src/engine/aHeadsUpOmahaSmallBlindFoldIsPriced.law.test.ts` (the price against an independent calculation, no jump of the fold share at 20 big blinds with its RED arm, scope, seed by seed, receipts, cost).

## Off Status

- Off status: booked 2027-01-04. spins27/RUN-GRADE.sh (grade O): one build, one grade, on person-seated hands dealt from 2026-12-24, not before this date.
