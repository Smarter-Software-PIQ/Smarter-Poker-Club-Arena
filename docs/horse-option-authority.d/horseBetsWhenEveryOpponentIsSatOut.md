# horseBetsWhenEveryOpponentIsSatOut: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261225143130_horse_option_register_bet_when_every_opponent_sat_out`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code and before any hand of its window was read (lane record `plo-lead16-01BNteGa/seat37/BARS-ROW2.md`, sha256 `06c09de8d6c649db22160c7be3d5addd55d470f4942c93e254e73cac177a326f`); one grade runs once.

Built 2026-12-25 by PLO lead-26 worker seat37. Owner: no blanket rules; Horses are not passive; behaviour, never who a player is. Root cause and guards: `docs/horse-root-causes.d/a-horse-folded-to-a-seat-the-engine-folds-for.md`.

## What It Does

No Limit Hold'em tournaments only. As the last step of the decision: when every opponent still in the hand is a seat the engine is acting for (sat out, chips behind, not all in) and the answer handed in is a fold, a check or a call, the answer becomes the smallest legal bet or raise, where `f x pot > (1 - f) x chips added` and `f` is the measured share of such seats that fold to the bet.

- It reads each seat's public sit-out, fold and all-in state and chips this hand, the legal actions, the wager bounds and the pot. It never reads a card or who a player is.
- A bet or raise the brain already made is untouched. A hand with any live opponent that is not sat out is untouched.
- A person who comes back mid-hand (6 of 1,375 seat-hands) meets the smallest wager the engine allows.
- Where the only wager the engine offers is the all-in (an All-In-Or-Fold table: the whole stack for the blinds) it stands down. That part is its own option, `horseAllInOrFoldJamsWhenEveryOpponentIsSatOut`, held off-only under the owner's hold on All-In-Or-Fold (lane lead's ruling, 2026-12-25).
- Cash games and Omaha are not acted on: the bars' rule covers every game, the build is narrowed to the cell the evidence judges (lane lead's order, 2026-12-25); Omaha had 8 such hands in 44 hours.

## Receipts

`every_opponent_sat_out_seen`, `_bet` (acted), `_already_wagers`, `_no_legal_wager`, `_all_in_only`, `_priced_out`, `_unmeasured`; per-hand rule receipt `every_opponent_sat_out_bet`.

## Prior anchor

`HorseSatOutSeatFoldShare.json`: 1,369 folds of 1,375 seat-hands (0.9956, SE 0.0020 clustered by person), 33 people, largest person 10.8% of the seat-hands; 426 at All-In-Or-Fold tables (0.9977) and 949 at other tables (0.9947), pooled (p 0.41); the mean of the people's own shares is 0.929 (two people with one seat-hand each came back). The decision does not turn on which: at 0.929 the smallest raise still pays at every measured node. Fit window 2026-12-23T14:00Z to 2026-12-25T10:00Z; repository fit `sat-out-seat-fold-share`, reproduced 1 of 1 cells.

## What Was Measured Before The Window (not the grade)

Dec 23 8:00 AM to Dec 25 4:00 AM Central, Hold'em tournaments: 35 hands where every live opponent was sat out; 25 folds; the smallest wager against the recorded action 1.30 bb a hand (SE 0.15); halves by time 1.21 and 1.39; odd and even hands 1.00 and 1.58. About 14 folds and 26 bb of tournament chips a day. Of the 35 hands 16 were at All-In-Or-Fold tables (15 folds), which this option leaves alone; at the other tables 19 hands, 10 folds, 1.00 bb a hand (SD 1.04), about 11 hands a day.

## Bars (hashed before the option code)

B0 flag-off 0 differences of 34,254. B1 the law (fails on the old code). B2 the price law and the table's minimum. B3 cost at most 1.5x. `BARS-ROW2-AMEND-1.md` (hashed before the window opens; no bar or threshold changed): bar d and the minimums are read on tables that are not All-In-Or-Fold. B4 one grade on the hands of the 14 Chicago days after the pin: at least 100 such hands; sat-out seats facing a bet fold at least 99.0% (n 2,000 or more); the option's action minus the recorded action positive beyond 2 SE in the whole window, in each half by time and in odd and even hands; no game with 30 hands negative; changed decisions where the seat came back and put chips in at most 2%.

## Tests

`server/src/engine/aHorseBetsWhenEveryOpponentIsSatOut.law.test.ts`.

## Replay

- Replay: NOT RUN (the changed decisions are computed exactly from the stored node and the record's sat-out seats on the pinned tree, no replay and no random draw; see the bars)

## Off Status

- Off status: booked 2027-01-09. seat37/row2/RUN-GRADE.sh: one build, one grade, on the hands of Chicago days 2026-12-26 to 2027-01-08 whose decision records name a sat-out opponent (`so`, recorded from the release that carries this build).
