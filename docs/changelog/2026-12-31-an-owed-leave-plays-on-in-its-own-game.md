# An Owed Leave Plays On In Its Own Game (2026-12-31)

**What happened.** Owner rule, November 6: a player in profit cannot leave until ten hands are played. When that player is the last one at a table, the count is waived, because there is nobody left to play. Since November 14 the engine first asks `fn_owed_leave_plays_on_in_game` whether another table of the same game still deals. That function never existed in production. Every question failed, and the seat was let go as before. From November 16 to December 30 the system closed 845 sittings in profit with hands still owed while another table of the same game had players in.

**Why it broke.** The engine half merged first (#10823) and the database half waited in #10825 for a sealed engine. Nobody came back. The engine treats a missing function as "release the seat", so the only trace was one warning a minute in the engine log, and an allowlist entry told the check for missing functions to stay quiet.

**The fix.** The function is installed. It keeps the seat while the game's own planner can still move it to a table that deals, and the owed hands are played there. It never keeps a forced exit or a seat that owes nothing. The wait is bounded: ten minutes while every other table is full, thirty while a chair is open. Every answer is written to `ca_owed_leave_decisions`. No chips move. People and Horses get the same answer.

Since #10825 was written, every main table draws from the mains numbered after it (November 23). The destination rule now says the same, so a player on Main 3 is kept for Main 2.

**What stops it returning.** The allowlist entry is gone, so the build fails if the engine calls a function no migration defines. `scripts/qualify-owed-leave-plays-on.mjs` shows the fault first and then proves the rules on a real PostgreSQL in CI. `tests/an-owed-leave-alone-at-its-table-plays-on-in-its-game.law.test.ts` pins the bounds and that the engine asks before it waives.
