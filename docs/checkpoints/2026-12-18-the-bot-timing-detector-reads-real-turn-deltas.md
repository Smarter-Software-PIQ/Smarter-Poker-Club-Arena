# 2026-12-18: The bot-timing detector reads real turn deltas and never fails silently

## Why and how it broke

`public.detect_bot_timing_v1` (introduced in `20261216225331_wave2_anticheat_rpcs_stat_index_spills_crons_overlay.sql` alongside `detect_chip_dump_v1`) had two defects that left `/cron/anti-cheat-bot-timing` completely blind to bots while reporting `ok: true`:

1. **Wrong window partition (`PARTITION BY x.user_id` inside one hand):**
   Inside each hand's `LATERAL` subquery, `detect_bot_timing_v1` computed `x.ts - lag(x.ts) OVER (PARTITION BY x.user_id ORDER BY x.ts)`.
   - On every hand where a player acted once (preflop fold or uncalled raise — the majority of hands), `lag` was `NULL` and 100% of those decisions were dropped.
   - On hands where a player acted more than once (or posted a forced blind/ante and later acted), `x.ts - lag(x.ts)` measured the elapsed wall-clock time across **all other seats' turns and street dealing pauses**, not the player's own turn reaction latency. Even a deterministic `240 ms` bot had `stddev_pop > 5,000 ms` whenever opponents had normal human/horse thinking variance.
   - Forced posts (`origin: 'forced'`, `sb`, `bb`, `ante`) and uncalled bet returns (`action: 'return'`, `historyEvent: 'uncalled_bet_returned'`) were also treated as player decisions.
2. **Silent zero-row return (`hands_scanned: 0` on green runs):**
   Because `HAVING count(*) >= 50 AND stddev_pop < 150` filtered the returned `TABLE`, any scan with zero flagged accounts returned `0` rows, causing `anti-cheat-bot-timing.ts` (`Number(rpcRows[0]?.hands_scanned ?? 0)`) to report `hands_scanned: 0` — indistinguishable from a broken schema or missing `timestamp` key.

## Authoritative source fix

Migration `20261219033019_bot_timing_detector_reads_real_turn_deltas.sql`:

- `public.detect_bot_timing_v2(p_since, p_until, p_max_hands)` walks each hand's chronological `actions` array `WITH ORDINALITY` and computes `ts - prev_ts` from the immediately preceding event on the **same street** (`stage = prev_stage`), excluding forced posts, uncalled returns, muck/show events, and street-deal boundaries.
- Always returns a JSONB scan receipt (`hands_scanned`, `playable_hands`, `decisions_sampled`, `users_evaluated`, `suspects`).
- Refuses loudly (`ERRCODE = '55000'`, `'bot-timing scan is blind'`) if `playable_hands >= 5` and `decisions_sampled = 0`.
- Evaluates horses and humans identically (`CLAUDE.md 10.5`), attaching `is_horse` as data on suspect rows, and writes zero database rows.
- `public.detect_bot_timing_v1` keeps its signature for compatibility and answers from `v2`, emitting a summary row (`user_id = NULL, hands_scanned`) when `suspects` is empty.

## Production measurement & regression hardening

- Measured read-only on production (2026-12-18, 15,000 hands, 140,527 voluntary turn decisions, 138 accounts with 200+ decisions): `~1.2 s` execution, minimum `std_ms = 1,008.73 ms`, 5th percentile `1,515.62 ms`, median `2,859.25 ms` (0 false positives below the `150 ms` threshold).
- Hardened by `tests/bot-timing-reads-real-turn-deltas.law.test.ts` on real scratch PostgreSQL 17: installs the retired `detect_bot_timing_v1` body first and proves it is blind to 220 hands of a `240 ± 10 ms` bot seated against jittered opponents, then applies `20261219033019` and proves both `v2` and `v1` catch the bot, leave normal jittered humans/horses unflagged, report `hands_scanned` on clean runs, refuse blind scans when timestamps disappear, and restrict `EXECUTE` to `service_role` only.
