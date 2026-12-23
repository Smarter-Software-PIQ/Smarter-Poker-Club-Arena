# The reward report judges by the terms in force

Migration `20261223131443`. Installs after `20261223045500` (the check-in ladder) and `20261223065439`
(the combined activity cap).

## What was wrong

`reward_integrity_snapshot_v1` feeds the World Hub page `/hub/admin/diamond-liability`. It accepted a
mission only at 4 diamonds and a month only against 3,300 or 4,500. From 2026-12-24 a mission pays 5
or 10, so every correct one would have been reported as wrong. Check-in payments were not looked at.

Nobody is alerted by it: no cron job, digest or push reads it. An admin sees it on that page.

## What it is now

- A mission or check-in is judged by the terms of its own date, the member's streak day and the rate
  they held when paid. A player on the free first week is judged at the VIP rate.
- The caps are judged for each of the last 30 dates, by the activity terms in force on it.
- `checkin_receipts` is a new check. Every other check, key and field is unchanged.

`monthlyCap` is now the 30-date limit in force (3,000 and 6,000). `capBasis` keeps its text because
the World Hub refuses any other.

## Proof

`scripts/ci/test-reward-report-reads-the-terms-postgres.mjs`, run by the Daily Missions PostgreSQL step.
