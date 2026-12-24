# Evidence: satellite-held-by-refused-hand

Rows 463541, 463542, 463543 and their recoveries 463544, 463545, 463546; also
463535, 463536, 463537. Read-only, 2026-12-24 07:12Z to 07:18Z.

| Time (UTC)   | Source                             | What it says                                                                     |
| ------------ | ---------------------------------- | -------------------------------------------------------------------------------- |
| 07:05:01.297 | `smarter_private.f06_operations`   | break `2dc178ca` opened for source table `efab4f97`                              |
| 07:06:14     | `hand_history`                     | last hand of the event before the stop, at table `b3ea17ec`                      |
| 07:06:15     | `financial_alerts` 1bfbc09d        | qualifier boundary held, waiting for `efab4f97` hand 63300406, permit `8ecba7ab` |
| 07:14:00     | `smarter_private.f06_hand_permits` | no row for permit `8ecba7ab`; `efab4f97`'s newest permit is hand 63300059        |
| 07:15:05     | `engine_recovery_events` 4508a956  | `tournament_table_zombie:tournament_move_pause:permit=attempted`                 |
| 07:15:32     | `hand_history`                     | the event deals again                                                            |
| 07:16:22     | `operational_alert_events` 463544  | alert resolved                                                                   |

`engine_recovery_events` for 30 days holds that detail twice: this one and
`55e4752d` (table `fc378950`, 03:32:13Z the same day).

Inferred, not logged: the refusal's reason. `fn_f06_begin_hand` answers
`source_excluded` for a table with an open break, which this one had.

Not visible in the store: the refusal itself. The engine records
`prepared_hand_refused_and_redealt`, but the table's check constraint does not
list that event. #14212 carries the migration that adds it.

Test: before the fix, 5 of 6 cases fail on `ServerTableEngineBase.ts` from
`4d485e205`, with the permit left `attempted` as in production.
