# The Freeze Rehearsal

`.github/workflows/freeze-rehearsal.yml` stops a real tournament and leaves it to the platform. It runs on a pull request that changes the engine files that notice and cure a freeze, the two alert rule files that page for one, or the rehearsal itself. It reaches neither production nor the Backup host and holds no credential.

## What It Plays

A 30 player freezeout (29 made-up Horses and one person with no screen open) on production's schema (the `window-rehearsal-schema` capture, no rows). `scripts/ci/freeze-rehearsal/seed.sql` enters them through production's own entry doors. The engine is built from the tree under test and talks to the database through the real PostgREST. Entry, hands, knockouts, table moves, the finish and the prizes are production's own functions.

| Case                                          | What is done to it                                                                                                                                                                                          | What must happen                                                                                                                                                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knockout-blocked`                            | Another transaction holds the busted player's row for seven minutes                                                                                                                                         | The watchdog hands the event on once after two minutes, `TournamentBustsNotRecorded` fires, the knockout records as soon as it can                                                                                    |
| `hand-stopped`                                | Another transaction holds the chairs of one table for seven minutes                                                                                                                                         | The stopped table or its stuck settlement is counted, the owner is told once, no other table pauses for a minute, the table deals again                                                                               |
| `engine-restart`                              | Both, and the engine is killed without a goodbye in the middle                                                                                                                                              | One message about the freeze and one about the restart. The next engine takes the event back and both recover                                                                                                         |
| `past-the-restarts`                           | The knockout stays blocked until the three restarts and the announced pause are over                                                                                                                        | Three hand-offs and no more, one announced pause that ends by itself within seven and a half minutes, play goes on, and the knockout records when the lock goes                                                       |
| `break-and-a-direct-session-holds-the-clocks` | A direct `postgres` session, idle in its transaction, holds one table's save at 3:57 PM, and another holds every chair, table and clock ten seconds before the thaw of the 4:00 PM maintenance break starts | Production's own `fn_ca_writer_lock_sentinel` ends both sessions, the restart gate opens within 15 seconds of 4:00, every table deals again within 30 seconds of 4:05, no hand is recorded twice, one message at most |

Every case also asserts: noticed within 60 seconds, finishing order equal to the order the hands themselves give, every prize to the cent in the right wallet and no other wallet moved, chips in wallets, escrow and at the tables unchanged, never cancelled, the exact messages in Messenger and the bell, and nothing sent in the quarter of an hour after the finish.

## The Clock

`faster-clock.c` is preloaded into PostgreSQL and the engine, so both live in the same hour: 2:01 PM Chicago the next day, 54 minutes before the event's hourly break and clear of every other. The break case starts at 3:44 PM, and the engine calls that break itself. `stage.mjs` reads the processor time both have spent every ten milliseconds and lets the clock run 20 times as fast while they wait and three times as fast while they work. A watchdog that waits ten minutes waits its own ten minutes, in the program that ships, with no test value in it, and a slow machine makes the run longer, not different.

## Running It By Hand

On a Linux machine with Docker, gcc and Node 22:

```bash
npm ci --prefix server
bash scripts/ci/freeze-rehearsal/rehearse.sh <schema.dump> <out dir> --case knockout-blocked
```

Two more cases run by hand only: `break-and-the-row-unlocks-in-it` (the save waits into the break and can be written at 4:02) and `break-and-a-long-wait-before-it` (it waits from 3:52, so the engine has to let go before the 3:58 call).

`--engine <server dir>` right after the out dir plays another tree's engine, for example one with a fix undone.

## Reading A Failure

The last lines name each check that failed and what it saw. `<out>/<case>/timeline.log` has every event with its time, and `engine-<n>.log` is what each engine said. Exit 3 is COULD NOT TELL: the stage did not stand, and nothing was learnt about the engine.

## What It Does Not Prove

- Prometheus and Alertmanager themselves: the rules are evaluated by the pinned `promtool` over what `/metrics` said, and what fires is recorded the way World Hub's intake records it. The weekly drill (`alert-route-drill.md`) covers the route on production.
- The database stall watch's own HTTP read of the engine: the same page is handed to `fn_ca_table_stall_watch_ingest` every ten seconds.
- Two holders that no case covers, and that the sentinel leaves alone: a `pg_cron` job that holds rows (some allow themselves up to ten minutes), and a superuser session. Either one holding a clock the thaw moves keeps every table paused until it lets go. With a superuser's lock from 3:57 to 4:11 the break ended at 4:11:11, with every chip, place and prize right. In the 56 breaks from December 25 to January 1 the thaw never waited over a second for a row.
- What slowed the thaw of December 15 at 10:00 AM, and when the one 32.5 second thaw call since December 13 was made: unknown.
- The other cases hold their rows as the superuser on purpose. They stand for a fault that the platform cannot end.
- An owner-booked maintenance window: the engine lets a waiting save go three minutes before a scheduled break only.
- A field of a real evening's size (`tournament-load-check.md`), and anything a phone shows.
