# A star follows a schedule to its replacement

Found while building the favorite tournament reminder (owner order, December
31, 2026).

## What was wrong

A star on a scheduled tournament is saved under the schedule's id. When an
operator retired a schedule and created its replacement, the star stayed on
the retired id. It lit nothing in the lobby and sent no reminder, and nobody
was told. On December 31, 10 active stars sat on 9 retired schedules; one of
those schedules ("Last Chance Six-Card PLO") had a live replacement of the
same name in the same club.

## Why it broke

`lobby_game_aliases` and `fn_lobby_current_key` were built for this ("a renamed
game keeps ONE favorite record"), and both the lobby and the reminder already
follow an alias. Nothing ever wrote one: the table held zero rows. The
forwarding existed; the step that records a replacement did not.

## The fix

Migration `20261231195126_a_star_follows_a_schedule_to_its_replacement.sql`
puts that step where a replacement happens. When a schedule is created,
switched on, switched off or renamed, a retired schedule that players have
starred is forwarded to the one active schedule with the same name in the same
club and union.

- Two or more candidates is not a replacement anybody can name: nothing is
  forwarded.
- A schedule switched back on stops forwarding.
- The trigger writes only `lobby_game_aliases`; a failure inside it is reported
  and never refuses the operator's change.
- The one existing case is forwarded at install. The other eight retired
  schedules have no replacement, so their stars correctly stay quiet.

## What stops it coming back

`tests/unit/aStarFollowsAScheduleToItsReplacement.pg.test.ts` installs the
migration on real PostgreSQL over an estate that already holds a stranded star
and runs: retire then replace, replace then retire, two candidates, a same-name
schedule in another club, a schedule switched back on, and a refused alias that
must not block the schedule change.

## Why it waits

`tournament_schedules` is read by the engine, so this file takes the engine
merge window by itself. Nothing else waits for it.
