# Database Replies Lost

Use this runbook for `DatabaseRepliesLost` (warning) and
`DatabaseWriteRetriesExhausted` (critical) in the `postgres-health` group of
`infra/monitoring/alert-rules.yml`. Both observe; neither retries, repairs or
restarts anything.

## What fired

The game server talks to the database only through Supabase PostgREST over
HTTPS. Every attempt that ends without a database answer is counted in
`poker_db_lost_replies_total{kind}`:

- `deadline`: the client's own deadline or the caller's abort fired first
  (the hand-continuation write gives each attempt 8 seconds).
- `network`: the connection failed (reset, refused, DNS, body cut off).
- `gateway`: PostgREST or its proxy answered 502, 503 or 504 instead of the
  database.

A request that ran out its deadline while still waiting in the game server's
own queue (parked behind a tournament's bound) was never sent and is not
counted here: read `poker_event_db_bulkhead_park_timeouts_total` for those.

`DatabaseRepliesLost` fires when five or more are lost in one minute. The
writes that retry themselves have recovered so far, so no table has been
stopped by it yet.

`poker_db_rpc_retries_total{rpc, outcome}` counts the self-retrying writes
(today `fn_f06_retain_hand_continuation`, four attempts):
`retry`, `recovered`, `exhausted`. `DatabaseWriteRetriesExhausted` fires on
any `exhausted`: all four attempts lost their reply, and the table that made
the write stops dealing on that hand
(`Hand Continuation Write Is Unproven [transport_error sqlstate=unknown]`).

Both alerts stay firing for ten minutes after the last lost reply, so a
choppy link is one episode, and then resolve on their own.

## `DatabaseRepliesLate`

A warning that comes before the other two. A table that waits on a late reply
sends the request again after one second and uses whichever answer arrives first
(`poker_db_late_reply_total{outcome}`: `asked`, `copy_won`, `capped`). It fires at
15 copies in two minutes, or at any `capped`. The ordinary peak is 6. Follow the
same steps. Many `asked` with few `copy_won` means the database itself is slow,
not the gateway.

## `DatabaseLaneClosed`

The engine opens database connections of its own for three kinds of work. The
alert names the one that is off:

| Lane                     | Metric                       | Without it                      |
| ------------------------ | ---------------------------- | ------------------------------- |
| tournament hands         | `poker_f06_lane_ready`       | hands start through the gateway |
| Lightning                | `poker_lightning_lane_ready` | the same, for Lightning         |
| hand saves and purchases | `poker_money_lane_ready`     | slower purchases, one way in    |

Play goes on through the gateway. `/health` shows `disabled` for the lane:

- `disabled: true`: the database refused the lane's own function. Search the
  engine log for `disabled (` to see which lane and why. It reopens with the
  next engine, so fix the cause before the next swap.
- `disabled: false`: the lane cannot connect and tries again every minute. Look
  at the pooler and at the connections of `engine_lightning_lane` (24 at most).

## What to look at

1. Which kind: the alert's description ends with the count of each, for example
   `deadline 8;`. For another window, in Prometheus,
   `sum by (kind) (increase(poker_db_lost_replies_total[5m]))`.
   `deadline` says only that no answer came in time: the database can be slow,
   or the gateway in front of it can hold the request. Step 2 tells which.
2. Slow database or stuck gateway: in the Supabase logs, for the same two minutes,
   `select replaceAll(log_attributes['request.path'],'/rest/v1/','') p, count() n, max(toFloat64OrZero(log_attributes['response.origin_time'])) whole_ms, max(toFloat64OrZero(log_attributes['response.headers.x_envoy_upstream_service_time'])) database_ms from logs where source='edge_logs' and toFloat64OrZero(log_attributes['response.origin_time'])>3000 group by p order by n desc`.
   `database_ms` close to `whole_ms`: the database was slow, go to step 3.
   `database_ms` of a few ms beside a `whole_ms` of seconds: the request waited
   in the provider's gateway. Nothing in our code or database caused it, and the
   writes that go over the engine's own database lanes
   (`poker_f06_lane_ready`, `poker_lightning_lane_ready`) do not pass through it.
3. The database side: Supabase dashboard for the project (CPU, connections,
   PostgREST logs), and `pg_stat_activity` for long waits.
4. The engine log for the same minute (read-only):
   `docker logs --since 10m club-arena-engine 2>&1 | grep -E "retain retry|Write Is Unproven|supabase_timeout|fetch failed"`.
5. Whether tables actually stopped: `TableStoppedDealing` and
   `PokerTablesFrozen` follow within a minute or two when they do.

## History

Written after 2026-11-05, when lost replies at 12:21, 14:29 and 14:43 UTC
froze nine or ten tables each time with no alarm until the tables themselves
were noticed.

2026-12-24: the two largest bursts of the day, 1:10 PM (82 a minute) and 11:36 PM
Chicago (49), were the gateway: up to 38 s held at Cloudflare's Ashburn site for
requests the database answered in 2 to 20 ms, for the engine, Vercel and players
alike. The 1:05 AM burst (27) was the database.
