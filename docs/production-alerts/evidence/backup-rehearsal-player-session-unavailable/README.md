# backup-rehearsal-player-session-unavailable (2026-12-23)

Rows in `operational_alert_events`: 462877 to 462879, 463026 to 463028, 463059 to 463061.

| run         | build      | direction                | refused (UTC)                                                  |
| ----------- | ---------- | ------------------------ | -------------------------------------------------------------- |
| 51201000526 | `e75717e9` | rollback                 | December 22, 23:52:08                                          |
| 51226153996 | `bd65fba9` | rollback, second attempt | 02:38:15, 80 s after its engine container started              |
| 51238828447 | `7a81ed45` | rollback                 | about 04:06                                                    |
| 51245875925 | `2cf41eff` | forward                  | 04:52:23, 50 s after the rollback rehearsal passed at 04:51:33 |

- Run 51245875925 then certified `7a81ed45`, refused 90 minutes earlier, both ways (05:36:25).
- `server/standby/player-reconnect.test.mjs`, "a first snapshot without the seat is asked for again": fails with the old
  `player-reconnect.mjs` ("the player was not at the seat on the predecessor (0 of 1 snapshots)"), passes with the new one.
- Six related law files: 503 of 503 tests pass locally. The rehearsal itself runs only on the Backup host and was not run.
