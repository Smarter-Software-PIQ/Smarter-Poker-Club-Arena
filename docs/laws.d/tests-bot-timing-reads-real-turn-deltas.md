# tests/bot-timing-reads-real-turn-deltas.law.test.ts

The bot-timing detector measures each voluntary player decision's latency from the immediately preceding event on the same street in `hand_history.actions` (never partitioning `lag` by `user_id` across other seats' turns or forced posts), evaluates horses and humans alike, always returns a scan receipt with `hands_scanned` and `decisions_sampled`, refuses a blind scan where playable hands yield zero sampled decisions, and exposes `EXECUTE` to `service_role` only.
