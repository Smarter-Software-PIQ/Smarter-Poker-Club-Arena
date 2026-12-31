# A favorite reminder reaches the bell and obeys the player's options

Second part of the owner order of December 31, 2026 (a starred tournament
pushes three minutes before it starts), after he asked for every improvement
on the list to be built.

Migration `20261231194241_a_favorite_reminder_reaches_the_bell_and_obeys_the_players_o.sql`.

## What changed

- **The bell.** 39 of the 50 players holding a star had no device enrolled, so
  a push alone reached 11. Every favorite reminder now also writes a bell row,
  device or not. The row carries `data._push`, so the bell bridge sends no
  second push.
- **Lead time.** 3, 10 or 30 minutes, the player's choice
  (`fn_set_my_favorite_reminder_options`, read by
  `fn_my_favorite_reminder_options`).
- **Satellites.** A player who asks is also reminded of the satellites of an
  event they starred. Off unless chosen.
- **Not Today.** `fn_set_my_favorite_reminder_skip` skips one edition and keeps
  the star.
- **Cancelled or moved.** A player who was told an event starts soon is told
  once when it is then cancelled or moved five minutes or more.
- **Straight to registration.** An unregistered player's link ends
  `?register=1`; the client change that opens the register step ships
  separately and the parameter is ignored until then.
- **A readout.** `fn_tournament_favorite_reminder_report(days)` for the admin
  page and the standing live check.
- **Retention for the registered receipts.** `tournament_reminder_receipts` had
  none (37,816 rows since September 9). The tick removes receipts of starts
  more than thirty days gone, through an index built without blocking.
- **The type map** learns the favorite types, so a bell row obeys the same
  switch as its push.

## What a receipt's `outbox_id` says

| Value                                  | Meaning                          |
| -------------------------------------- | -------------------------------- |
| a push id                              | a push was queued                |
| `00000000-0000-0000-0000-000000000001` | bell only: no device at the time |
| `00000000-0000-0000-0000-000000000000` | the player said Not Today        |

## Not built, and why

- **A late registration reminder.** Whether late registration is open is
  decided inside the engine from the level clock (`late_reg_levels`); the
  database rows do not say when it closes (three running events read level 15,
  12 and 5 against a limit of 11). A reminder timed from a guess is the
  placeholder-start fault again. It needs the engine to say "late registration
  closes at the end of this level", which is an engine change for a cutover.
- **A "filling up" push for Sit and Gos and Spins.** They seat 2 and 3 players
  and fill in seconds; a tick that looks every thirty seconds cannot see "one
  seat left" reliably. It belongs where a seat is taken, which is also an
  engine-side change.

## Proof

`tests/unit/aFavoriteReminderReachesTheBell.pg.test.ts` installs both
migrations in order on real PostgreSQL and runs the cases in
`tests/unit/fixtures/favorite-reminder-options-cases.sql`.
