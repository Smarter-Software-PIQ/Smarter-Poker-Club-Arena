# Deadlocks between a hand's save and its post-commit work

Read from the production database log and `pg_proc` on 2026-12-31. No write was made.

- 14 `deadlock detected` errors, 2026-12-30 20:07:21Z to 2026-12-31 15:02:02Z (window searched: 2026-12-30 15:30Z to 2026-12-31 15:20Z). All 14 name both `fn_ca_commit_hand_submission` and `fn_ca_hand_post_commit_with_f06_receipt`.
- 10 ended the save, while it was taking its `tables` row (`fn_ca_commit_hand_settlement_exact_before_obligations`).
- 4 ended the post-commit work, on `DELETE FROM smarter_private.f06_hand_dispatch` in `f06_accept_hand`.
- Those two statements are the two ends of the cycle. `f06_hand_dispatch` has one row per hand permit, so both sides are working on the same hand.
- The save reaches `f06_hand_dispatch_guard` before its table row; the post-commit work takes the table row first (`fn_ca_f06_share_table_lane`) and the dispatch row last.

Inferred, not read: that the second save is the engine's repeat of a late one. The log does not say why a save was sent twice.

Found while investigating row 466612 (`DatabaseRepliesLate`, 15:01:44Z). It is not the cause of that row: the deadlock at 15:02:02Z came after the alert started.

## Test

`tests/a-saved-hand-is-not-marked-in-play-again.law.test.ts` runs both sides in two PostgreSQL sessions. The guard without the new line deadlocks; with it both finish.
