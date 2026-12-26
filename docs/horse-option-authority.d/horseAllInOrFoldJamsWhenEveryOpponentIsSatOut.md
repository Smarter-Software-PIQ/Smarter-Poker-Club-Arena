# horseAllInOrFoldJamsWhenEveryOpponentIsSatOut: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; `off` only: the standing owner hold on All-In-Or-Fold widening, `OFF_ONLY_PATTERNS` in `HorseOptionSwitch.ts`, covers every option named for the format, so the engine and the database refuse `shadow` and `on` until the owner lifts it for this option by name). Registered off-only by migration `20261225164451_horse_option_register_all_in_or_fold_jam_when_all_sat_out`. **Evidence NOT MET**: not graded, and no grade is booked.

Built 2026-12-25 by PLO lead-26 worker seat37 as the All-In-Or-Fold part of `horseBetsWhenEveryOpponentIsSatOut`, split from it by the lane lead's ruling the same day: at an All-In-Or-Fold table the one wager is the whole stack, and the owner holds that format. Root cause: `docs/horse-root-causes.d/a-horse-folded-to-a-seat-the-engine-folds-for.md`.

## What It Does

All-In-Or-Fold No Limit Hold'em tournament tables only. As the last step of the decision: when every opponent still in the hand is a seat the engine is acting for (sat out, chips behind, not all in) and the answer handed in is a fold, the answer becomes the all-in, where `f x pot > (1 - f) x stack` and `f` is the measured share of such seats that fold to a bet (`HorseSatOutSeatFoldShare.json`). It reads each seat's public sit-out state this hand, never a card and never who a player is. One owner per decision: a table is All-In-Or-Fold or it is not, so this option and `horseBetsWhenEveryOpponentIsSatOut` never answer the same decision.

## Receipts

`all_in_or_fold_every_opponent_sat_out_seen`, `_jam` (acted), `_kept`. No per-hand rule receipt while it is held off-only (an option that cannot be on names no change per hand; it gains one when the hold is lifted).

## What Was Measured (not a grade)

Dec 23 8:00 AM to Dec 25 4:00 AM Central: 16 hands at All-In-Or-Fold tables where every live opponent was sat out; the Horse folded its small blind in 15. Sat-out seats facing a bet at those tables folded 425 of 426 seat-hands. What a returning player costs here is the stack, not a small raise: that is why it is held apart.

## Tests

`server/src/engine/aHorseBetsWhenEveryOpponentIsSatOut.law.test.ts` (two real All-In-Or-Fold nodes: the fold becomes the all-in with this option and only with it; the hold by name).

## Replay

- Replay: NOT RUN (held off-only; nothing is graded or booked)

## Off Status

- Off status: owner hold. Owner hold: All-In-Or-Fold widening: held off-only in the engine and in the database until the owner lifts it by name. Nothing is graded or booked for it.
