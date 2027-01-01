# A lost hand save is asked again (December 26, 2026)

**What happened.** On December 25 the gateway between the engine and the database held replies from 9:49:50 to 9:50:15 PM CST while the database stayed healthy. Per-hand delay records from that engine session name what each late hand waited on: the save of its own hand (6 tournament hands, 41.5 s over in total, the largest single database wait), the post-commit step, the roster read and the operator floor. Two cash tables waited 17.0 s on `fn_nit_status` and 13.5 s on their hand number. The night before, the hand save was again the largest (10 tournament hands, 20.2 s).

**Why it was still there.** The ask-again rule of December 25 named the post-commit step and every read under a tournament's authority. It left the hand save out as a write, although its caller already sends the identical save again after the full 15 s deadline. And a cash table's own loop never said that a table was waiting, so the cash reads named in #14535 were never asked again in production.

**The fix.**

- `fn_ca_retain_hand_submission` and `fn_ca_commit_hand_submission` are asked again at 1.0 s and 2.5 s. Both take one exclusive transaction lock on the table and hand number before anything else, so copies run one after the other and the second is answered from the first one's record.
- Only "saved" ends that wait. These doors also refuse inside an HTTP 200, and copies that cross can refuse each other, so a refusal waits for every open copy. If a copy's outcome is unknown, so is the save's, and the caller sends it again.
- The dealing loop runs as `runAsATablesOwnLoop`, so every read it makes is one its table waits on. No call site has to be named.
- `fn_next_hand_number` is asked again. A second answer only skips a number, as its caller's own three attempts already did.

**What keeps it fixed.** `server/src/services/supabase/aLateReplyIsAskedForAgain.law.test.ts` runs the engine's real database client over a transport that loses replies, covers crossing copies and refusals, pins that the dealing loop starts as a waiting table, and fails if a migration moves the per-hand lock.
