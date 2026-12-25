# Only A Horse Makes A Top-Up Routine Money

Follow-up to the 43-minute money freeze of 2026-12-23 and to #14334, which this change carries.

## What was open

After the freeze, the money alarm stopped counting Horse top-ups toward the freeze line. It recognised a top-up by its label (`horse_funding`) and its route (club bank to player wallet) and did not look at who was paid. On a PostgreSQL 17 copy, 2,100,000 chips paid to 700 people under that label raised an alert and froze nothing.

No such payment has happened. All 660 `horse_funding` payments of the last 60 days went to Horses.

## What changed

- `20261225162755`: a top-up is left out of the freeze only when the wallet it pays belongs to a Horse. The alert tier is unchanged.
- Each route in the evidence says whether it went to Horses. The Money Freeze screen shows it as "660 Horses" or "660 People", and a top-up label on a payout to people is "Not A Known Routine".
- The migration passes the 30-day replay gate before it commits.

## Proof

`tests/sql/money-tripwire-2026-12-11/run.sh`: 55 of 55 cases pass. Three fail on the rule that was live before this change.
