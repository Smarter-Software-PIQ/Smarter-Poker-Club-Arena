# hud-reads-expire-in-our-own-queue (alert row 466430)

All readings are from production, read-only, 2026-12-31.

| 07:05Z minute, release `8e283ab2` | Source | Value |
|---|---|---|
| loads given up at two seconds | `horse_brain_flush_receipts`, `opponent_hud_load_timeout`, batch 07:06:02Z | 153 |
| loads that failed for another reason | same, `opponent_hud_load_failed` | 0 |
| `fn_opponent_hud_profiles_read` requests at the gateway | Supabase `edge_logs` | 213, all 200 |
| mean / slowest gateway time | same | 232 ms / 615 ms |
| most reads in one second | same | 32 at 265 ms mean |

No answered read came near two seconds, so the time was spent before the request left the engine.

The 04:05Z cutover the same day (`5c6dd714`): 599 given up; 359 requests at the gateway in that minute, 358 of them 200 (slowest 512 ms) and one 502.

`opponent_hud_load_timeout` per day (`horse_brain_telemetry`): 0 to 3 from December 22 to 28, then 1,250 (29th), 806 (30th) and 6,687 (31st, to 07:10Z). Of the 31st, 5,927 fall in the ten minutes from 03:25Z, during the Nightly 35K incident. That burst was not separately investigated.

Statement time in the database: mean 14 ms over 65,732 calls since December 13 (`pg_stat_statements`).

Before the fix, the law test's burst case fails with `expected 172 to be +0`.
