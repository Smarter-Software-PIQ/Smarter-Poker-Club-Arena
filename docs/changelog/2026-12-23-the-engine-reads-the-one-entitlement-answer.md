# The Engine Reads The One Entitlement Answer

Date: 2026-12-23. Engine half of `20261223065216`. The migration must be installed first.

## How It Was

Three engine gates tested `profiles.is_vip` themselves: the previous-hand rabbit hunt, the Smarter HUD and the VIP
reconnect protection. None of them could see the free first week or a pass, so the database would charge a player as
entitled while the engine refused them. `TimeBankEngine` still said a VIP gets 120 seconds a month and fell back to 120
uses, and so did a Lightning room.

## What Changed

- `server/src/services/vipEntitlement.ts` asks `fn_vip_entitlement`, for at most one second.
- **Previous-hand rabbit hunt** (`callerHasActiveVip`): that answer; if it cannot be read, the profile row as before; with
  neither, refused before any charge.
- **Smarter HUD**: the answer is read beside the membership row, at most once a minute per viewer. Without it the row
  decides as before. The 100 trial hands are separate and still there when the week ends.
- **Reconnect protection** (45 seconds instead of 30): decided in the middle of a hand, so it never reads. The roster read
  starts a background ask for seated players who are not members, at most four at a time, outside the table's database
  lane, once every two minutes a player. The hand does not wait. Until an answer is held the player has what the row
  gives. So a player on the week or a pass gets it from about their second hand at a table after an engine start.
- The time bank ceiling of a table that sets none is one constant, 200 uses of 20 seconds. No live table is without a
  setting (0 of 268, 2026-12-23), and every player's bank is seeded from the database, so nothing a player has changes.

## What Guards It

`server/src/services/aHandNeverWaitsForWhoIsVip.law.test.ts`, and new cases in `RabbitHuntReveal.behaviour`,
`reconnectProtection` and `PlayerHudEntitlement`.
