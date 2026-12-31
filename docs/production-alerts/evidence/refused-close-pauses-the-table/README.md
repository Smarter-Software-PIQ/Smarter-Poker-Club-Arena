# A refused table close paused the table

Read from production on 2026-12-31, read only. Alert row 466578; the owner was paged at 12:19Z.

The hands blamed `operator_floor_hold`, but no operator hold existed. `passOperatorFloorBoundary` also returns true when
`passHourlyCashBoundary` does, and the dealing loop then records the wait under the operator's name.

`fn_cash_hourly_table_close` answers HTTP 400 when `ca_promo_unlock_is_paid_for` refuses a cash-out (SQLSTATE 23514),
and 500 when it is busy (55P03), which the engine already handled.

| hour (UTC) | 400 answers | hands after an `operator_floor_hold` wait |
| ---------- | ----------- | ----------------------------------------- |
| 03         | 5           | 5                                         |
| 05         | 1           | 1                                         |
| 08         | 3           | 3                                         |
| 11         | 1           | 1                                         |

Between 12:00Z and 12:14Z there were seven 400 answers (12:00:07, 12:02:25, 12:06:23, 12:06:42, 12:07:52, 12:10:30,
12:13:22). Each is followed by one hand that recorded the pause, and no other hand recorded one.

At 02:00Z there were 138 answers of 400 and four such hands, whose waits ran from 15 seconds to 11 minutes 28 seconds.

**Why dealing on is safe.** The function reads the operation's saved receipt first, under a lock on the operation id. A
constraint refusal therefore proves that neither this attempt nor an earlier one with the same id was committed.

**The engine's own log agrees** (`engine-20261231T130033Z`, read only). The `operator_floor_hold` breaches at table
a43de46f come about 3.5 seconds after a `cash_hourly_close_outcome_pending` for that table (reported at most once a
minute), and every one of those reports names `ca_promo_unlock_is_paid_for`. The same Horse's cash-out was refused 1,113 times in that log, at two tables. The
engine's own delay counter missed all of them, because `operator_floor_hold` is on its list of owed waits.
