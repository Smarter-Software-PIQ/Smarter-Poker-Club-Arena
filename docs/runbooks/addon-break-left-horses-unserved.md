# AddOnBreakLeftHorsesUnserved

Runbook for `AddOnBreakLeftHorsesUnserved` in
`infra/monitoring/tournament-rules.yml` (group `tournament-health`). Written
2026-12-14.

## What it means

```
sum(increase(poker_tournament_addon_break_unserved_total[10m])) > 0   severity: critical
```

Owner rule, October 25, 2026: "EVERY HORSE, IF THEY ARE IN THE TOURNAMENT, AND
HAVE THE CHIPS AVAILABLE TO ADD ON, SHOULD 100% BE ADDING ON IN EVERY SINGLE
TOURNAMENT IF THEY ARE STILL HAVE THERE SEAT!" (Midway Free Buys: 90%, owner
November 4). The add-on break (60 seconds, or 90 from a 35 chip buy-in since December 22) closed while Horses selected for the
add-on were still waiting: their purchase was never sent before the deadline,
or the database refused it because the period closed while it queued. Nothing
was charged for any of them. They did not add on.

A purchase the RPC refused for its own reason (no live seat, not enough chips)
is the rule working and is not counted.

**It counts Horse entries only.** A person buys from the browser and the engine
never sees that request. Their misses are `TournamentAddOnPeopleMissed`
(critical, one is enough): the page reports `ADDON_NOT_SERVED` when a person
clicked before the end and the platform refused them or did not answer.

`TournamentAddOnBreakSlow` (warning) is the early sign: the field was served,
but took at least 70 percent of the break.

## Why it happens

`process_tournament_rebuy` takes the event's exclusive rebuy lane and its
`tournaments` row and holds both to commit, so one event's add-ons are made
one at a time. The break can never serve faster than one purchase per lock
hold, whatever the engine sends.

Measured from `tournament_participant_funding_receipts` and the gateway log:

| When (Chicago)                      | Database      | In flight | Lock hold per purchase | Served in the break         |
| ----------------------------------- | ------------- | --------- | ---------------------- | --------------------------- |
| December 10 - 13 morning, 17 breaks | 4XL, 16 cores | 8         | 95 to 130 ms           | 6.7 to 10.2 a second        |
| December 12 20:53, Nightly 35K      | 4XL           | 8         | 108 ms                 | 497 of 652                  |
| December 13 21:33 and 14 01:33      | 2XL, 8 cores  | 8         | 146 and 142 ms         | 5.8 and 5.7 a second        |
| December 14 20:53, Nightly 35K      | 2XL, CPU 96%  | 3         | 374 ms                 | 158 of 728                  |
| December 15 20:53, Nightly 35K      | 2XL           | 3         | 298 ms                 | 181 of 671                  |
| December 16 20:53, Nightly 35K      | 2XL           | 3         | 231 ms                 | 245 of 679                  |
| December 16 09:33, Morning Free Buy | 2XL, quiet    | 3         | 112 ms                 | 274 of 274 offered, in 35 s |

Two separate things happened on and after December 13:

1. **The lock hold doubled to tripled in busy hours.** The database compute
   was halved on December 13 04:00 (4XL to 2XL,
   `docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md`). In the breaks that were cut
   off its CPU was up to 96% busy and I/O wait 17 to 45% (3 to 10% before,
   `smarter_private.infra_metric_samples`). In quiet hours the hold is what it
   was (112 ms). This is the larger loss, and no engine setting recovers it:
   at 231 ms a 60-second break serves about 250 purchases, a 90-second one about 385.
2. **Three in flight left the lock idle.** A purchase spends about 240 ms
   outside the lock on a quiet database and about 440 ms on a busy one, so
   three in flight did not always have one waiting: 3 to 46% of commits in
   the cut-off breaks found the database empty (0.6 to 3.8 seconds of the break
   in the Nightly 35K, 3.9 to 16.8 seconds in Midway Free Buys).
   `ADD_ON_BREAK_CONCURRENCY` is eight again since December 17, the value at
   which 0 to 2% of commits found it empty, and the database bulkhead's rebuy
   lane is eight wide for that event while its break holds the field
   (`EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT`). That recovers the idle share
   (about a tenth on a quiet database, up to about a quarter in the worst
   Midway Free Buy breaks) and nothing more.

A person's add-on goes from the browser straight to the same function and
waits on the same lock in arrival order, behind at most the purchases in
flight. People's add-ons in the cut-off breaks of December 14 and 15 took 376
to 1,057 ms; the two people who did not add on sent no purchase request.

**December 24, Nightly 35K: 113 of 621 unserved at 146 ms a purchase.** Two causes were left, and neither is the
number in flight:

- **Promo fees were added up inside the lane.** A buyer who holds promo chips needs a fee total no older than two
  hours. 16 of 21 sampled players had none, and each sum (about 170 ms) held up the whole field. Since `20261225055423`
  the engine has them added up from the start of the last hands, outside the lane (`readyAddOnFees`,
  `fn_ca_ready_tournament_addon_fees`). It moves no chips; if it is late, the purchase adds up its own.
- **The lane stood idle between batches**, about 20 of 88 seconds. Two batches are now in flight, so one is always
  waiting when the other commits (`BATCH_HORSE_ADD_ON_IN_FLIGHT`).

**Since December 25 a request made in time is served** (`20261225165451`). The
deadline has not moved. The purchase is judged by when it was asked for: a
person by when their request arrived, a Horse by the record the engine makes as
the break opens (`fn_ca_order_tournament_horse_addons`,
`tournament_addon_orders`). The tables stay on break and the pool stays open
for at most 45 seconds more, only while such a purchase is waiting, and the pool
closes behind them. Horses are now unserved only if even that runs out.

The `ADD-ON BREAK:` log line ends with the seconds the field took.

The add-on cannot start earlier: the function refuses any add-on before
`addon_period_started_at`, for people and Horses alike, and the engine's first
purchase is already made 1.0 to 1.8 seconds after it.

## First checks

1. The engine log line names the event:
   `Add-on break closed with N of M eligible horses unserved (K for lack of time)`
   and the `ADD-ON BREAK: taken, declined, unserved` line before it.
2. Tell a slow database from a field too large for the break. Read-only:

   ```sql
   WITH r AS (
     SELECT observed_at AS done,
            (wallet_snapshot->>'created_at')::timestamptz AS started
       FROM tournament_participant_funding_receipts
      WHERE operation = 'addon' AND tournament_id = '<event id>'
   ), g AS (
     SELECT done, started,
            extract(epoch FROM done - lag(done) OVER (ORDER BY done)) * 1000 AS gap_ms,
            lag(done) OVER (ORDER BY done) > started AS one_was_waiting
       FROM r
   )
   SELECT count(*) AS served,
          round(avg(gap_ms) FILTER (WHERE one_was_waiting)) AS lock_hold_ms,
          round(avg(gap_ms)) AS ms_per_purchase,
          count(*) FILTER (WHERE NOT one_was_waiting) AS found_lock_idle
     FROM g;
   ```

   `lock_hold_ms` near 110 with a field above about 500: the field is too large
   for 60 seconds. `lock_hold_ms` of 200 or more: the database is slow under
   load; look at `smarter_private.infra_metric_samples` for the same minutes.
   `found_lock_idle` above a few percent of `served`: the engine did not keep
   the lock busy; check `/health` for the event's bulkhead (`parkedByPriority`).

3. Never buy the missed add-ons afterwards by hand or by a job (CLAUDE.md
   10.12); the break is over and the database refuses them.
