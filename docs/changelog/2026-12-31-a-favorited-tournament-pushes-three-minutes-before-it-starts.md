# A favorited tournament pushes three minutes before it starts

Owner order, December 31, 2026, verbatim: "if a user has a tournament marked as
a 'favorite' they should get a push notification 3 minutes before that
tournament starts daily."

## What was missing

The star in the lobby only pinned a game to the top of a list. The only start
reminders were the 15 minute and 2 minute pushes to players already registered.
On the day of the order 50 players held 124 active tournament stars; none of
those stars could send anything.

## What changed

Migration `20261231184727_a_favorited_tournament_pushes_three_minutes_before_it_starts.sql`:

- `fn_tournament_favorited_by(tournament)`: who has it starred now and can still
  play it, by the lobby's own game key. A scheduled event is starred by its
  schedule, so one star covers every day's edition.
- `prepare_tournament_favorite_reminders`: from three minutes before the start,
  one push per starred player with a device, with a receipt per player and
  scheduled start in `tournament_favorite_reminder_receipts` claimed first.
- `prepare_tournament_reminders` (the tick the reminder worker already runs,
  waking at the next due moment) calls it. No new timer or cron.
- `claim_tournament_reminder_pushes` and `get_tournament_reminder_delivery`
  carry the events through the existing just-in-time sender. World Hub #5369
  and its follow-up make the sender and push gate recognise them and merged
  first.

## Decisions

- Two events. `tournament_favorite_registered_3m` (the player is in it) is filed
  under Tournament Starting and reaches a player at any hour.
  `tournament_favorite_3m` (a star alone) has its own switch, Favorite
  Tournament Reminders, and obeys a quiet window the player set and their daily
  cap.
- The body says what the event pays and costs and where the player stands:
  `"Nightly 35K" Starts In 3 Minutes. 35,000 Guaranteed. 100 Chip Buy In.
Registration Is Open.`
- Several starred events due in the same tick are one push that lists them.
- A registered player who also starred the event gets the favorite push in
  place of the 2 minute reminder, not both a minute apart.
- A player seated at another table is still told. Starring is asking.
- No horse is treated differently (reachability only).

## What was wrong, why, and what now stops it

| Fault                                                             | Why it happened                                                                                                                                                                                       | What stops it coming back                                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| A star sent nothing                                               | The star was built as a lobby sort key (`player_lobby_favorites`) and nothing else ever read it                                                                                                       | The law pins the call from the reminder tick; the Postgres cases queue real pushes                                           |
| A player who left the club would be told about an event           | A star is keyed to the game, not to membership, and it survives leaving. Measured: 9 of 98 schedule-star holders were no longer an active member of the event's club or of a club in its union        | `fn_tournament_favorited_by` requires an active membership or a registration; cases for departed, pending and never-joined   |
| Registered Sit and Go and Spin players could be reminded of a lie | The registered reminders filtered `game_type = 'spin'`. No Spin has that game type (it is NLH or PLO; the kind is `tournament_type`). Their `start_time` is a placeholder: 266 minutes off on average | The filter reads `tournament_type` in the enqueue, the due report and the BEFORE INSERT claim; law pins all three            |
| A later day of a multi-day event would be announced as a start    | Day 2 shares its parent's schedule key                                                                                                                                                                | `parent_tournament_id IS NULL AND day_number <= 1`; a case                                                                   |
| Several stars starting together would buzz once each              | One row per edition is the natural shape of an enqueue                                                                                                                                                | One push per player per tick; cases for two and four at once                                                                 |
| Two pushes a minute apart for a registered favoriter              | Two independent producers of "it starts soon"                                                                                                                                                         | The 2 minute stage and its due report skip a start the favorite receipt covers; a case and a law pin                         |
| The receipts table would grow for ever                            | `tournament_reminder_receipts`, its model, has no retention (37,816 rows since September 9)                                                                                                           | The tick removes receipts older than thirty days through `tournament_favorite_reminder_receipts_start_idx`; a case and a pin |

## Proof before merge

`tests/unit/aFavoritedTournamentPushesThreeMinutesBefore.pg.test.ts` installs
the migration as shipped on real PostgreSQL and runs 40 cases
(`tests/unit/fixtures/favorite-tournament-reminders-cases.sql`). Each rule above
was removed from the migration in turn and each removal turned a case red,
except the Sit and Go filter, which holds in three places and is pinned in all
three by `tests/a-favorited-tournament-pushes-three-minutes-before-it-starts.law.test.ts`.

## Not in this change

- The 9 stars on retired schedules: only one has a successor of the same name.
  Carrying a star to a successor needs a trigger on `tournament_schedules`,
  which the engine reads, so it ships in its own pull request.
- `tournament_reminder_receipts` (the registered reminders) still has no
  retention. It needs an index built without blocking, in its own file.
