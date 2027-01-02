# Alert 466041, PlayersRefusedDuringFreeze, 2026-12-31T01:01:51Z

Read from `client_error_events` and `engine_maintenance_thaws`. One player, no chips moved.

| time (UTC)  | what happened                                                                  |
| ----------- | ------------------------------------------------------------------------------ |
| 00:58:00    | break announced                                                                |
| 01:00:00    | freeze began                                                                   |
| 01:00:13.36 | cash buy-in refused, `PLATFORM_FROZEN`                                         |
| 01:00:13.37 | `Toast.error.shown`: "... Nothing Is Lost. Please Try Again In A Few Minutes." |
| 01:03:47.32 | same player refused again, same message                                        |
| 01:05:00    | entry reopened (`release_target_at`)                                           |

Before the fix `tests/a-frozen-table-purchase-names-the-reopening.law.test.ts` fails both cases; after it, both pass.
