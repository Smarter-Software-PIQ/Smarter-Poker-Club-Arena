# 2026-12-18: An engine outage is never muted by the clock (incident `51a9b18d`)

## What happened

The database asks the engine for its health every 15 seconds from outside the engine's host. On 2026-12-18 the first read failed at 04:50:53 Chicago. `EngineUnreachable` was recorded at 06:00:00, after 277 failures. It should have taken about 30 seconds.

## Why

`fn_ca_engine_quiet_reason` treated every instant from 04:00 to 06:00 Chicago as maintenance. Real maintenance is a five-minute break written to `engine_maintenance_break`, and the other seven daily cutovers are quiet on that record alone. `ca_engine_crash_events` shows what the clock clause muted by itself since the watch began, and all three were real:

| Stopped (Chicago)   | Down       |
| ------------------- | ---------- |
| 2026-12-11 04:40:59 | 163 s      |
| 2026-12-13 04:48:17 | 103 s      |
| 2026-12-18 04:50:53 | 5 h 27 min |

The law test pinned the clause as correct, which is why nothing questioned it.

## What changed

- Migration `20261218170101` removes the clause. A recorded break is the only quiet window.
- `ca_engine_crash_episode` lowered the host's own engine alerts to warning on the same clause. That branch is removed.
- Who is paged is unchanged: the owner hears only money.

Proved on PostgreSQL with production's exact function bodies (matching fingerprints): 04:51 and 05:59 were muted before and are not after; 04:00:19 and 04:07, inside the recorded break, are quiet both times. The install repeats that check for every minute from 04:10 to 05:59.

Pinned by `tests/an-engine-crash-reaches-the-owner-with-its-cause.law.test.ts`, which reads the newest definition and refuses any clock test in it.
