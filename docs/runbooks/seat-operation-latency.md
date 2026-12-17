# Seat operation latency (SeatOperationSlowP95, SeatOperationNearTimeout)

Alerts in `infra/monitoring/alert-rules.yml` (group `postgres-health`), read
from `poker_seat_operation_duration_ms{operation}` on the engine's `/metrics`
(`server/src/observability/engineInstruments.ts`). Reliability Controller
class: `table_liveness`, warning (migration `20261217193300`).

| operation | database function(s) | who calls it |
| --- | --- | --- |
| `buy_in` | `atomic_table_buyin` | the engine for horses; browsers call the same function for humans |
| `horse_funding` | `fn_horse_fund_from_treasury` | the engine, before a horse buys in |
| `cash_out` | `fn_cashout_seat_occupancy`, `fn_cashout_unfunded_seat_occupancy`, `atomic_table_cashout` | the engine, for humans and horses |

One observation is one attempt: request sent to answer received (database
time plus about 100 to 130 ms of Ashburn to Oregon transit).

## What fires

- `SeatOperationSlowP95`: the 5-minute p95 of one operation is over 3000 ms,
  with at least 3 attempts in the window, for 5 minutes. Healthy reference
  (Dec 10-12, edge-log origin time): 5-minute p95 median 577 ms buy-in, 312 ms
  cash-out; 99th percentile of the 5-minute p95 2,165 ms and 2,524 ms; no
  healthy call took 5 s.
  - `cause="seat_function"`: the between-hands calls (`f06_lifecycle`,
    `hand_commit`) are at their usual speed (p95 at or under 1000 ms). The time
    is spent inside the seat function: its row locks on the wallet, table or
    seat rows, or a statement in it reading from disk. Dec 16 was this case:
    hand-path p95 never passed 700 ms while cash-out p95 reached 10 s.
  - `cause="database_wide"`: the between-hands calls are over 1000 ms at p95
    too. The database or the path to it is slow for every call; read the
    disk-wait (`fn_ca_db_disk_wait_watch`), `DatabaseRepliesLost` and
    `EventDbBulkhead*` alerts first.
- `SeatOperationNearTimeout`: at least one attempt took over 10 s in the last
  10 minutes. Fires at once (no `for`); a 30 s buy-in shows here before any
  p95 moves.

## What to read (read only)

1. Which functions and how slow, per statement, since the last reset:

   ```sql
   SET statement_timeout = '15s';
   SELECT substring(query from '"public"\."([a-z_0-9]+)"') fn, calls,
          round(mean_exec_time::numeric, 1) mean_ms, round(max_exec_time::numeric) max_ms
     FROM pg_stat_statements
    WHERE query ~ '(atomic_table_buyin|fn_cashout_seat_occupancy|fn_cashout_unfunded_seat_occupancy|fn_horse_fund_from_treasury|atomic_table_cashout)'
    ORDER BY total_exec_time DESC LIMIT 10;
   ```

2. What a slow call is waiting on right now:

   ```sql
   SET statement_timeout = '15s';
   SELECT pid, now() - query_start AS running, wait_event_type, wait_event,
          left(query, 120) AS query
     FROM pg_stat_activity
    WHERE state = 'active'
      AND query ~ '(atomic_table_buyin|fn_cashout_seat_occupancy|fn_horse_fund_from_treasury)'
    ORDER BY query_start LIMIT 20;
   ```

   `Lock` / `transactionid` means another transaction holds the same wallet,
   table or seat row; `IO` / `DataFileRead` means the function is reading from
   disk.

3. The per-call distribution from the Supabase edge logs (the same numbers
   the bound was set from): `request.path` `/rest/v1/rpc/<function>`,
   `response.origin_time`, user agent `node` for engine calls.

## What not to do

Do not restart the engine, kill backends or change the database size or plan
for this alert. A fix to a seat function goes through a migration and its
lane's law tests like any other change on the money path.
