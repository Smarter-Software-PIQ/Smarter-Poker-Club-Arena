# A blind raise published every seated player

Alert rows: 462837 (`DatabaseRepliesLost`, 2026-12-23 02:02 UTC) and 462838 (`EventDbBulkheadSaturated`, 02:03).
Same cause, earlier: 462594 and 462598 (2026-12-22 15:28 and 15:29).

## Production logs (read 2026-12-23, 02:13 to 02:16 UTC)

- 02:01:42: twelve `fn_f06_retain_hand_continuation` calls start waiting for one event's settlement lane.
- 02:01:49.442: `fn_publish_tournament_blind_level` is cancelled at its statement timeout. Its context is `UPDATE public.tables SET small_blind=...` -> `fn_publish_member_record_context` -> `fn_publish_member_record_user` -> `fn_publish_owner_wallet_snapshot`.
- 02:01:49.44: the twelve get the lane after 7.6 to 8.0 s. By 02:01:50.05 all twelve are cancelled at their own timeout.
- 2026-12-22 15:28:15, :26, :35 and :45: the same call is cancelled in the same trigger, four times in a row.
- `fn_publish_tournament_blind_level` over 24 h: median about 0.2 to 0.4 s, hourly worst case 4 to 8 s in most busy hours.
- The largest running event at 02:15 had 802 seated players on 90 tables.

## Measurement

PostgreSQL 16, 802 players on 90 tables, three clubs each, production's publishing functions (six of the seven match production's md5; `fn_publish_member_record_topic` came from its migration and differs).

| Raise on               | Before          | After             |
| ---------------------- | --------------- | ----------------- |
| 90 tables, 802 players | 5.6 s and 5.4 s | 2.1 ms and 2.0 ms |
| about 400 players      | 1.37 s          |                   |
| about 200 players      | 0.39 s          |                   |

## Not shown

That this explains any other `DatabaseRepliesLost` episode. At 01:24 on 2026-12-22 and 01:05 on 2026-12-23 no blind raise was cancelled.
