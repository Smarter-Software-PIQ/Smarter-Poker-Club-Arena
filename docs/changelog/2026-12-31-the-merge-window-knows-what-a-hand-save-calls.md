# The Merge Window Knows What A Hand Save Calls

**What happened.** Three verdicts of the merge window check were wrong on December 31.

- #15460 rewrites `f06_hand_dispatch_guard`, which runs inside every hand save. It was let through.
- #15295 changes a test club's cleanup and one rule of a check. It was held.
- #15392 changes how a stall alert is read. It was held for the word `engine_ms`.

**Why.** The list of what the engine uses was read from `server/src` alone, and only another database
function calls the guard. The other two only move text into a function that is no part of the engine. The
check read that text as if the migration ran it: a search of `pg_proc` in one, a quoted key that begins
with `engine_` in the other.

**Now.** `scripts/ci/hand-save-functions.json` holds the 37 functions a hand save runs, read from
production's catalog. The text a block puts into a function it rewrites is not judged as a command, as the
body of a `CREATE FUNCTION` never was. It still is when it holds a command of its own, or when the block
executes anything but a rewritten definition. A quoted word is release machinery only when the database
has an object of that name.

**Replayed** on the last 200 migrations: no verdict changes. On the last 800, six that waited would not
have: an item of the shop, the daily rewards, two owner pages, the install watch and a funding report. None
that went through would have waited.

**Not followed.** Promotions, rewards, VIP, referrals, messages and alerts, which never wait (owner,
December 22 and 28), and what a trigger's own function calls: that reaches 377 more names, accounting included.

**What stops it coming back.** `tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts` holds the
three cases, the ways around them, and any later migration that makes a hand save call a new function.
