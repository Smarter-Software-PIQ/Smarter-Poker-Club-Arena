# A Day Two Table Is Born Of Its Stage Resume

Lane: tournaments. Found by the funded multi-day settlement rehearsal on 2026-12-17.

## What Broke

A multi-day event could not start its next day. The engine's resume (`TournamentManagerBase.seatStageEntitlements`, R5 engine, 2026-09-24, `20260924043239` and the multi-day manager) inserts the next day's tables while the event is still `BAGGED`, between `fn_begin_stage_resume` and `fn_complete_stage_resume`. Every tournament table insert runs `trg_lock_and_classify_tournament_table` (`20260908043000`), which knows a RUNNING parent (capacity table) and a REGISTERING parent (launch or prelaunch table) and refuses anything else whose launch receipt is complete with `STALE_TOURNAMENT_LAUNCH_TABLE`. `BAGGED` is "anything else". The first Day 2 table would have been refused and nobody seated.

Nothing caught it before: the R6 rehearsal (run 49994565315) and both multi-day harnesses wrote the Day 2 tables as fixture rows with triggers off, and the engine suite fakes the database. The capability is `planned`, so no production event has ever reached a resume.

## Cause

`trg_lock_and_classify_tournament_table` and `trg_validate_tournament_table_origin` were written before `BAGGED` existed (`20260924043224` added the status) and were never taught that a bagged event makes tables during its resume.

## Fix

Migration `20261217165246_a_day_two_table_is_born_of_its_stage_resume.sql` (window: `ALTER` on `tournament_table_origins`):

- `tournament_table_origins.origin_kind` admits `stage_resume` (no launch columns). The CHECK is replaced `NOT VALID`; the 1.1 million existing rows already satisfy the narrower rule.
- The classifier (md5 `d6dee7feba0b911c6ade99ce7e4c2b72`, patched in place) records a table inserted for a `BAGGED` event with an incomplete stage resume receipt as `stage_resume`. A `BAGGED` event with no resume in progress still refuses a table.
- The validator (md5 `ea9869f2a0661038f2ad95572eb12433`, patched in place) proves a `stage_resume` origin at the insert's commit: `BAGGED` with an incomplete resume receipt, or `RUNNING` with a resume receipt.

## Hardening

- The funded settlement rehearsal (`scripts/dev/rehearsals/20261217152718_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql`, step 5a) inserts the Day 2 table through the engine's own statement and production's triggers and reports the outcome.
- Law `tests/a-day-two-table-is-born-of-its-stage-resume.law.test.ts` (`docs/laws.d/a-day-two-table-is-born-of-its-stage-resume.md`).
- The lesson for the remaining multi-day proofs: a fixture row written with triggers off is a claim that nothing on that path refuses. The go-live package requires the funded rehearsal, which writes no fixture on the resume path, to pass before readiness moves.
