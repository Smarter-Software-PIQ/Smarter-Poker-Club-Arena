# 2026-12-27: a satellite's field is measured in the seats its pool funds

Follow-up to `2026-12-27-re-entry-never-closes-on-a-field-already-in-the-money.md`.

**What was still wrong.** While fewer players are left than three times the paid places, every eligible Horse bust buys
back in. `fn_ca_rebuy_field_depth` counted those places as payout percent of entries for every event. A satellite pays
one seat per ticket in its pool, and a cash place for the rest. The 12:15 PM satellite of December 27 had 57 entries and
a 1,039.50 pool: 10 seats and a cash place, counted as 5. Its field read as deep with 15 players left, so the flat 70
percent draw kept saying no. Of the 60 satellites closed December 25 to 27, the thinnest closed with 9 players for 7
places.

**Why it broke.** The rule was written from the PLO events, where places are a percent of entries, and the satellite's
own arithmetic (`fn_materialize_satellite_entitlements_locked`) was never asked.

**Fix.** Migration 20261227192737: a started satellite counts the seats its pool funds, from its frozen ticket value and
promised seats, never more than its players, plus one place when chips are left over. Every other event is unchanged.
No engine change: the engine already reads this function for each batch of busts.

**Checked.** The same arithmetic, read against production, equals the places actually booked in all 192 satellites
completed in the last seven days. The migration checks the newest five again before it commits.

**Held by** `tests/a-satellite-field-is-measured-in-seats.law.test.ts` and the satellite case in
`tests/unit/aRebuyOfferIsHeldOverABreak.pg.test.ts` (real PostgreSQL).
