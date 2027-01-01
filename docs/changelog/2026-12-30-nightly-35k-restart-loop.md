# The Nightly 35K Restart Loop (December 30, 2026)

All times America/Chicago. Tournament `8dc7e413-de2f-40fe-be2b-8e819e709e5a`, serving engine `2216a34965b8`.

## What Players Saw

From 20:46 to 21:25 the Nightly 35K (83 tables, 669 players left) froze table by table for up to ten minutes at a time. Table 8 (hulksgreenweenie) dealt no hand from 21:01 to 21:11. A "settlement" banner flashed after hands, the tournament clock sat at 0:00 on the 800/1,600 level, and nobody was knocked out for 40 minutes.

## What Happened

1. 20:42 to 20:45: a traffic burst filled the event's lane in the engine's event database bulkhead. The database itself answered in about 100 ms the whole night (gateway p95 under 250 ms).
2. A call that waited in that queue and was then answered promptly was timed from the moment it was queued. The bulkhead read that as a slow database and halved the event's bound, 16 down to 6. Every "bound lowered" line of the incident is labelled `(slow)`.
3. The lower bound parked more calls (over 200). Parked calls hit the 15 second deadline (`supabase_timeout`, 100 to 290 a minute) and were labelled slow in turn.
4. Busts could not be recorded for two minutes, so `GameServer.stalled_elimination_successor_drain_requested` handed the event to a successor generation. The successor reloads every table through the same lane, which refilled the queue. The watchdog fired again two to four minutes later: 20:46, 20:50, 20:53 (park-held rebuild), 20:57, 21:04, 21:08, 21:13, 21:22.
5. Consequences of the same loop: 49 busted players were never ranked (`fn_ca_absent_tournament_players`, 65,152.50 held in escrow), 26 to 39 hands waited on post-commit obligations (`settlementStatus: blocked`), and the level due at 21:08:51 was held because a table always had no dealer. A level the old generation reached at 21:16 was lost by its successor (`level_started_at persist failed`).
6. 21:25:37: the owner ordered a hard engine restart (`docker restart -t 30`, same sealed image). By 21:29 the event had recorded its backlog (669 to 580 players), moved to the 1,000/2,000 level, and settlement was clear.

## Why Nothing Stopped It

- The bulkhead could not tell its own queue from the database.
- The stalled-bust watchdog had a two-minute spacing and no budget, unlike the stuck-table watchdog (three hand-offs per table, ten-minute spacing).
- No alert watches for one event being handed on repeatedly. The owner heard from a player after 15 minutes.

## Fixes

- #15296: queue time is never reported as database time; the engine's own deadline is congestion only when the database held the call for two seconds; while an event's calls are queued the stalled-bust watchdog hands it on at most once per ten minutes. Law: `server/src/services/supabase/queueWaitIsNotDatabaseSlowness.law.test.ts`.
- Follow-up pull requests (same lane, opened the same night): the same class of defect in every other adaptive controller, a budget on every whole-event restart path with a durable blind level, and a critical alert for a tournament restart loop.

## The Restart

The restart cleared the jam; it did not remove the defect. Until a release carrying #15296 seals, the same burst can start the same loop.

## When The Restart Budget Is Spent (December 31, 2026)

Past three watchdog restarts in an hour an event with knockouts it cannot record no longer deals on. It takes one announced pause through its own break: every hand in the air is played out, the level clock stops, players see "Tournament Paused To Record Knockouts" with a three minute countdown, and the knockouts record while no table is writing. It resumes at the end of the countdown. If a knockout still cannot be recorded it stays paused with the clock stopped, a durable critical alert is raised once, the unrecorded-knockout alert keeps firing, and it resumes the moment one records, or seven and a half minutes after the announcement at the latest, so a knockout that can never record cannot hold the field. Code: `server/src/tournament/knockoutRecoveryPause.ts`. Law: `server/src/tournament/anEventOutOfRestartsTakesAnAnnouncedPause.law.test.ts`.
