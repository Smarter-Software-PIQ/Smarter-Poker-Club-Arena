# Only A Horse Makes A Top-Up Routine Money

Follow-up to the 43-minute money freeze of 2026-12-23 and to #14334, which this change carries.

## What was open

After the freeze, the money alarm stopped counting Horse top-ups toward the freeze line. It recognised a top-up by its label (`horse_funding`) and its route (club bank to player wallet) and did not look at who was paid. On a PostgreSQL 17 copy, 2,100,000 chips paid to 700 people under that label raised an alert and froze nothing.

No such payment has happened. All 660 `horse_funding` payments of the last 60 days went to Horses.

## What changed

- `20261225162755`: a top-up is left out of the freeze only when the wallet it pays belongs to a Horse. The alert tier is unchanged.
- Each route in the evidence says whether it went to Horses. The Money Freeze screen shows it as "660 Horses" or "660 People", and a top-up label on a payout to people is "Not A Known Routine".
- The migration passes the replay gate before it commits. The gate now reads this minute and the moments the alarm really tripped, and starts nothing after two seconds. Its first version ranked 30 days of the ledger inside the migration, which took over 13 seconds from a cold disk against a 10-second limit, so the install would have failed and held up every later migration.
- One club whose top-up batch fails no longer stops the other clubs: the reason is written on its run and the next club is paid.
- A Horse owed more than one 75,000 chip batch is paid as soon as the hourly limit allows, not only after an hour in which nobody was paid.

## Proof

`tests/sql/money-tripwire-2026-12-11/run.sh`: 55 of 55 cases pass. Three fail on the rule that was live before this change.
