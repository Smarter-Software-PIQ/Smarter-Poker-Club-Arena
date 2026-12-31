# One Tournament Is Frozen

Use this runbook for `TournamentRestartLoop`, `TournamentDatabaseLaneStarved`
and `TournamentBustsNotRecorded` (all critical) and
`TournamentDatabaseLaneStarvedDatabaseSilent` (warning) in the
`tournament-frozen` group of `infra/monitoring/tournament-rules.yml`. They
observe. None of them restarts, repairs or retries anything.

Each alert carries a `tournament_id` label. The owner page turns it into the
tournament's name and links to `/hub/club-arena/tournaments/<id>`.

## Why they exist

On 2026-12-30, 20:45 to 21:25 Chicago, the Nightly 35K (`8dc7e413`, 83 tables,
669 players) was handed to a successor generation by its own stall watchdog
about nine times in 40 minutes. Its database lane was throttled with over 200
calls parked while the database answered in about 100 ms, busted players
waited up to 25 minutes to be recorded out, and the event dealt 60 to 140
hands per five minutes against 545 to 586 before. Nothing paged for the loop.
A player told the owner after 15 minutes.

## What fired

| Alert                                         | Condition                                                                                                                                               | Series                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `TournamentRestartLoop`                       | 2 or more watchdog hand-offs or stall rebuilds of one tournament in 10 minutes                                                                          | `poker_tournament_watchdog_handoffs_10m{tournament_id}`       |
| `TournamentDatabaseLaneStarved`               | one tournament's lane below its full bound with calls parked for 180 seconds, while the engine has a measured transit floor (the database is answering) | `poker_event_db_bulkhead_lane_starved_seconds{tournament_id}` |
| `TournamentDatabaseLaneStarvedDatabaseSilent` | the same, with no transit floor (fewer than 50 answered calls in ten minutes)                                                                           | same                                                          |
| `TournamentBustsNotRecorded`                  | a busted player unrecorded for 240 seconds, held one more minute, counted across restarts and not counting breaks                                       | `poker_tournament_unrecorded_bust_seconds{tournament_id}`     |

`poker_tournament_unrecorded_bust_seconds` is published only while a manager
is reporting on the event: a minute with no manager withholds it, and a
committed finish ends it. A tournament that has completed can never carry it
(on 2026-12-31 three finished heads-up Sit & Gos did, and were paged as
frozen). If this alert names an event that reads COMPLETED, that is a defect in
`server/src/observability/tournamentFreezeSignals.ts`, not a frozen event.

The series exist only while a tournament is in trouble (the lane and bust
series start at 60 seconds). `poker_tournament_restart_loop_tournaments`,
`poker_tournament_unrecorded_bust_oldest_seconds`,
`poker_event_db_bulkhead_lane_starved_oldest_seconds` and
`poker_tournament_watchdog_handoffs_total{reason}` are always present.

A starved lane heals itself. When a lane has stood below its full bound with
calls parked for three seconds while its own calls come back fast on the
bulkhead's clock (32 answers inside one second, none slow or congested, no
slot cooling, no call out past two seconds), the bulkhead restores the full
bound, logs `[EventDbBulkhead] tournament <id> healed itself` and counts it in
`poker_event_db_bulkhead_self_heals_total`. A rising count means something is
labelling a fast database slow: find it, the heal only contains it.
`poker_event_db_bulkhead_disbelieved_slow_labels_total` counts 'slow' labels on
calls that were out for less than the slow mark. A lane starved past a minute
with neither counter moving is a database that is really slow or silent.

## First reads

1. The engine log for the tournament id. The hand-off lines say what was
   stuck: `GameServer.stalled_elimination_successor_drain_requested` (the bust
   stage, with the step it is in), `GameServer.stuck_tournament_successor_drain_requested`
   (a table with no dealer) and `GameServer.successor_drain_held_at_a_park_rebuilt`.
2. `/health` `eventDbBulkhead.events` for the tournament: `limit` below the
   full bound with `parked` high and `transitFloorMs` measured means the wait
   is in the engine's queue. Then read `docs/runbooks/event-db-bulkhead.md`.
3. `select * from public.fn_ca_bust_backlog_stalled(4);` lists the busted
   players the database still shows as playing.

## How often he is messaged

The limit is per tournament (20261231162055). Pages about one tournament are at
least 30 minutes apart, and after three in 24 hours they are six hours apart.
Another tournament pages at once, however many pages there were that day. A page
about a tournament that had already ended counts toward no limit. The same rule
covers `PokerSettlementBlocked` per stopped tournament, with his cash tables
counted as one game. Every page is one row in `smarter_private.ca_owner_pages`.

A tournament that is COMPLETED or CANCELLED, or that is still short of its
players with no hand dealt, is never paged as frozen.

## When it is over

Ten quiet minutes after the last alert about a tournament he was paged about
ends, he gets one bell and one Messenger message: how long it lasted, whether
the tournament finished and how many prizes were paid (20261231163639, a step
of the minute dispatcher). `all_clear_at` on `smarter_private.ca_owner_pages`
says when it was sent. A page still open there has an alert that is firing, or
one that has not been quiet for ten minutes. If the dispatcher raises an alert
for `ca-owner-all-clear-1m`, the send itself is failing.

## What they do not do during scheduled work

All three stand still during the scheduled :55 break: the rules carry the
`poker_maintenance_break_active` guard and the engine holds the bust clock
while a tournament is on a break or the platform is frozen. The series live in
the engine process, so an engine cutover starts them from nothing.

## How they reach the owner

Prometheus on engine-01 evaluates the rule, Alertmanager posts it to World
Hub's `/api/internal/alertmanager-page` (receiver `codex-inbox`, the
`component="tournament"` route), World Hub writes one row to
`public.operational_alert_events`, and the trigger
`zz_a_real_alert_reaches_the_owner` pages the owner's bell and Messenger when
`public.fn_ca_owner_page_kind` maps the alert name to a kind. That mapping is a
database migration (kind `tournament_frozen`), separate from this rule file.
