# A member's location trail and the club's drop-off report get their readers (2027-01-01)

Migration `20261231232220` began keeping a trail of the pages an account visits
(`public.ca_presence_location_history`) and said "No reader yet". Migration
`20270101040442` adds the two readers and nothing else: no table, no index, no
trigger, no cron. No screen uses them yet.

## `public.ca_member_location_trail(p_club_id, p_user_id)`

```json
{
  "show_locations": true,
  "rows": [
    {
      "area": "Club Arena",
      "page": "Poker Table",
      "detail": null,
      "table_id": "uuid or null",
      "table_name": "Kings Cash or null",
      "at": "timestamp",
      "seconds": 120
    }
  ]
}
```

Newest first, the last 24 hours, 50 rows at most. `seconds` is the time until
the member's next recorded page and is null on the newest row.

Who may read it is the rule `ca_club_roster_live` applies to one location row,
through the same functions: the club's owner of record (and the service role)
reads any member; anyone else reads only their own downline
(`fn_club_is_in_downline`); a closed account, an unlisted player and a reserved
certification identity are never read; a club that turned locations off, a
signed-out caller and a member the caller may not see answer `rows: []`
(`show_locations` is false for the first two). A member does not read their own
trail, as the roster lists no location to them.

A horse has no browser and so no trail rows. The roster reader supplies its page
from its id and the ten-minute bucket of now (or of its last heartbeat). The
trail uses the same formula over the buckets of the last 24 hours, keeps a row
where the page changed, and dates each row inside its bucket, never after the
horse's last heartbeat. The newest row is always the page the roster shows for
that horse. The answer has no field that tells a horse from a person.

## `public.ca_club_dropoff_report(p_club_id, p_days default 7)`

```json
{
  "show_locations": true,
  "days": 7,
  "history_hours": 24,
  "sessions": 5,
  "pages": [{ "area": "Club Arena", "page": "Cashier", "visits": 2, "ended_here": 2, "share": 0.4 }]
}
```

For the club's owner of record (and the service role) only. Anyone else gets
`sessions: 0` and `pages: []`. `p_days` is kept between 1 and 30. A visit is one
trail row of a current, listed member. It ended a session when the member's next
row came more than 30 minutes later, or never came and the row is more than 30
minutes old. `share` is `ended_here / sessions` to three decimals. The 25 pages
that ended the most sessions are returned. Horses are not filtered.

## Two limits of the data, said plainly

- The writer removes an account's rows older than 24 hours on that account's
  next move. Days beyond the first therefore hold only the rows of members who
  have not moved since. The answer carries `history_hours: 24` so a screen can
  say so.
- The trail records a move, not a heartbeat. A member who stays on one page for
  40 minutes and then moves is counted as a session that ended on that page.

## Proof

`scripts/ci/test-location-trail-audience-postgres.py` (a step of
`migration-pg17-proofs.yml`) runs the real bodies: owner, agent, member,
signed-out caller, closed and unlisted accounts, both horses against the
roster's own answer, the switch, the 50-row cap and the session arithmetic on a
fixed fixture. `tests/the-location-trail-keeps-the-roster-audience.law.test.ts`
pins the source. The client readers ship with the screens that use them,
because a file nothing imports is refused by the unreachable-modules law.
