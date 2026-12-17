# The Add-On Break Keeps Its Lock Busy Again (2026-12-17)

Lane lead-21. Follows `2026-12-14-every-seated-funded-horse-adds-on-again.md`.

## What Went Wrong

PR #13394 restored the owner's rule that every seated, funded Horse adds on
(Midway Free Buys stay at 90%) and cut `ADD_ON_BREAK_CONCURRENCY` from 8 to 3
on a model that said three purchases in flight keep the event's lock as busy
as eight. Live, the 60-second break of the Nightly 35K served 158, 181 and 245
Horses of about 700 (497 of 652 on December 12), and Midway Free Buy add-ons
fell to 47 to 69%.

## What The Measurements Say

Read from `tournament_participant_funding_receipts` (transaction start and the
receipt's own clock), the gateway request log and
`smarter_private.infra_metric_samples`:

- The break did not start later (first purchase 1.0 to 1.8 s after the period
  opened, before and after) and the engine kept three requests in flight.
- The time one purchase holds the event's lock went from 95 to 130 ms to 208
  to 374 ms in busy hours. That began the evening of December 13, at eight in
  flight, the day the database compute was halved (4XL to 2XL), and it is the
  larger part of the loss: at 231 ms a 60-second break serves about 250.
- Three in flight also left the lock idle for 0.6 to 17 seconds of the cut-off
  breaks (the least in the Nightly 35K, the most in Midway Free Buys), because a purchase spends longer outside the lock (about 240 ms
  quiet, about 440 ms busy) than the model assumed (130 ms).
- No person was refused: the two people who did not add on in cut-off breaks
  sent no purchase request; the four who did were served in 376 to 1,057 ms.

## What Changed

- `ADD_ON_BREAK_CONCURRENCY` is 8 again, the value measured at the lock's own
  pace.
- The database bulkhead's rebuy lane (three per event since December 15) is
  eight wide for an event while its add-on break holds its field
  (`holdFieldForAddOnBreak`, `EVENT_DB_HELD_FIELD_REBUY_MAX_IN_FLIGHT`), and
  three otherwise. Other events keep the rebuy slots they had.
- The lock-model test is replaced by one built on the measured timings; it
  fails at three in flight.
- `AddOnBreakLeftHorsesUnserved` is critical (it fired ten times as a warning
  and nobody was told): rule label and classification row
  (`20261217134637`).

## What This Does Not Fix

The lock hold. On the database as it is in busy hours, the Nightly 35K break
will serve about 250 to 280 of about 700 Horses and the alert will fire. That
needs the purchase to be faster inside the lock (database capacity, or the
disk work the purchase does under the lock), which is outside the engine.

## Live Check After Release

- Nightly 35K, 20:53 Chicago: Horses served in the break (245 on December 16
  at three in flight). Expect the idle share back, about 255 to 280 at the
  present lock hold; 497 was the count at a 108 ms hold.
- Midway Free Buys: Horse take rate against the owner's 90% (47 to 69% on
  December 15 - 17). The runbook query gives `lock_hold_ms` and
  `found_lock_idle` per event; `found_lock_idle` should be near zero.
