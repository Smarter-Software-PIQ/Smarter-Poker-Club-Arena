# holdemTournamentNearTheMoneyIsTenPercentOfTheField: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its declaration (`server/src/engine/horseOptions/declared/holdemTournamentNearTheMoneyIsTenPercentOfTheField.json`) and the register migration in this pull request. **Evidence NOT MET**: never graded, and never replayed on any hand. Its test is line Q of the lane file `nashcalls28/BARS-NASHCALLS.md` (hashed 2026-12-27 4:10 PM Chicago, before this code existed).

Built 2026-12-27 by PLO lead-28 worker nashcalls28 on the owner's ruling of 2026-12-27 3:55 PM Chicago: "near the money in my books is when they are 10% of the field away from cashing".

## Why

- `holdemTournamentAllInCallNearTheMoneyWeighsThePrize` prices the call of an all in where the Nov 15 code calls a pay jump live: in the money, or players left at or under the larger of paid + 1 and 1.15 x paid. With 300 entered and 45 paid that starts at 52 left. The owner's band starts at 75.
- On 2026-12-04 to 2026-12-21 the owner's band adds 11,473 call decisions in 249 events before the money (3,489 real calls, 70 with a person dealt in) that no option acts on and no replay ever held (lane `nashcalls28/band-live.txt`, by event in `band-by-event.tsv`). Nothing is known about them, for or against. That is why this is its own switch with its own line in the test.

## What It Does

Nothing unless `holdemTournamentAllInCallNearTheMoneyWeighsThePrize` is on too. With both on, that option's pay jump is also live before the money while players left are at or under the places paid plus a tenth of the players entered, rounded up (`nearTheMoneyFieldBandLive`). The players entered and the places paid are the tournament record's at that decision, entry open or closed (the field only grows, so the band only widens); a re-entry adds no player (one row per player: 0 of 323 events of Dec 1-21 hold a player twice). No players entered on the record: the tested band stands alone. It only ever turns a call into a fold; every stand-aside of the first option holds.

Receipts: `holdem_tournament_near_the_money_field_band_priced_seen`, the per-hand rule receipt `holdem_tournament_near_the_money_field_band_fold` and `holdem_tournament_near_the_money_field_band_mixed_fold_seen`, as the first option's (a decision carries this option's receipts or the first option's, never both).

## Prior anchor

- Baseline: the solved first-caller table at the Horse's bubble factor; no measured table of its own.
- Population weight: none. Own record: none.
- No unshown cards: the engine reads only the deciding Horse's own cards.

## Evidence

Not graded; no hand of its band has been replayed with it.

## Replay

- Replay: NOT RUN (its band lies outside the lane's Dec 4-21 replay set; it is graded alone on hands dealt from 2026-12-28)

## Tests

`server/src/engine/aHoldemTournamentAllInCallNearTheMoneyWeighsThePrize.law.test.ts` (describe 7 and 8).

## Off Status

- Off status: booked 2026-12-27. Read once, alone, at the first midnight from 2027-01-02 that holds 200 changed calls of its band, last 2027-01-25 (lane `nashcalls28/BARS-NASHCALLS.md`, line Q); it opens only if the tested band before the money is open. Moved by one day on 2026-12-28 (the lane lead's ruling, before any hand of the window existed): the test reads hands dealt from 2026-12-29, every END is one day later, and only decisions whose live tournament context is on record count toward its bars. One scope clause is amended in a file of its own beside the bars.
