# Where Sessions End counts from the last time a member was heard (2027-01-01)

Migration `20270101154819`, the Club Data section and its proof.

## What was wrong

The report worked ends out from the trail of page moves. A member who played at
one table for 31 minutes and then opened the lobby was counted as a session that
ended at Poker Table. Read on production on January 1: Poker Table had 49 of 193
ends. The trail also keeps only 24 hours and 500 rows a member, so no longer
report could be asked of it.

## Why it broke

A trail row says where a member went next, not whether they were still there. The
writer already held the answer, `ca_presence_location.reported_at`, which moves
about once a minute while the page is in use, and the report never read it.

## What it does now

- A session ends on the page the member was last heard on, once nothing has been
  heard for 30 minutes. The writer counts it when they come back; the report adds
  the members who have not come back. Each end is counted once.
- Counts are kept per hour for 31 days, so the section has a switch: 24 Hours,
  7 Days, 30 Days. Until the count is as old as the window, a line says
  "Counted Since Jan 1, 2027".
- The last day of visits was carried over from the trail. Its ends were not,
  because they were the wrong figure, so Sessions starts low and fills in.
- The counters hold an account, an hour, an area, a page and two numbers. Nobody
  can read them except through the owner's report, which never names a member,
  and a closed account's counters are deleted with its location.

## What stops it coming back

`scripts/ci/test-location-trail-audience-postgres.py`, case h, plays an hour at
one table, a forty minute absence, a return to the same page and to another one
on a real PostgreSQL. `tests/the-location-trail-keeps-the-roster-audience.law.test.ts`
refuses a report that reads the trail again.
