# The browser writes no player_stats row

**What was wrong.** A signed-in player could insert, change and delete their own rows in `player_stats`:
winnings, rake, hands. Leaderboard prizes are read from that table. `fn_snapshot_player_stats` copies it into
`leaderboard_capture_counters` at 00:05 UTC, and `fn_payout_leaderboard` pays from
`fn_leaderboard_complete_round_basis`, which reads those copies.

**Why.** The app added one to `hands_played` after each hand, so the browser role was given the whole table.

**Was it used.** No row says so. 1,337 captured player and club rows since October 10 and 1,461 live rows were
compared with the server's own daily record of winnings and hands on January 2. None was above it.
`total_losses` has no second source that was read, so it is not covered by that statement.

**Now.** Migration 20270102172146 takes INSERT, UPDATE and DELETE from `anon` and `authenticated`. Players still
read what they could read. The server's writers run as their owner or as the service role and are unaffected.
A page that is still open gets one refusal a hand, records it and does not send it again; the player sees nothing.

**Kept from coming back.** `tests/a-browser-cannot-write-its-own-player-stats.pg.law.test.ts`.
