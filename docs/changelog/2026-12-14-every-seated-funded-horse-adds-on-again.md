# Every seated, funded Horse adds on again (outside Midway Free Buys)

Owner, October 25, 2026, verbatim: "EVERY HORSE, IF THEY ARE IN THE TOURNAMENT,
AND HAVE THE CHIPS AVAILABLE TO ADD ON, SHOULD 100% BE ADDING ON IN EVERY SINGLE
TOURNAMENT IF THEY ARE STILL HAVE THERE SEAT!"

## What was wrong

PR #8408 (October 27) set `HORSE_ADDON_PARTICIPATION_RATE` to 0.74, citing "The
owner requested a 74% random chance instead". No owner quote for a 74% rate was
found in the repository or the owner's chats. The only later owner ruling on
add-ons is November 4: in Midway Free Buys, Horses rebuy and add on at 90%.

Measured November 29 - December 13 (Chicago), completed MTTs, Horses alive at
the add-on break: paid events 15,241 chances, 11,296 taken (0.741), 3,945 not
taken, 3,943 of them declined by the 74% draw although every one had the chips
(lowest wallet 286 against an add-on of at most 110). Midway Free Buys matched
their 90% rule.

## What changed

- `server/src/services/FreeBuy.ts`: `HORSE_ADDON_PARTICIPATION_RATE` is 1, so
  `horseAddOnRateFor` returns 1 for every event that is not a Midway Free Buy.
  Midway Free Buys keep 0.9; a short guarantee still lifts them to 1. Lane
  lead-20 ruling, December 14, 2026.
- Seat and chips stay where the money moves:
  `fn_ca_process_tournament_chip_purchase_money_v1` refuses "No Live Seat ... No
  Charge Is Made" and "Insufficient club chips". Proved on the md5-pinned
  production body by
  `scripts/ci/test-a-horse-without-a-seat-or-chips-is-never-charged-an-add-on.py`
  (tournament event lane).
- The "Add-on break closed with N ... unserved" line is now also an alarm:
  `poker_tournament_addon_break_unserved_total` counts the Horses the break ran
  out of time for, and `AddOnBreakLeftHorsesUnserved` fires on any increase
  (`docs/runbooks/addon-break-left-horses-unserved.md`).

## Three purchases in flight, not eight

Lane lead-20 ruling, December 14, after addoncap20's measurements: each add-on
holds the event's exclusive rebuy lane and its tournaments row to commit
(~120-160 ms inside, ~120-135 ms outside on the Nightly 35K). No safe in-path
change fits ~650 in 60 s today. `ADD_ON_BREAK_CONCURRENCY` drops from 8 to 3:
three already keep the lock busy, so Horse throughput holds, and a person's
add-on (same lock, arrival order) queues behind about two Horse purchases
instead of about seven. Lock model in TheAddOnBreakServesTheWholeField: 652
Horses, 130 ms out and 130 ms in, 459 served at eight against 454 at three (the
difference is the purchases eight still had in flight at the deadline, which the
database refuses), a person behind 6 at eight and 1 at three. The live check is
the `ADD-ON BREAK: N taken` line of the first engine release carrying this.

## Capacity (not fixed here)

`process_tournament_rebuy` takes the event's `tournaments` row
`FOR NO KEY UPDATE` before the money step and holds it to commit, so one event's
add-ons are made one at a time. November 28 - December 13 (596 events, 29,734
add-ons): 6.75 to 10.6 purchases a second; the Nightly 35K of December 12 served
497 in 56.5 seconds. pg_stat_statements: 824 ms mean per call with eight in
flight, about 115 ms on the row each. A 60-second break therefore serves about
400 to 600 purchases per event, about 500 at the median pace. The largest paid
field had 652 Horses seated at the break, so the biggest Nightly events will
leave roughly 100 to 150 Horses unserved until the serialized section of the
purchase is shortened in the database. More requests in flight from the engine
only lengthen the queue on the row. The alarm above reports each one.

## Expected daily effect

About 263 more Horse add-ons a day in paid events (3,945 over 15 days), minus
about 16 a day the big Nightly fields cannot fit: roughly +250 Horse wallet
debits and +6,000 to +7,400 chips a day into prize pools (average add-on price
about 25 to 28). No ledger, database function or migration changes.
