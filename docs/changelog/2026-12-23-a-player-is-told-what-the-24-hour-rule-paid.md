# A Player Is Told What The 24 Hour Rule Paid (2026-12-23)

## Owner Rule

Dan, 2026-12-22: "games are lost or voided 24 hours after they aren't played. make that a rule as well. and it auto pays 1.5x there spin in chips if not played".

## What Was Missing

Migration 20261223021500 settles a Diamond Spins game nobody played and records it in `diamond_spins_unplayed_settlements`, which only the service role can read. The player whose game was settled saw chips arrive with nothing saying why. The client's notice (`UnplayedGameNotice`) was built dark, waiting for a door.

## What This Adds

Migration `20261223045900_a_player_is_told_what_the_24_hour_rule_paid.sql`. Nothing in it moves a chip or a diamond.

- `fn_diamond_spins_unplayed_notices(p_club_id uuid)`: the caller's own paid or finished settlements in that club that they have not acknowledged, oldest first, at most twenty. A voided settlement is never returned.
- `fn_diamond_spins_unplayed_ack(p_club_id uuid, p_ids uuid[])`: marks those read. Idempotent, at most 100 ids, and an id that is not the caller's own is ignored rather than refused.
- `diamond_spins_unplayed_notice_acks`: one row per settlement read. The rule's own table is not altered; it gains one index (owner, club, settled time) because the list is read on every wheel visit.

Both functions are SECURITY DEFINER with a pinned search path, read `auth.uid()`, and are granted to `authenticated` only.

## Order Of Installation

The migration refuses to run until the settlement table of 20261223021500 exists, and refuses a second installation. It installs through the qualified migration route only.

## After It Is Installed

A client commit sets `UNPLAYED_NOTICE_DOOR` in `src/services/UnplayedGameService.ts` to these two names. Until then the client sends nothing and shows nothing.

## Proof

- `tests/a-player-is-told-what-the-24-hour-rule-paid.law.test.ts` pins the text.
- `tests/unit/aPlayerIsToldWhatTheTwentyFourHourRulePaid.pg.test.ts` applies the migration to a real PostgreSQL and calls both doors as the signed-in player: own rows only, club scoped, voided and zero-pay rows withheld, twenty at most, idempotent acknowledgement, another player's rows neither acknowledged nor revealed, anon and service_role refused.
