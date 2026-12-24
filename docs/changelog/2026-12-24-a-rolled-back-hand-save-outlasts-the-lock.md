# A hand save the database rolled back outlasts the lock that refused it

**What players saw.** On December 23 at 10:13 PM Central (2026-12-24 04:13 UTC) the 100 Chip Mystery Bounty stopped
dealing at every table for about a minute.

**Cause, read from the database log.** A one-off payment script held a club row `FOR UPDATE` for seven seconds. Every
hand save takes `FOR KEY SHARE` on its club, so saves in that club deadlocked. The engine retried a confirmed rollback
twice (250 ms, then 1 s) and gave up after about four seconds. Tables `255c9459` (hand 63287727) and `45f4f3de` (hand 63287724) were killed with `authoritative_hand_commit_not_proved`. An unproved hand can only be settled by a new
tournament generation, so every other table in the event was parked and rebuilt.

The script's side was fixed separately (the file now takes `FOR NO KEY UPDATE`, and
`check-migration-hot-row-locks.mjs` refuses the old form on `clubs`). This is the engine's side.

**Fix.** `insertHandHistoryRow` keeps asking for 20.25 to about 30 seconds, longer than
`fn_ca_writer_lock_sentinel` needs to end a blocking session (15 seconds old, looked for every 5). Waits after the
first are stretched at random by up to half, so tables that lost to the same lock do not come back together.

**What did not change.** Only the canonical `atomic_hand_rolled_back` envelope with 40001, 40P01 or 55P03 is retried.
It proves nothing was written, every attempt is the same captured request, and lease authority is asserted before each
one. Any other refusal is still final on the first answer. The 13-attempt ceiling still applies.

**Pinned by** `server/src/services/supabase/handHistory.test.ts` ("a hand that keeps losing to one held lock is saved
once the lock lets go"), which fails on the old two waits.
