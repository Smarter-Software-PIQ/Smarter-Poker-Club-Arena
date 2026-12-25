# A promo fee read starts with its pool

Rows: `AddOnBreakLeftHorsesUnserved` 462331 and its group (`addon-break-lane-too-slow`),
`SeatOperationSlowP95` 462765 (`buy-in-slow-writes`). Read on production, December 25, 2026, 02:12Z to 02:18Z.

## Where the time goes

`pg_stat_statements` since December 13:

| call                                | calls   | mean     | pages per call | from disk |
| ----------------------------------- | ------- | -------- | -------------- | --------- |
| `process_tournament_rebuy` (engine) | 105,899 | 963 ms   | 35,975         | 338       |
| `atomic_table_buyin` (engine)       | 9,803   | 1,037 ms | 23,214         | 1,458     |
| `atomic_table_buyin` (people)       | 337     | 215 ms   | 6,562          | 132       |

`pg_stat_user_functions`, a small sample of 26 rebuys and add-ons averaging 188 ms:
`fn_ca_promo_fee_events` ran 16 times at 141 ms each, about 46 percent of the total.

One Horse (`289adf4a`), pool open since December 21: 39,149 pages and 7,957 postings read, 715 postings used.
Every posting since November 16 was read, because the floor was `LEAST(p_from, enforced_from) - 1 day`.

## Why older postings cannot matter

A fee is posted after its hand is accepted. In the three hours before the reading, 10,548 of 10,548 nonzero
fees were posted between 0.2 s and 12 s after, and none lacked a clock. A posting more than a day before the
interval was therefore earned before it. The old rows were read only to refuse one with no clock.

## Same answer

Old and new bodies over the same 40 open accounts, in one rolled-back transaction, compared row by row:

| accounts  | identical | fee rows | old, first read | old, repeated | new, repeated |
| --------- | --------- | -------- | --------------- | ------------- | ------------- |
| 29 Horses | 29        | 9,670    | 325 ms          | 26.8 ms       | 10.1 ms       |
| 11 people | 11        | 163      | 9 ms            | 5.0 ms        | 4.4 ms        |

The new body's own first read from disk was not measured.

## Not explained by this

In three sampled buy-ins, 555 ms of 884 ms was spent in the buy-in function's own statements, not in this
reader. Three calls are too few to name the statement. 462765 stays open for that.

## Rebuilt at 04:20Z

`20261224210848` replaced this function at 04:12Z: an entry fee now counts only once its event has started. It kept
the old start date. This migration was rebuilt on that body (`c40f7e18`, read on production at 04:17Z) and carries
its change. The table above was read on the body before it and was not repeated. The native proof runs on the new body.
