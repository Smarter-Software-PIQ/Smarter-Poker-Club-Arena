# The Weekly Payout Books The Union First

Migration 20261230235044, one added condition in `smarter_private.weekly_payout_next_round()`.

## What Was Wrong

The runner booked every owed book in one run and paid one unit a tick: round 1 of every book, then round 2, then round 3. Each standalone club therefore put two ticks in front of the union's players, and one unprepared club held the whole booking until 4:45 AM Chicago. Rakeback Received notices waited for every club's third round.

- December 21, no standalone club: players paid at 4:10 AM.
- December 28, nine certification clubs with 0.16 to 0.25 of fees each: players paid at 4:29 AM.
- January 4, as the plan stood on December 30: 23 clubs, 22 of them certification clubs, with seven to fifteen more created a day.

## What Changed

Until 45 minutes past the payout time, a plan that owes a union books only the union. The clubs follow in a second run of the same week, as on November 9. From those 45 minutes on the booking is unchanged. No amount, round, proof, lock or receipt changes. The payout report is sent once for each run.

## Proof

`scripts/ci/test-rakeback-cascade-real-runner-postgres.py`: production's exact runner refuses to book a prepared union beside one unprepared club; with the migration the union is booked, paid three rounds and released in five ticks while the club waits, and the 4:45 booking is identical before and after.
