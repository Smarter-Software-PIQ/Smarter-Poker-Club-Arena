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

## An Event On A Knockout Recovery Pause

`poker_tournament_knockout_recovery_pause_open{tournament_id, phase}` is 1 while an event is on the announced pause it takes once its restart budget is spent (`server/src/tournament/knockoutRecoveryPause.ts`). `announced` and `counting` need nothing: the field is parking or the three minute countdown is running. `held` means the countdown ended and a knockout still cannot be recorded: the event stays on its break with the level clock stopped and a durable critical alert `GameServer.knockout_recovery_pause_did_not_cure` is raised once (and written to the engine log). It resumes by itself the moment the bust stage records, and no later than seven and a half minutes after the pause was announced (`KNOCKOUT_RECOVERY_LIMIT_MS`): then it deals on with the knockout still unrecorded, `poker_tournament_knockout_recovery_ended_total{outcome="released_uncured"}` counts it, and it takes no second pause within the hour. The limit is below `GameServer.MAX_HEALTHY_PAUSE_MS`, past which the zombie sweep rebuilds a parked table. A pause still open past that limit means the break could not be released: read the engine log for `TournamentManagerBase.resumeFromBreak_persist`. Read `public.fn_ca_bust_backlog_stalled(4)` and the engine log for the tournament id to find what the bust stage is waiting on.
