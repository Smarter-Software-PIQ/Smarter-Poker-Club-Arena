# The Lightning Clock Proof Stops Failing By The Clock

A required check was red on pull requests that had nothing to do with it. No product code changes here. (The CSS Beat decision budget, which failed on slow runners, has a pull request of its own.)

## "Migration proofs on one PostgreSQL 17": The Lightning Clock

`scripts/ci/test-lightning-clock-is-planned-once.py` asks the old Lightning functions and the new ones the same questions and compares the answers. Five of the questions read the clock themselves. The old answers were taken, the migration applied, and the new answers taken up to minutes later. When a taper step or a window's end passed in between, `fn_lightning_prime_time_table gives the same answers` failed: the functions were right and had been asked about two different moments.

Every reading of the clock in the fixture, the old functions and the migration is now one pinned instant. Both sides are asked at exactly the same moment, and no longer at whatever moment the job ran but at eleven: an ordinary afternoon, the half hour and the hour (on it and a millisecond before), midnight and the month's and year's end in UTC and in Chicago, and the night the clocks go back. A clock reading the pin does not know stops the test. How long the functions take is still measured on the functions exactly as they ship, on the real clock.

- Run here on PostgreSQL 16: 63 of 63 pass. (CI runs PostgreSQL 17.)
- The old fault, made on purpose (the second half asked 25 minutes later): the same line fails as in CI.
- A migration with its target worked out wrongly still fails.

## Other Tests At A Boundary

Fixtures that cut a week, month or year of the clock beside a relative time were read and guarded in #15583 (the same evening's Rabbit Hunt failure). Searched again here: 24 client tests and database tests hold a day, month or hour bucket beside a relative time. Run with the clock at 00:20 UTC on Monday, February 1, 2027: 182 assertions pass and none fails. Seven of the files could not start their PostgreSQL there (it refuses the root user) and were not judged by that run.

One more was met by chance and is fixed: `tests/unit/aFavoriteReminderReachesTheBell.pg.test.ts` failed on an unrelated pull request at 11:49 PM Chicago on December 31. Its events start within the hour and the readout it checks counts by Chicago day, so in the last hour of a day the same reminders are two days' counts. For that one question they are now moved to a single noon, as far apart as they were. With the clock at 11:49 PM the old fixture fails; the new one passes at 11:49 PM, 11:57 PM, five seconds past midnight and noon.

The standing check that runs the clock tests at the hours that break them (`scripts/ci/clock-tests.mjs`) stood at 3:00 UTC on January 1 of the next year. That had two faults. A failure that lives in the first hour of a month was outside it; and once the UTC year had turned, on the evening of December 31, "next January 1" was twelve months away, where two tests fail only because their fixed dates are a year old (`tests/unit/vipWeekOffer.pg.test.ts`, `tests/promo-unlock-rules.law.test.ts`). It now stands at 00:20 UTC on the first of the next month. Fixed dates that grow old are still met by the check's six-week moment.

Security review: test and CI tooling only. No database change, no money door, no permission, no secret.
