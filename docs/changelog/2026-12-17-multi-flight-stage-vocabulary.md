# Multi-Flight Step 1: The Stage Vocabulary And The Flight Membership

**What this adds.** The records multi-flight tournaments (several Day 1 flights
feeding one merge day) need, on the cold multi-day tables only, switched off
behind `tournament.multi_day.multi_flight` (readiness `planned`):

- the plan admits the multi-flight capability with its own rule version, only
  as a pair;
- a stage may be a flight (`kind = 'flight'`, day 1, label `1A`..`1Z`, unique
  and sealed); stage states `registering` and `cancelled`; four new transition
  kinds; a bag snapshot and an entitlement may target the merge day;
- `tournament_flight_memberships`: one row per flight entry, one per funding
  receipt, one live per player, forward-only, permanent;
- `tournament_stage_bags.membership_id` UNIQUE.

**Why the single-flight schema refused it.** `20260924043217` pinned
`kind = 'day'`, `day_no = stage_no`, `target_stage_no = source_stage_no + 1`
and `next_stage_no = stage_no + 1`: a flight's qualifiers skip the later flights
and land on the merge day, which none of those allowed.

**Order.** Installs over the original vocabulary or over #13526's (blocked and
unblocked are kept); #13526 must merge first because its preimage is exact.

**Hardening.** `tests/a-flight-entry-is-one-membership-one-bag-one-entitlement.law.test.ts`
pins the one-to-one rules; `scripts/ci/test-multi-flight-stages.py` (its own workflow, `.github/workflows/multi-flight-stages.yml`)
runs the whole single-flight chain to the end and then proves every rule on
real PostgreSQL, horses included. No hot table is touched; production holds no
row in any table this changes.
