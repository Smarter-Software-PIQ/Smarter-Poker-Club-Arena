# holdemTournamentReraisedOpenerAllInIsRobustlyPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222073437_horse_option_register_reraised_opener_all_in_robust`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/reraise25/BARS.md`, sha256 `708551c4ec5943a8...`; amendments, both before the window: `reraise25/BARS-AMEND-1.md` `bc442266...` removed one rule before any code, `reraise25/BARS-AMEND-2.md` `7a90075d...` set three days and 1,200 changes and the fit window), on hands dealt from 2026-12-23 00:00 Chicago; one grade runs once from `reraise25/job/grade.sh` through the lane's grade guard. Nothing here claims MET.

Built 2026-12-22 by lane worker reraise25, the narrower successor of `holdemTournamentReraisedOpenerIsPricedByHandClass` (#13844, graded once, NOT MET on its call-price bar). The four older options of the family are unchanged. Diagnosis: `docs/horse-root-causes.d/the-reraised-opener-all-in-was-priced-on-horses-folding.md`.

## What It Does

No Limit Hold'em tournaments, preflop, not All-In-Or-Fold: folds, the Horse's one first-in raise, folds, one re-raise that is not all in, folds, and the Horse is to act with 40 big blinds effective or less. Aces, kings, queens and ace-king are never touched. The option has ONE move, the all-in 4-bet. It prices it twice:

1. **As Horses answer**: per hand class, a logistic in the price he gets, his class and his size ratio (6,577 answers, 1,000 re-raisers, each counted once).
2. **As people answer**: people who had re-raised and met a 4-bet folded 10 of 172, so the weakest 5.8% of his range folds.

The all in is made, whatever answer was handed in, only where its value at the WORSE of the two beats folding, beats the call's price (equity times measured realisation: only a hurdle) and is not under the measured value of the engine's own non-all-in 4-bet line. Otherwise the handed answer is returned untouched: a call is never made and never folded. In the prize zone every loss is weighted by the pairwise factor. A bounty the all in could win is not counted (chips only).

## What The Table Pools

Declared with its tests as `pools` in the option's declaration (2026-12-22, worker mergetrain26, the fit's own hands; each re-raiser one cluster).

- One answer curve and one range per cell for every hand class the opener holds: the answer misses by the same amount in each (p 0.97, 6,577 all ins) and so does the equity against his range (p 0.83, 60,389 re-raises).
- Known miss, not a pooling of the Horse's hands: by the re-raiser's OWN class the smooth answer curve is off by up to 3 points (classes at 5 to 10% of the call order call 3.0 +/- 0.8 points less often than it says, at 10 to 20% 2.1 +/- 0.5 more; p under 0.0001). It is the answer "as Horses do"; the option also needs the all in to win when he never folds, which does not read it.

## Prior anchor

- Baseline: the engine's existing preflop answer.
- Population weight: `HorseHoldemTournamentReraisedOpenerAllIn.data.ts`, hands 2026-12-04 to 2026-12-22 00:00 Chicago in which BOTH players are Horses (repository fit `server/scripts/holdem-tournament-reraised-opener-fit/refit7.py`, reproduced cell for cell; 462 hands with a person as opener or re-raiser dropped); each player counted once in a cell, 10 players and no player over 30%. The people's fold rate is their public action in no-limit hold'em, 2026-10-15 to 2026-12-21.
- Own record: not read. Both answers apply to every re-raiser alike; nothing reads whether he is a person or a Horse.
- No unshown cards: at a decision the engine reads public actions, stacks and the deciding Horse's own cards; no person's unshown card is in any table.

## Evidence

Not graded. Development figures (not a grade): tables fitted to Dec 4 - Dec 13, read on the hands of Dec 14 - Dec 21 (Chicago; prize zone and strong hands left out): the all in's price against the re-raiser's real cards -0.099 +/- 0.098 bb (n 5,861); a change is worth +4.28 +/- 0.14 bb when he answers as Horses do and **+2.25 +/- 0.15 when he never folds** (n 4,877: fold to all in +2.83 +/- 0.14, n 2,090; call to all in +1.81 +/- 0.24, n 2,787, given-up calls at realised chips, run-out luck removed). These gains are measured on Horse re-raisers; people's re-raising ranges are not measured well enough to price apart.

The valuation against all ins that were really played (same tables, Dec 14 - Dec 21, Horse against Horse): at the nodes this option picks, realised chips minus valued -0.21 +/- 0.44 bb (n 962), the fold/call answer alone -0.09 +/- 0.07. At every non-strong all in played, picked or not, the Horses' answer is valued 0.30 +/- 0.07 bb too kindly (n 1,590); the never-folds value does not use it. The never-folds gain is the same in both halves of the window (+2.25 +/- 0.23 and +2.25 +/- 0.19).

## Replay

- Replay: NOT RUN (no audited set of opener-facing-a-re-raise decisions with both hands exists in the repo; the lane's one grade replays the window and the HVH-TRN2 set inside it)

## Tests

`server/src/engine/aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts`: the prices against an independent calculation; the people's rate; ranges calibrated against their fit sample through the pricing path; every class at every node gives one answer (the all in) or every handed answer untouched, exactly by the rule; strong hands, deeper stacks, all-in re-raises, limp-re-raises, cold callers and cash untouched; the prize zone; seeds; off is off; precedence; cost. The generic final-step law covers it too.

## Off Status

- Off status: booked 2026-12-26. reraise25/RUN-GRADE.sh; needs three days and 1,200 changes.
