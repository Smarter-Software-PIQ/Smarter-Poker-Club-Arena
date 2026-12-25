# The rehearsal waits for a hand it can watch

Three Backup rehearsals on December 23 (19:36, 19:49 and 22:50 UTC) refused builds as `player_session_unavailable`
within ten seconds of a clean rollback. Each logged `no seated player at a dealing table (attempt 1)`.

The rehearsal first waits for one new hand at any table. It then picks a player at an ordinary table that dealt in the
last five minutes, and asked for one only once. Since #14115 that pick leaves out halted Lightning host tables, whose
hands still satisfy the first wait. Right after a rollback the pick could therefore come back empty on a healthy build.

It now asks again for up to two minutes. A copy that cannot be read still ends the trial at once, and a build that
never deals at an ordinary table is still refused.
