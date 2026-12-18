# Multi-Flight Step 4: Flight Start, Flight Bag And The Merge

**What this adds** (`20261217172635`, switched off behind `tournament.multi_day.multi_flight`):
`fn_begin_flight_end`, `fn_bag_flight`, `fn_begin_flight_start`, `fn_seat_flight_entry`,
`fn_complete_flight_start`, `fn_begin_merge_resume`, `fn_complete_merge_resume`, all
service role, lease-fenced and idempotent on their receipts.

**Why the single-flight custody could not do it.** The single-flight bag counts the
whole roster and refuses one survivor (`field_decided`, 20260924043239:495) and any
unseated `registered` row (`:476`); a later flight's entrants and an earlier flight's
qualifiers are both on the same roster. The flight bag counts only its own
memberships, accepts one survivor and targets the merge day. A later flight starts
through the existing stage-resume receipt, so the status door, the freeze guard and the
live-seat root guard admit it with their existing exemptions, unchanged. The merge
proves the sum of every flight's bags, not only the last one.

**Hardening.** `tests/a-flight-merge-holds-exactly-every-flight-bag.law.test.ts`; the
harness `scripts/ci/test-multi-flight-stages.py` (47 cases on PostgreSQL 16 and 17) runs
1A (six entries incl. a horse, two bust, four bag) then 1B (three fresh entries, a 1A
bust re-entering, a qualifier refused, a successor lease adopting the start, one
survivor) then the merge (1A 60,000 + 1B 40,000 = 100,000), checking that the money
columns never move and every replay answers from its receipt.

**Not built here.** The registration door that writes a membership with its funding
receipt, the guarantee/overlay stand-down, flight cancel and refund, the engine flight
mode and the client (MULTI-DAY-DESIGN.md 12.6).
