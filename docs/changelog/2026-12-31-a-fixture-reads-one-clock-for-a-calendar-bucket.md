# A Fixture Reads One Clock For A Calendar Bucket

Owner order: Dan, 2026-12-31, the deployment pipeline ("find the bottle neck and fix any and all issues"), within his three limits of that day. No product code, migration, workflow or setting is changed: two test fixtures, one guard and its law.

## What Was Wrong

From 00:00 to 01:00 UTC on 2027-01-01 (6:00 PM to 7:00 PM Chicago on December 31) the job "Accounting transactions shard 2/10" was red on every pull request. It runs `scripts/ci/test-rabbit-hunt-enhancements.sh`, which ended in `service door unchanged: {"ok": false, "reason": "no_monthly_usage_to_release"}`.

The cause, read from the fixture and the function it exercises:

- `tests/fixtures/rabbit-hunt-enhancements/assertions.sql` counted a player's monthly Rabbit Hunt allowance in the UTC month of `now()` (the row in `vip_feature_usage_monthly`), and 50 lines later recorded the charge at `now() - interval '1 hour'`.
- `fn_rabbit_hunt_charge_correction_core` (migration `20261102080031`) releases the allowance of the month the charge was made in: `v_month := to_char(v_charged AT TIME ZONE 'UTC', 'YYYY-MM')`, and answers `no_monthly_usage_to_release` when that month has no counted use.
- In the first hour of a UTC month "an hour ago" is last month. The fixture had counted this month. The function was right; the fixture described a charge in a month it had not counted.

Why no check saw it for two months: a month boundary is met once a month, for one hour. The fixture was written on November 2 and every run that judged it was green. By the same reading it will have failed in the first hour of December 1 UTC as well (a Monday evening in Chicago); whether anyone saw that hour was not checked.

#15557 clamped the charge to the month start the same evening, which stops the first-hour failure. Two things were left:

1. **Two readings of the clock.** The counted month and the charge time were still separate statements, each with its own `now()`. A run that crosses midnight of the 1st between them counts last month and charges this month.
2. **The sibling fixture**, `tests/fixtures/rabbit-hunt-authority/assertions.sql`, had the same two readings (three, with the assertion block), and placed its two allowance charges with `date_trunc('month', now())`, which cuts the month in the session's time zone while the functions count in UTC. On a machine whose zone is not UTC it fails for the hours between the two month starts.

## What Changed

- **Both Rabbit Hunt fixtures run their clock readings inside one transaction.** In a transaction `now()` is one instant for every statement and for the functions under test, so the month counted and the month charged are the same month by construction. The enhancements fixture keeps the clamp (an hour ago, or the month's first instant). The authority fixture now cuts its months in UTC. Nothing an assertion proves is weakened: every assertion is the same line as before.
- **A guard** (`scripts/ci/fixture-calendar-pairs.mjs`, `tests/a-fixture-reads-one-clock-for-a-calendar-bucket.law.test.ts`). Over every fixture and database test under `tests/`, `scripts/ci/` and `supabase/tests/`, it finds a week, month, quarter or year bucket of the clock (`to_char(now(), 'YYYY-MM')`, `date_trunc('month', now())`, `extract(week from now())` and their spellings) beside a relative time (`now() - interval '1 hour'`) that is not clamped to a bucket. Copies of product code (function bodies, column defaults) are left out. Such a file is either fixed or listed in `scripts/ci/fixture-calendar-pairs.json` with its exact relative times and a reason a person can check. A new file with the pair, or a new relative time in a listed file, fails the law and is told both ways out.

## The Other Fixtures

Seven files hold the pair. Each was read:

| File                                                                      | Verdict                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/fixtures/rabbit-hunt-enhancements/assertions.sql`                  | The defect. Fixed.                                                                                                                          |
| `tests/fixtures/rabbit-hunt-authority/assertions.sql`                     | Same defect in two forms. Fixed.                                                                                                            |
| `tests/sql/non-vip-prices/assertions.sql`                                 | Not the defect: its throws are written at the UTC month start itself; the relative times are membership and pass lifetimes.                 |
| `tests/sql/vip-monthly-allowances/assertions.sql`                         | Not the defect: the same shape as the file above.                                                                                           |
| `tests/sql/vip-entitlement/assertions.sql`                                | Not the defect: the month appears once, in an assertion that no monthly row was written; a trial counts on its own week across a month end. |
| `tests/sql/promo-engine.sql`                                              | Not the defect: the week is read only by two guards that already skip one assertion on a Monday before 1:20 AM Chicago.                     |
| `scripts/ci/probes/f06-shared-hand-lane/historical_bank_qualification.py` | Not the defect: the month keys a row that is only counted back; the relative time is the end of a maintenance break.                        |

**Not fixed, and said plainly.** `non-vip-prices` and `vip-monthly-allowances` count a month in one statement and call the function in a later one. A run that crosses midnight of the 1st between the two would count last month. That is a second reading of the clock with no relative time in it, a different shape from the one this guard finds, and it needs the run to straddle the boundary by seconds. It was not reproduced and is not changed here.

**Day buckets are not judged.** 67 more files hold `CURRENT_DATE`, `now()::date` or a day `date_trunc` beside a relative time (`node scripts/ci/fixture-calendar-pairs.mjs --days` lists them). A day boundary is met every evening on a busy pipeline, so a wrong one is found within a day, and listing 67 files by hand would make the register a formality. They were not read one by one. Of the 30 that are test harnesses, 24 were run at mid-month and again with the clock at 00:20 UTC on Monday 2027-02-01 (the first hour of a day, a week and a month at once): all 24 passed both times. The other 6 could not be run on the machine used (they need PostgreSQL 17, an extension or a Node setup it lacked), and the 37 fixture and test files that are not harnesses were not run on their own. Unsure, not cleared.

## Shown With The Clock Moved

Run with the repository's own moved clock (`scripts/ci/moved-clock.c`, preloaded, as `scripts/ci/clock-tests.mjs` does) on Linux with PostgreSQL 16, through the unchanged harness scripts:

| Fixture                                                 | Clock                                                      | Result                                   |
| ------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| enhancements, before #15557                             | 2027-02-15 12:00 UTC                                       | pass                                     |
| enhancements, before #15557                             | 2027-02-01 00:20 UTC                                       | **fails**: `no_monthly_usage_to_release` |
| enhancements, main (clamped, two readings)              | 2027-02-01 00:20 UTC                                       | pass                                     |
| enhancements, main, an 8 second pause between the two   | started 2027-01-31 23:59:56 UTC                            | **fails**: `no_monthly_usage_to_release` |
| enhancements, this change, the same pause               | started 2027-01-31 23:59:56 UTC                            | pass                                     |
| enhancements, this change                               | 00:20, 00:00:01 and 00:59:50 of a 1st; 23:59:58; mid-month | pass, all five                           |
| authority, main, an 8 second pause between the readings | started 2027-01-31 23:59:55 UTC                            | **fails**: `no_monthly_usage_to_release` |
| authority, main, session zone America/Chicago           | 2027-02-01 02:00 UTC                                       | **fails**: `no_monthly_usage_to_release` |
| authority, this change, the same pause                  | started 2027-01-31 23:59:55 UTC                            | pass                                     |
| authority, this change, session zone America/Chicago    | 2027-02-01 02:00 UTC                                       | pass                                     |
| authority, this change                                  | 2027-02-01 00:20 UTC and mid-month                         | pass                                     |

The pause is a `pg_sleep(8)` added to a copy of the fixture for the demonstration only; it stands in for a run that happens to cross midnight between two statements.

## Tests

`tests/a-fixture-reads-one-clock-for-a-calendar-bucket.law.test.ts` (14). Against the two fixtures as they were (enhancements before #15557, authority as on main) 9 of the 14 fail; with this change all pass. One case rebuilds the December 31 fixture from today's and shows the law names the hour-behind charge.

## Not Done

- No test runs the database fixtures with the clock moved in CI. `scripts/ci/clock-tests.mjs` moves the clock for vitest files only; the accounting shards run at the real time. Adding that is a `ci.yml` change, which another change owned that day.
- The 67 day-bucket files, as above.
