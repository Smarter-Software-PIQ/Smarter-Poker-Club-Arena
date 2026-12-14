# Sunday runs a quarter more cash tables (2026-12-13)

Dan asked why only one No Limit Hold'em cash table was running at 2 PM on a
Sunday. Nothing had broken. He then ruled: "sunday should always have 25% more
cash tables at all hours then any other day."

## Measured (production, read-only, 2026-12-13 14:23 Chicago)

- `fn_cash_hourly_table_range()` read `target_min` 2, `table_cap` 4. The floor
  was at that cap: PLO4 on three Horse-only tables and PLO6 on one, plus Classic
  1/2 No Limit (the ruled game). No Limit Hold'em held that one table.
- `smarter_private.cash_seat_occupancy_history`, tables occupied at 14:00
  Chicago: 18 to 21 on every day from 2026-11-18 to 2026-12-03, and 1 to 7 on
  every day since. The drop is 2026-12-03 16:20 to 18:00 Chicago, when
  `20261203194215` (cash tables follow human play) installed.
- Since `20261207045821` Saturday and Sunday ran the weekday numbers, because
  `floor(x * 1.2)` of 2 and 4 is 2 and 4.

## What changed (20261213203759)

One function, `public.fn_cash_hourly_table_range`. No table DDL, no money moved,
no new cron, trigger or loop.

| Chicago hour | Monday to Saturday | Sunday |
| ------------ | ------------------ | ------ |
| 00:00-02:59  | 4                  | 5      |
| 03:00-13:59  | 2                  | 3      |
| 14:00-17:59  | 4                  | 5      |
| 18:00-21:59  | 6                  | 8      |
| 22:00-23:59  | 4                  | 5      |
| table-hours  | 82                 | 110    |

- Sunday is `ceil(weekday cap x 1.25)`, rounded up so it is always more than the
  same weekday hour. It is computed from the weekday number, so a later change
  to the weekday hours carries Sunday with it.
- Monday to Saturday are unchanged. Saturday keeps the 2026-12-03 "at most 20%"
  ceiling; this order replaces it for Sunday only.
- `target_min`, which only the engine alarms read, is unchanged on Sunday.
- Sunday night steps down across Monday's first quarter hour (5, then 4), the
  way every downward hour does.
- Tables with a person, or inside their 30 to 60 minute departure dwell, are
  still added on top and never counted.

## Also in this change

`20261210164850` (the owner's 2026-12-10 cash hours) had been applied to
production through the Supabase MCP and its recording, pull request #13103, was
never merged: `tests/a-patched-function-declares-its-post-image.law.test.ts`
refused it because the recording declared no post-images. Production therefore
held a body main had never seen. This change carries that recording byte-exact
(md5 `963f38f29bec4eab1a2c7c381e2fe07e`), with its law, and adds the four
post-images to its manifest row, read from production on 2026-12-13.

## Proof

- `scripts/ci/test-sunday-runs-a-quarter-more-postgres.py` (disposable
  PostgreSQL): the pinned pre-image is production's `43390303`; before, Sunday
  equals Wednesday at every quarter hour; after, every Sunday quarter hour is at
  least a quarter above it and the declared post-image `3a825f85` is installed.
- `tests/sunday-runs-a-quarter-more-cash-tables.law.test.ts` reads the newest
  definition of the function, so a later migration cannot drop the rule.

## Undo

A new migration that restores the body in `20261210164850`, pinned to pre-image
`3a825f857e8babc62564b6ae2dd322de`. This is an owner ruling; do not remove it
without him.
