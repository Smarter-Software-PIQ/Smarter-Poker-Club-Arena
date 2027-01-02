# tests/a-browser-cannot-write-its-own-player-stats.pg.law.test.ts

Leaderboard prizes are read from copies of `player_stats`, and until 2027-01-02 a signed-in player held
INSERT, UPDATE and DELETE on their own rows there. Migration 20270102172146 takes the write from `anon`
and `authenticated`. The law installs it on real PostgreSQL over the grants and policies production held,
acts as an ordinary signed-in player and as a visitor, checks that the player can still read their row and
that the server's writers still work, and refuses any later migration that gives a browser role the write back.

It also refuses any source file in `src` that writes `player_stats`, and runs migration 20270102175215, which drops the
row policy that allowed the write: the read stays, and a grant given back by mistake changes no row.
