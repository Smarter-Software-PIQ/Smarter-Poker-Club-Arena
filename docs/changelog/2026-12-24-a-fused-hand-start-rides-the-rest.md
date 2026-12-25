# A fused hand start rides the rest

On `f332194e7`, sealed at 16:04 Chicago on December 24, a tournament hand started a median 96 ms after its pause ended (1 ms on `60dd4f51`), and 9 of 89 hands in the first window were past the 250 ms budget.

**Cause.** Phase 7 joined the begin and both opening saves of a hand into one database call. The deal normally ends its rest 900 ms early so that call is answered under the rest. Phase 7 excluded a fused hand from that, so its call left only after the rest and every hand waited for the round trip.

**Fix.** A fused hand stops short like any other. Its last look runs at the same point as an unfused hand's, the start is still held until the exact end of the rest, and a refused save redeals inside the same rest.

**Why nothing caught it.** `noUnintendedDelayBetweenHands.law.test.ts` measures this path with a permit that is never fused. `aFusedHandStartRidesTheRest.law.test.ts` measures it with the real save and a fused permit; both of its cases fail on the old rule.
