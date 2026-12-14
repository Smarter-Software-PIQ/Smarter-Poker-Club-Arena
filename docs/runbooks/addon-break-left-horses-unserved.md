# AddOnBreakLeftHorsesUnserved

Runbook for `AddOnBreakLeftHorsesUnserved` in
`infra/monitoring/tournament-rules.yml` (group `tournament-health`). Written
2026-12-14.

## What it means

```
sum(increase(poker_tournament_addon_break_unserved_total[10m])) > 0   severity: warning
```

Owner rule, October 25, 2026: "EVERY HORSE, IF THEY ARE IN THE TOURNAMENT, AND
HAVE THE CHIPS AVAILABLE TO ADD ON, SHOULD 100% BE ADDING ON IN EVERY SINGLE
TOURNAMENT IF THEY ARE STILL HAVE THERE SEAT!" (Midway Free Buys: 90%, owner
November 4). The 60-second add-on break closed while Horses selected for the
add-on were still waiting: their purchase was never sent before the deadline,
or the database refused it because the period closed while it queued. Nothing
was charged for any of them. They did not add on.

A purchase the RPC refused for its own reason (no live seat, not enough chips)
is the rule working and is not counted.

**It counts Horse entries only.** The engine offers the add-on for Horses; a
person buys it from the browser through the same `process_tournament_rebuy`,
and the engine never sees that request. A person who reached the purchase too
late (refused "Add-On Period Is Closed" while queued on the event's lock) is not
in this number. Counting people's misses needs a database-side count, and a
refused purchase rolls back without leaving a row a read-only query could find,
so it needs a write on the refusal path (a money-path change). Noted as a
follow-up; not built.

## Why it happens

`process_tournament_rebuy` takes the event's `tournaments` row
`FOR NO KEY UPDATE` before the money step and holds it to commit, so one
event's add-ons are made one at a time. Measured November 28 - December 13
(596 events, 29,734 add-ons): 6.75 to 10.6 purchases a second; the Nightly 35K
of December 12 made 497 in 56.5 seconds of a 58-second usable window. The
engine sends three at once (`ADD_ON_BREAK_CONCURRENCY`, lowered from eight on
December 14): with about as much time outside the lock as inside it, three keep
the lock busy, and a person's add-on queues behind about two Horse purchases
instead of about seven. More in flight only lengthens the queue on the row. A field above about 500 seated Horses cannot be
fully served inside 60 seconds until that serialized section is shorter.

## First checks

1. The engine log line names the event:
   `Add-on break closed with N of M eligible horses unserved (K for lack of time)`
   and the `ADD-ON BREAK: taken, declined, unserved` line before it. The same
   `ADD-ON BREAK` line on the first release with three in flight is the live
   throughput check: compare `taken` for the biggest Nightly event with the
   ~497 served at eight on December 12.
2. Purchase pace for that event, read-only:
   ```sql
   SELECT count(*), min(claimed_at), max(claimed_at)
   FROM entry_purchase_idempotency_receipts
   WHERE key_domain = 'tournament_chip_purchase'
     AND request->>'rebuy_type' = 'addon'
     AND request->>'tournament_id' = '<event id>';
   ```
3. Never buy the missed add-ons afterwards by hand or by a job (CLAUDE.md
   10.12); the break is over and the database refuses them.
