# Phase 7 paths that never ran in production

An item-by-item check of Phase 7 (#14226, #14216) against production found three faults of one kind: the code was on main, its law was green, and it did nothing.

1. **The weekly payout wake was silent from 2026-12-24.** Phase 7 added `ca_operator_floor_hold` and `ca_engine_operator_commands` to the weekly payout channel. Neither table is in the `supabase_realtime` publication, and Realtime admits the bindings of one channel together, so all three were refused while the channel reported SUBSCRIBED. Production held no `weekly_accounting_payout_pauses` subscription for the engine. The channel listens to its own table again. An engine channel that Realtime refuses is now reported.
2. **The tournament time-bank cache was never read.** Its guard asked whether `fetchTimeBankExtras` was the instance's own property, to detect a test. Every production dealer is bound to its data authority, which makes every method its own. The question is gone. A cached answer is read again after ten minutes, so a purchase or a use at another table is not missed.
3. **The 30 second operator floor answer was never used, for the same reason, and is withdrawn.** The push meant to cancel it could not fire (fault 1), so switching it on would have let a hand start under a hold for up to 30 seconds. The floor is read before every hand, under the rest, as production has done throughout.

What stops it: the time-bank law runs on a bound dealer; a law refuses a new own-property test check in engine or tournament code; `check-realtime-publication.mjs` reads `server/src` as well as `src`.
