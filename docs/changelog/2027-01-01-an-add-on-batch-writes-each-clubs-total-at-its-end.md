# An add-on batch writes each club's event total at its end

Migration `20270101030935_an_add_on_batch_writes_each_clubs_event_total_once_at_its_en.sql`. Alert rows 466877 and 466870.

## What broke

In the Nightly 35K's add-on break on January 1 (02:53 UTC) the database broke about 30 deadlocks in a minute. Each one cost two
add-on batches a second, and the purchase that lost was refused and had to be asked for again. The break ran slow.

## Why

Since `20261231203646` an event's Horse add-on batches sell side by side. Rows the whole event shares are added up during a batch
and written once at its end. One was missed: `ca_club_data_game_ct`, a club's Club Data total for the event. A batch took it at a
club's first purchase and kept it. Batches go table by table and tables mix clubs, so two batches took the same clubs in opposite
order. The proof that shipped with that file used one club and did not run the Club Data writer, so it could not see it.

## What changed

Inside an add-on batch of the event, and nowhere else, that total is added up too and written once at the end, clubs in order. The
numbers are the same. Cash games, prizes, refunds, rebuys and single purchases write it as before.

## What keeps it this way

`scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py` now sends every purchase through the real Club Data writer
and has two batches meet the same two clubs in opposite order. It fails on the old functions. It runs on every pull request that
touches a migration. `DatabaseDeadlocksElevated` reports any recurrence to the alert store.

The deadlock runbook also names the log line to read when a function catches the error: the old query returned nothing here.
