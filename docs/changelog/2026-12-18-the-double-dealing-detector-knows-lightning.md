# The double-dealing detector knows Lightning (2026-12-18)

`fn_detect_double_dealing` reports overlapping hands on one table. Lightning deals many hands at once under one host table id, so from 15:54 Chicago it returned thousands of false pairs and World Hub's `spin-sweep` failed every run, which would have hidden a real double deal.

**Why it broke.** The check was written in August, before Lightning, and nothing tied its premise ("one table, one hand at a time") to the feature that ended it.

**Now.** A hand with a settled `lightning_hand` row is Lightning. Overlap is reported for two ordinary hands, for an ordinary hand over a Lightning hand, and for two hands of one Lightning instance. Separate instances are play. The busiest table is no longer compared with itself: 0.35 s for the job's two hour window.

**Proof.** `tests/unit/doubleDealingDetectorKnowsLightning.pg.test.ts` runs the old and the new body on PostgreSQL with each known-bad case. The migration refuses to install if any returned pair is two separate Lightning instances.
