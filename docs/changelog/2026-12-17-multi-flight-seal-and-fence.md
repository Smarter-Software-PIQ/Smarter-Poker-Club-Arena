# Multi-Flight Step 2: The Seal, Continuation And The Single-Flight Fence

**What this adds.** `fn_seal_tournament_flight_plan` and its operator door seal a
multi-flight plan (two or more flights with one common end level, sequential
starts, then the merge day and any later days) under the multi-flight capability
and the event's own accepted version, and write the multi-day badge.
`fn_can_continue_multi_flight` keeps an accepted flight event resumable after a
withdrawal.

**The defect this prevents.** The single-flight stage RPCs are gated by the
single-flight capability, not by the plan. Once that capability is deployed and a
flight plan exists, `fn_begin_stage_end` and `fn_bag_tournament_stage` would run
on flight 1A and bag the whole roster (every later-flight registrant and every
earlier qualifier included). The fence (a BEFORE INSERT trigger on
`tournament_stage_transitions`) admits a flight plan's receipts only under the
flight RPCs' marker, and every single-flight RPC writes its receipt in the same
transaction as its custody writes, so it aborts whole.

**Hardening.** `tests/a-single-flight-stage-rpc-never-acts-on-a-flight-plan.law.test.ts`;
`scripts/ci/test-multi-flight-stages.py` (workflow `multi-flight-stages.yml`) proves 15 malformed plans refused, the
seal and replay, the badge, the live day-end RPC refused whole on a flight plan,
continuation after withdrawal, the operator door, and the single-flight badge
unchanged. The guard is patched only from production's exact body
(md5 `ecd1f31f6276d2a974886465245f9f72`); nothing locks `tournaments`.

**Where the build stops.** MULTI-DAY-DESIGN.md section 12.5: a later-flight entry
is a `registered` roster row that the engine's late seating, the launch roster,
the stage bag, the custody fence, the guarantee entry close and the overlay
trigger each treat as part of the running flight. Steps 3 to 6 must change those
together.
