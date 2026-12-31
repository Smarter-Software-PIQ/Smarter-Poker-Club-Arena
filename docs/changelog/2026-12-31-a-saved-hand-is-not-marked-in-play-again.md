# 2026-12-31 - a saved hand is not marked in play again

From 2026-12-30 20:07Z to 2026-12-31 15:02Z the database ended 14 calls as
deadlocks. Every one was between the same two: a tournament hand's save and a
hand's post-commit work.

**Cause.** The engine sends a save again when the first reply is late. The second
copy arrives after the hand is saved, but `f06_hand_dispatch_guard` still
rewrote the hand's "save is running" row, and the copy then waited for the
table row. The hand's post-commit work already held the table row and was
waiting to delete that same "save is running" row.

**Fix** (migration `20261231151408`). When the hand already has its row in
`hand_atomic_commits`, the guard returns before it touches that row. A hand that
is not saved yet, a fenced permit and a hand without a permit behave as before.

**Not changed.** `20261227033500` fixed another pair of locks between the same
two calls. `DatabaseDeadlocksElevated` fires above ten deadlocks in ten minutes,
so this rate never raised it.

Law: `tests/a-saved-hand-is-not-marked-in-play-again.law.test.ts`.
