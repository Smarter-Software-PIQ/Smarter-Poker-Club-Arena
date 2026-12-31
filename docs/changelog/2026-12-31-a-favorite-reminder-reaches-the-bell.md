# A favorite reminder reaches the bell and obeys the player's options

Second part of the owner order of December 31, 2026 (a starred tournament
pushes three minutes before it starts), after he asked for every improvement
on the list to be built.

Migration `20261231213144_the_favorite_reminder_reaches_the_bell_and_obeys_the_players.sql`.
The bell's type map is its own file, `20261231222015_the_bell_knows_the_favorite_tournament_reminders.sql`.

Why two files, and why these versions. The first draft (version 20261231194241) replaced
`fn_notification_type_pref_key` inside the big migration. Another pull request (#15516, then 20261231210611) replaced the same function the same afternoon, so the draft would have
installed an older copy of the map over a newer one and dropped the three invoice notices.
The ownership check refused it. The fix: build the map on the body 210611 installed, give
both files versions after it, and put the map in a file of its own, because
`scripts/ci/test-recorded-referral-placement.py` runs every writer of that map whole in its
chain and the reminder functions cannot run there. The map file refuses to install over any
definition but the one it was written against. A concurrent index built before the
transaction is now checked valid inside it (the wave 5C law).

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

## Launched is not started (found live, December 31, 2026, 4:30 PM Chicago)

The first live evening showed it. NEW YEARS EVE Bounty Hunter (two entrants) sent its
favorite reminder at 4:27:00 PM, three minutes before its 4:30 start. Afternoon Free Buy,
the same minute, had twelve stars, six of those players with a device, and sent nothing.

Cause, read from rows. The engine launches an event before its start: `tournament_launch_receipts`
shows the Free Buy claimed at 4:23:18 PM and completed at 4:24:46 PM. From then
`tournaments.status` is RUNNING, `started_at` already holds 4:30:00, and every entrant has a
seat, while `start_time` is still ahead. Small events launch about two minutes early. Every
reminder query asked for `status IN ('ANNOUNCED','REGISTERING')`, so:

- the favorite reminder (three minutes) never reached a large event;
- the registered two minute reminder had never reached one either: Afternoon Free Buy,
  December 28 to 31, a 15 minute reminder every day and a 2 minute reminder never;
- had the status test alone been widened, the sender would still have dropped the registered
  reminder as "seated", because the launch seats every entrant.

Why it was not caught. The test estate had no launched event: every fixture tournament was
REGISTERING or ANNOUNCED, copied from the queries being replaced. The 40 cases proved the
rule as written, and the rule was wrong about the largest events of the day.

Fix, at the cause. `fn_tournament_awaits_start(status, start_time)` is the one answer to
"has this event still to start": ANNOUNCED, REGISTERING, or RUNNING with its start ahead.
The five reminder functions ask it and no longer carry their own status list. A seat at a
table of the event being reminded is not "already at a table". A launched event says
"Registration Is Open" only while late registration is on, and otherwise says nothing of it.

Hardening. The law test refuses a reminder function that spells the status list out again.
The database test has a launched large event, one with late registration, one already
going, an entrant holding only the launch seat and an entrant also at a cash table. The
migration's own install probe refuses to install if a launched event is not read as waiting.
