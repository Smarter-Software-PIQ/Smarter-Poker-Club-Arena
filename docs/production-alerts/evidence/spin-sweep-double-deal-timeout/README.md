# spin-sweep-double-deal-timeout (2026-12-23)

Closes, once live and proven through an evening peak: `operational_alert_events` 462443 and 462491 (the open twins of
alerts 462438 and 462485).

`fn_detect_double_dealing(120)` was canceled at 8 s in 8 of 95 calls (2026-12-22 03:10 to 2026-12-23 03:10 UTC, gateway log).

Production `EXPLAIN (ANALYZE, BUFFERS)`, 2026-12-23, the read of the 120 minute window:

| read                                                             | hands  | time     | pages from disk |
| ---------------------------------------------------------------- | ------ | -------- | --------------- |
| as installed: one lookup by `hand_history_id` per hand           | 17,583 | 5,920 ms | 5,075           |
| this migration: Lightning hands by `formed_at`, joined in memory | 17,658 | 230 ms   | 692             |

The second ran minutes after the first, so part of the gap is a warmer cache. The lookups themselves fall from one
per hand to none (native proof: 20,000 to 0).

Margin: over 25,064 Lightning hands in 30 hours the history row was written at most 3 min 32 s after the hand formed.
