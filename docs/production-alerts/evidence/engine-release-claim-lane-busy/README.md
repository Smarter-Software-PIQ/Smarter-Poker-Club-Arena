# Evidence: engine-release-claim-lane-busy (row 463531)

Read on 2026-12-24 between 07:05Z and 07:15Z. Read-only.

| Time (UTC) | Source                      | What it says                                                                                           |
| ---------- | --------------------------- | ------------------------------------------------------------------------------------------------------ |
| 07:00:37   | release run 51527933937     | candidate `5bcc0d6b9` launched                                                                         |
| 07:00:39   | `engine_lifecycle_logs` 290 | boot                                                                                                   |
| 07:01:38.9 | API log                     | `POST /rest/v1/rpc/fn_claim_engine_maintenance_break` answered 500 in 353 ms                           |
| 07:01:39.2 | Postgres log                | `maintenance writer lane lock_not_available`                                                           |
| 07:01:39.5 | `engine_lifecycle_logs` 291 | fatal, same message, stack `store.claim` < `claimPersistedState` < `restoreFromStore` < `performStart` |
| 07:01:45.8 | `engine_lifecycle_logs` 292 | `shutdown_failed`, cause: leader startup                                                               |
| 07:01:52.0 | `engine_lifecycle_logs` 293 | sealed `7bb671c9b` boots                                                                               |
| 07:05      | `hand_history`              | hands resume (48 that minute, 93 the next)                                                             |

The Postgres log from 2026-12-23T07:20Z to 2026-12-24T07:15Z holds two more of
the same refusal, both at an announcement: 18:58:00.479Z and 06:58:00.511Z.

Not established: which transaction held the lane at 07:01:39Z.

Test: 5 of 5 cases of the law fail on `MaintenanceBreak.ts` from `4d485e205`
and pass with the fix.
