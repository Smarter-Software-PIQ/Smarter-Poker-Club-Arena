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

- `fn_tournament_favorited_by(tournament)`: who has it starred now, by the
  lobby's own game key. A scheduled event is starred by its schedule, so one
  star covers every day's edition.
- `prepare_tournament_favorite_reminders`: from three minutes before the start,
  one push (`tournament_favorite_3m`) per starred player with a device, with a
  receipt in `tournament_favorite_reminder_receipts` claimed first, so one push
  per player and scheduled start.
- `prepare_tournament_reminders` (the tick the reminder worker already runs,
  waking at the next due moment) calls it. No new timer or cron.
- `claim_tournament_reminder_pushes` and `get_tournament_reminder_delivery`
  carry the event through the existing just-in-time sender. The World Hub
  change that makes the sender and the push gate recognise the event merged
  first (Smarter-Poker-World-Hub, `src/lib/push/tournament-reminder-delivery.js`
  and `push-prefs.js`).

## Decisions

- Sit and Gos and Spins are left out: their `start_time` is a placeholder.
- A registered player who also starred the event gets the favorite push in
  place of the 2 minute reminder, not both a minute apart.
- A player seated at another table is still told. Starring is asking.
- The switch is the existing Tournament Starting notification type; removing
  the star stops it. No horse is treated differently (reachability only).

## Proof before merge

The migration was installed into a throwaway Postgres with a fixture and these
cases passed: a scheduled favorite, an aliased favorite and a one-off favorite
are queued; an unstarred row, a player with no device, an inactive device, a
Sit and Go, a cancelled event, tomorrow's edition and an event four minutes out
are not; the body counts the minutes left; a second run queues nothing; the
claim returns the rows; delivery skips a removed star, a rescheduled start and
a cancelled event, and does not skip a seated player; a rescheduled start
earns a new push; a registered favoriter keeps the 15 minute push and loses
the duplicate 2 minute one; a registered non-favoriter is unchanged.
