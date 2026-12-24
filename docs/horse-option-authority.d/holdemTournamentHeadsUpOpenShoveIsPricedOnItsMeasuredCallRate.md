# holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-23 by PLO lane worker spins27 (branch `agent/plo-lead25/heads-up-first-in-priced`) on the owner's orders of 2026-12-22 and 2026-12-23 to end the Horses' mistakes in the Spins and harden each fix. Bars hashed before the option code (`304b267b8e5e`, lane `spins27/BARS.md`); amendment 1 (`a3248684b07f`, looser on one point, the lead accepts or strikes it) before any hand of the grade window.

## Why

Heads-up the open shove comes from a chart whose caller is the equilibrium one (30 to 40% of hands). People call a first-in shove heads-up in Spins at 10 to 15 big blinds 45% +/- 4% of the time (99 answers, 14 people, nobody over a third). Against the top 41% of hands (one standard error kinder to the shove) 59 of 256 stored shoves of Dec 16 to 21 2026 are below the fold (-0.30 bb by the exact class table). The same hands opened to 2.1 big blinds are worth 0.74 +/- 0.15 bb more than the shove against people's answers (halves +0.82, +0.66) and 1.17 +/- 0.19 more against the engine's; the play-out prices hold'em raises 0.30 +/- 0.13 bb too high, so the first figure is about 0.4 after that is taken off. The other 197 shoves are right.

## What It Does

The finished preflop answer of a Horse in the small blind, two dealt and two left, nobody has acted, not a satellite, not all-in-or-fold, where it is an all in and the format and depth have a measured call rate (Spin 10 to 15 big blinds; heads-up Sit & Go 6 to 10 and 10 to 15): the shove is priced exactly against the top (rate less one standard error) of hands. Below the fold it becomes the open to 2.1 big blinds. Every other shove stands; it never adds one.

Receipts: `holdem_tournament_hu_open_shove_priced_seen` (occurrence counter), `holdem_tournament_hu_open_shove_small_open` (per hand, the change).

## Prior anchor

- Baseline: the chart's shove, kept wherever its price is at or above the fold or no rate is measured.
- Population weight: people's measured call rate of the cell (30 or more answers, nobody over a third), one standard error toward the shove, applied to every big blind alike.
- Own record: none.
- No unshown cards: the rate counts public answers; the price reads the deciding Horse's own cards only.

## Evidence

Not graded. Known limits: against people the node is under one decision a day, so the grade fills slowly; Spin depths of 6 to 10 and 15 to 20 big blinds have 25 and 28 answers and are not cells. Hold'em folds at this node were measured too and are not proven wrong (+0.0 to +0.3 bb against people, inside the tool's own bias).

## Replay

- Replay: NOT RUN (the grade replays decisions of the window; a scope read on 24,988 seen preflop decisions of Dec 16 to 21: 0 differences with the option false, 0 changes outside the node, 0 errors)

## Tests

`server/src/engine/aHeadsUpOpenShoveIsPricedOnTheMeasuredCaller.law.test.ts` (the price against an enumeration of 1,326 hands, every class at two depths, scope, receipts, cost).

## Off Status

- Off status: booked 2027-01-04. spins27/RUN-GRADE.sh (grade H): one build, one grade, on person-seated hands dealt from 2026-12-24, not before this date; the lane expects enough changed decisions nearer mid-January.
