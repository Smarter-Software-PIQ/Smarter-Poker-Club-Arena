# holdemTournamentReraisedOpenerAllInIsRobustlyPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222073437_horse_option_register_reraised_opener_all_in_robust`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/reraise25/BARS.md`, sha256 `708551c4ec5943a8...`; amendment `reraise25/BARS-AMEND-1.md`, `bc442266ba78853a...`, which removed one rule before any code), on hands dealt from 2026-12-23 00:00 Chicago; one grade runs once from `reraise25/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-22 by lane worker reraise25, the narrower successor of `holdemTournamentReraisedOpenerIsPricedByHandClass` (#13844, graded once, NOT MET on its call-price bar). The four older options of the family are unchanged. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-all-in-was-priced-on-horses-folding.md`.

## What It Does

No Limit Hold'em tournaments, preflop, not All-In-Or-Fold: folds, the Horse's one first-in raise, folds, one re-raise that is not all in, folds, and the Horse is to act with 40 big blinds effective or less. Aces, kings, queens and ace-king are never touched. The option has ONE move, the all-in 4-bet. It prices it twice:

1. **As Horses answer**: per hand class, a logistic in the price he gets, his class and his size ratio (8,491 answers, 1,000 re-raisers, each counted once).
2. **As people answer**: people who had re-raised and met a 4-bet folded 10 of 172, so the weakest 5.8% of his range folds.

The all in is made, whatever answer was handed in, only where its value at the WORSE of the two beats folding, beats the call's price (equity times measured realisation: only a hurdle) and is not under the measured value of the engine's own non-all-in 4-bet line. Otherwise the handed answer is returned untouched: a call is never made and never folded. In the prize zone every loss is weighted by the pairwise factor. A bounty the all in could win is not counted (chips only).

## Prior anchor

- Baseline: the engine's existing preflop answer.
- Population weight: `HorseHoldemTournamentReraisedOpenerAllIn.data.ts`, hands 2026-11-23 to 2026-12-22 00:00 Chicago in which BOTH players are Horses (fit `server/scripts/holdem-tournament-reraised-opener-fit/fit7.py`; 593 hands with a person as opener or re-raiser dropped); each player counted once in a cell, 10 players and no player over 30%. The people's fold rate is their public action in no-limit hold'em, 2026-10-15 to 2026-12-21.
- Own record: not read. Both answers apply to every re-raiser alike; nothing reads whether he is a person or a Horse.
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards; no person's unshown card is in any table.

## Evidence

Not graded. Development figures (not a grade): tables fitted to Dec 13, read on the hands of Dec 14 - Dec 21 (Chicago; prize zone and strong hands left out): the all in's price against the re-raiser's real cards -0.014 +/- 0.104 bb (n 5,202); a change is worth +4.37 +/- 0.15 bb when he answers as Horses do and **+2.38 +/- 0.16 when he never folds** (n 4,338: fold to all in +2.93 +/- 0.15, n 1,806; call to all in +1.99 +/- 0.25, n 2,532, given-up calls at realised chips, run-out luck removed). These gains are measured on Horse re-raisers; people's re-raising ranges are not measured well enough to price apart.

## Replay

- Replay: NOT RUN (no audited set of opener-facing-a-re-raise decisions with both hands exists in the repo; the lane's one grade replays the window and the HVH-TRN2 set inside it)

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts`: the prices against an independent calculation; the people's rate; ranges calibrated against their fit sample through the pricing path; every class at every node gives one answer (the all in) or every handed answer untouched, exactly by the rule; strong hands, deeper stacks, all-in re-raises, limp-re-raises, cold callers and cash untouched; the prize zone; seeds; off is off; precedence; cost. The generic final-step law covers it too.
