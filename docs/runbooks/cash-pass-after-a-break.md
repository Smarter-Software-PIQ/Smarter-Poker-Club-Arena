# A Cash Pass Failed Just After A Break

Use this runbook for `ClusterPassLostAfterBreak` (warning) in the `cluster`
group of `infra/monitoring/alert-rules.yml`. It observes; it repairs nothing.

## What fired

Every few seconds the engine calls `fn_cash_clusters_tick_all_uncapped` once
to manage every cash game. It is one transaction. When it is cancelled at the
8 second statement limit, or fails any other way, all of its work is lost and
the next pass starts again.

## What to look at

1. The function that was slow. In the database logs, for the minute play
   resumed, find sqlstate `57014` whose context includes
   `fn_cash_clusters_tick_all_uncapped`. The first line of the context names it.
2. Whether it is slow only after a break: compare the response times of
   `/rest/v1/rpc/fn_cash_clusters_tick_all_uncapped` in the API gateway logs
   before the break and after it.
3. What is different after a break: nothing has written for minutes. Look for a
   read that stops early only when it finds a recent row. A filter on
   `clock_timestamp()` cannot use an index as a cutoff, so with no recent row it
   reads the whole table.

## History

2026-12-25: `fn_cash_hourly_feeder_admissible` read every fleet heartbeat ever
kept because none was recent. Fixed by migration `20261225011619`.
