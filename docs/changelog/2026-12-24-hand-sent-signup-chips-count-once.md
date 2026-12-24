# Hand sent signup chips count once, and a break never eats them (2026-12-24)

Dan asked why one new player did not get his 25 chip signup bonus by itself.

## What happened to him

- 20:11:59 UTC he signed up. 20:12:00 he was in KINGS CLUB.
- 20:21:31 the owner sent him 25 promo chips by hand (4x play through, 100 in fees).
- He never asked for a phone code, so no door was ever asked to pay him. The
  phone rule is Dan's and stays. World Hub's first screen for a new player told
  him the phone pays "No VIP Or Chips"; since Dec 23 it pays 25 chips. That
  screen is fixed in a World Hub pull request held for Dan's approval.

## What was wrong here

1. `fn_ca_signup_bonus` never read a hand sent 25, so verifying later would have
   paid him twice. Five players were already paid twice this way. Nothing is
   taken back.
2. The same door answered `frozen` during an engine break and kept no record.
   One player verified inside the 04:00 Chicago break and was never paid.
3. The free 25 was written on the 1 USD VIP receipt, so a December player who
   paid before verifying lost the VIP 25.

## What changed

- `20261224204212`: the hand sent rule (in its header, line by line), the record
  a break's refusal writes, and `fn_ca_finish_break_held_signup_chips`.
- `server/src/GameServer.ts`: `onReleased` asks for the held players once, off the
  release path. No schedule. #14264's app open check stays as the second way in.
- `20261224204941`: 25 chips each to the fifteen players Dan's Dec 23 ruling names
  and the doors missed, through those doors. Proved in a rolled back transaction
  on production first.

## Order

`20261224204212` pins the body `20261224162943` (#14267) leaves, so it installs
after that one. The engine half ships at the next cutover; until then a held
player is paid by their next app open.
