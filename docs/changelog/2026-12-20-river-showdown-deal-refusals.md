# A refused deal cannot replay a showdown

On December 19 the river showdown alert covered 13 of 41 tournament transitions over 250 ms. One source table moved a seat. Its next attempt ended without a start and the old completion clock ran again. The other twelve exceeded the budget without a move or bust. Database requests and continuation writes also slowed across the fleet. The logs do not attribute every delay to a single call.

- The dealer previously skipped presentation only on specific final checks. After permit cleanup, every attempt now reports whether its controller started. A refused attempt preserves the rest deadline, the prior cadence and the count of hands actually dealt. Cash and tournaments share this rule.
- The allocator checks table eligibility under lock. A separate parallel call repeated that work and its answer could be used for a different hand. The dealer uses the validated allocation once for its exact hand, within the existing freshness limit. A mismatch, invalidation or inline deal requires a fresh read. The database still checks every reservation.
- A table break winning the lock at reservation previously left the manager unwoken and the dealer asleep on the error backoff. An explicit source exclusion now notifies the existing break owner. Only an already fenced table without a permit can go directly to the pause gate.

The permit, tournament admission and break tests cover the real dealing loop, a stale roster, late pauses, lost cancellation replies, projection reuse and exclusion at reservation. The animation beats, alert budget and settlement barriers are unchanged.
