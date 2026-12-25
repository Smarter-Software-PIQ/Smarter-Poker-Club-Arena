# The First Table Is Not Left Empty

26 of 133 promo players cashed out of their first cash table within three
minutes. 24 of them never paid a fee there. Production records show why.

- 23 of the 24 were never dealt a hand. The other was dealt one.
- None was removed, sat out by the table, or held for the big blind. Every exit
  was the player's own.
- Of all 133, players dealt in within 30 seconds never left inside three minutes
  (0 of 40). Between 31 and 90 seconds, 2 of 36 did.

When a game is full, the next player opens its feeder and sits there first. Two
faults could leave them alone on it for good.

## The game was closed around them

The hourly closer looked only at the table it was closing. A full Main 1 of
Horses could be closed while a person sat on its feeder. 127 closures did this
from December 10 to 25. `fn_cash_hourly_table_drain_candidate` now passes over
every table of a game a person sits in or is on the list for.

## Nobody was allowed to join them

Below .50/1, the fleet would not seat a Horse on a feeder once Main 1 was
closed, even with a person sitting there. 32 sittings by 21 players met this
from December 11 to 25, and 25 of them were never dealt a hand.
`horseUnionCashTableAllowed` now lets Horses join a person at every stake.
Horses still never start such a table, and the variants and stake ceiling hold.

## The wait now says what it is

17 of the 24 left before an opponent had time to sit. The owner's 40 to 75
second arrival pace is unchanged. Under "Waiting For Players" the felt now
reads "You Are Seated. Dealing Starts As Soon As Another Player Joins."

## Not changed: the suggested buy-in

A smaller suggested first buy-in was considered. Players who sat with the table
maximum lost it all in that sitting less often (12 of 48) than players who
brought less by choice (19 of 51), and as many came back. The suggestion stays.
