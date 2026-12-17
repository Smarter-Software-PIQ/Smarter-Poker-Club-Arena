# The Staged Create Harness Covers The Multi-Day Badge

Lane: tournaments. Follow-up to R6 (`docs/changelog/2026-12-17-multi-day-single-flight-r6.md`).

## What Was Unproven

The R6 change (#13506) reported that `scripts/ci/test-tournament-staged-create-request.py` was not wired into CI and carried no badge cases.

## What Was Found

The first half was not true: since #9084 (2026-11-01) the required CI step "Tournament creates retain their original request receipt" (`.github/workflows/ci.yml`, accounting shard 3, PostgreSQL 17) runs `scripts/ci/test-tournament-create-request.py`, which runs the staged harness as a subprocess and fails unless every staged case passed. It ran green on main at `a8fc6e79` (run 50060852677). A second step would only run it twice, so none was added; the wiring is now pinned instead.

The second half was true: the harness loaded a seal captured before R6 and no badge guard, so the atomic create-plus-seal was never shown to write the badge.

## What This Adds

- `scripts/ci/fixtures/tournament-create-request/current-badge-authority.json`: production's `fn_seal_tournament_stage_plan`, `fn_tournaments_refuse_unbuilt_multi_day` and `fn_tournament_record_acceptance`, their two `tournaments` triggers, the `accepted_event_operations` table and the capability row, captured 2026-12-17 15:32 UTC with md5 of each definition (guard prosrc `ecd1f31f6276d2a974886465245f9f72`, seal prosrc `104bb67a9b5443bb41d2c77ad89301ab`).
- Seventeen R6 cases in the staged harness: the atomic create-plus-seal writes the badge with the plan, its seal receipt and its acceptance row; a replay leaves one badge; a creator payload with `isMultiDay` is refused at INSERT and nothing is created; a direct badged INSERT is refused; the badge is permanent; three structure columns are refused; a recurring event is refused inside the atomic request (`restart_series_not_multi_day`, `not_created`); Day 1 ending inside the add-on window (late registration 6 + add-on 1) is refused and ending after it is admitted and badged; with readiness withdrawn the request is refused (`capability_unavailable`, `not_created`); final counts prove no partial event.
- `tests/unit/stagedCreateHarnessCoversTheMultiDayBadge.test.ts` pins the CI step, the parent's all-cases requirement, the R6 cases and the captured authority.

`fn_capability_available` is stood in by a function that reads the captured readiness the real one reads. Session, commerce and maintenance inputs stay synthetic as before.

## Verification

Local run on PostgreSQL 16 (CI runs 17): 58 cases, all passed, 2.2 s.
