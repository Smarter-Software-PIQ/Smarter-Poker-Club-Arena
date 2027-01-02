# The server counts the hands

**What changed.** After each hand the app read its own `player_stats` row, added one and wrote it back. The server
already counts every hand it deals. The app now reads the count and writes nothing.

**What a player sees.** Hand achievements read the larger of `hands_played` and `hands_dealt` in each club, so an
achievement no longer waits for the hourly refresh. Three places still read `hands_played` alone: the first hand on the
rewards card, an owner's "played" count for new members, and the review invitation at 100 hands. Those follow the
server's own count, which moves with the first raked hand or at the hourly refresh, whichever comes first.

**Also.** Migration 20270102175215 drops the row policy `player_stats_self` in the 04:00 break. Players keep the read
of their own rows through `agent_member_boundary`.

**Kept from coming back.** `tests/a-browser-cannot-write-its-own-player-stats.pg.law.test.ts` (no source file writes
the table), `tests/wave5a-client-hand-rest-and-reconnect.law.test.ts` and the two unit tests beside it.
