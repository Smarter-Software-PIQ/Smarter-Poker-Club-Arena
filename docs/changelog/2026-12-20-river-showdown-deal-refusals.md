# A refused deal cannot replay a showdown

On December 19 the river showdown alert covered 13 of 41 tournament transitions over 250 ms. One source table moved a seat. Its next attempt ended without a start and the old completion clock ran again. The other twelve exceeded the budget without a move or bust. Database requests and continuation writes also slowed across the fleet. The logs do not attribute every delay to a single call.

- The dealer previously skipped presentation only on specific final checks. After permit cleanup, every attempt now reports whether its controller started. A refused attempt preserves the rest deadline, the prior cadence and the count of hands actually dealt. Cash and tournaments share this rule.
- The allocator checks table eligibility under lock. A separate parallel call repeated that work and its answer could be used for a different hand. The dealer uses the validated allocation once for its exact hand, within the existing freshness limit. A mismatch, invalidation or inline deal requires a fresh read. The database still checks every reservation.
- A table break winning the lock at reservation previously left the manager unwoken and the dealer asleep on the error backoff. An explicit source exclusion now notifies the existing break owner. Only an already fenced table without a permit can go directly to the pause gate.

The permit, tournament admission and break tests cover the real dealing loop, a stale roster, late pauses, lost cancellation replies, projection reuse and exclusion at reservation. The animation beats, alert budget and settlement barriers are unchanged.

## Related paths checked on the shared dealer

- A move before reservation could skip cleanup of the overlapping blind read. Each preparation now owns its read. Tests replace fulfilled, failed and pending reads across a level change, including a late reply after the next level was applied.
- Retention copied the accounting fields before dispatch and replaced them after dispatch. Only the second copy was used. The queued path now captures them once. The sequence-zero snapshot remains complete. Tests check both retained batches, time banks and detached fields.
- The opening draw, blind positions, orbit refill, away charges, entry posts and kill schedule advanced during preparation. A canceled Spin could lose its opening draw and a heads-up Sit & Go could reverse the blinds. The exact controller now commits those changes on hand start. Recovery records the pending orbit and small blind position, including a dead blind. Older snapshots keep their existing refill. Tests cover cancellation, resumption, a late entry request and a failed preparation.
- The cash bomb scheduler also advanced before the controller started. A prepared copy, its separate button and the persistence write now advance together on start. A confirmed manual claim stays with that dealer through a canceled attempt. A failed or unknown claim grants nothing. This does not change the database claim protocol or provide recovery of a manual claim across process loss.
- Cash rebuy pauses used one affordability answer for the table and discarded early declines when waiting began. Now only seats that may rebuy hold the table. An answer can finish a pending read without shortening another player's window. The pre-deal sweep still owns paid receipts. Tests include the five-second mixed-bust case, unreadable balances, duplicate declines, failed releases and late ledger replies.
- Removing the accidental presentation delay exposed immediate retries when Diamond pricing failed. An unreadable price still deals nothing. The dealer releases the seat lock before using the existing initial error interval.

No alert threshold, intentional animation, tournament break, settlement, payout or admission requirement changed. The measurements above are from the predecessor. The timing tests isolate these mechanisms and cannot establish the fleet's latency after release.

The moved-seat check also exposed that a local entry marker could overrule a transfer. The transferred seat now excludes the live entry post at billing and clears the marker on actual admission. The separate obligation to pay blinds missed while sitting out is preserved.
