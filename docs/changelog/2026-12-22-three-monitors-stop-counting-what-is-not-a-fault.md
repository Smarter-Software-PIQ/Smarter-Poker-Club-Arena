# Three monitors stop counting what is not a fault

Three production alerts fired while the platform was doing what it is meant to do.

| alert                                                         | what it counted                                                                          | the line that was wrong                                                     |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ReliabilityControllerOutboxStuck` (critical, 462625)         | notification 1366, held for the next daily money summary                                 | `fn_reliability_controller_health` counted every `queued` row               |
| `MttStartedLate` (462661), daily at 19:11 UTC, 12-17 to 12-22 | the 19:00 "Daily 25 Chip Freezeout" events, 0 entrants, cancelled by the engine at 19:30 | `fn_tournament_launch_lateness_metrics` never asked whether anybody entered |
| `lightning_alerts` person_experience (462659)                 | one 410 s wait that spanned the 19:00 UTC break (5.6 s without it)                       | `fn_cash_lightning_experience_rollup` counted our own break                 |

Migration `20261223001325` changes those lines. No threshold, window or alert rule moved. Still counted: a
notification that failed an attempt or that a summary should have carried; an event with one entrant from the same
bar as before; an empty event whose 30 minute cancel is overdue; a wait outside a break, and any stop over 12 minutes.

`waited_ms` is stored as before, so the evening report and the lobby reading are unchanged by this and still include
a break in a wait.

Proof: `scripts/ci/test-three-monitors-postgres.py` installs the production bodies, shows all three false alarms, runs
the migration and checks 19 named cases. Law:
`tests/a-monitor-does-not-count-the-platform-working-as-designed.law.test.ts`.
