# Recovery notices arrived as new work

Read-only counts from `operational_alert_events` on production, 2026-12-31 17:18Z. A recovery here is a `resolved` row whose `payload.resolves` is a string.

| recoveries that name an alert                                    | count |
| ---------------------------------------------------------------- | ----- |
| since December 1                                                 | 191   |
| of those, the named alert is an earlier row from the same source | 188   |
| since December 24                                                | 71    |
| of those, closed by hand with the rule `receipt_names_its_alert` | 46    |
| from `club-arena.pipeline.slow` since December 24                | 18    |
| of those, closed by hand                                         | 15    |

Incident intake (`smarter_private.reliability_ingest_alert`) skips only rows in state `test` or with severity `canary`, so an `informational` recovery still reaches it.
