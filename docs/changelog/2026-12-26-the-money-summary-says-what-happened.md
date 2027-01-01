# The money summary says what happened, and a cold boot invents no zeroes

**Owner order, December 25, 2026:** "TELL ME WHAT THE ISSUE IS, WHAT TABLE OR TOURNAMENT IS EFFECTED IN THE MESSAGE."

## The money summary

**Before:** "ServerTableEngine.authoritative_hand_semantic_refusal (money integrity) (...), first seen Dec 24 7:36 PM, recovered. Agents hold every handoff and are working them."

**Now:** "A hand could not be saved, so none of its chips moved (table NLH 1/2 Classic, Midway Union, hand 63349800). First seen Dec 24 7:36 PM. It has cleared."

**Why it broke.** The line printed the incident title and alert name, and the title is the alert name. The sentence, table, hand and player were already on record and nothing read them. The closing line was a constant that claimed agents were working whether or not one was.

**The fix.** `ca_owner_money_incident_line` reads that record. The state is real: cleared, claimed by an agent, or claimed by nobody. If the details cannot be read, the line falls back to the alert's own words. When it is sent, to whom and how often are unchanged. It lists six incidents instead of twelve, so whole lines fit in one message.

**What stops a regression.** `theMoneySummarySaysWhatHappened.pg.test.ts` replays December 25 through the old and new functions on PostgreSQL, and `the-owner-hears-only-money.law.test.ts` pins the line and forbids the constant claim.

## Cold-boot zeroes

**Why it broke.** Until their first read, the Horse fleet and Spin collectors printed 0 for every count, so each engine cutover reported "nothing is stuck" from collectors that had read nothing.

**The fix.** No sample is printed until a read succeeds. The staleness gauge still is, and `SpinMetricsStale` and the fleet's stale rule read it. First written in #14489.
