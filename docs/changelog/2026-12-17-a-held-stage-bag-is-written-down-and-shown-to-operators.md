# A Held Stage Bag Is Written Down And Shown To Operators

Lane: tournaments. Engine and client half of the durable `blocked` stage; the database half is `20261217215729` (`docs/changelog/2026-12-17-a-refused-stage-bag-is-a-durable-blocked-stage.md`), which must install first.

## What Broke

`TournamentManagerBase.attemptStageBag` and `redriveStageBag` (R5 engine, 2026-09-24, the multi-day manager introduced with `20260924043239`; R6 #13506 did not change them) set `stageBagHeldReason` for a refusal only a fix can clear and reported it, nothing more. The hold lived in this manager's memory: operators saw a RUNNING event dealing nothing with no reason anywhere, and a restart lost it.

## Fix

Engine (`server/src/tournament/TournamentManagerBase.ts`, `server/src/tournament/multiDayStages.ts`):

- When a bag refusal is held (the generic fall-through: `failed` and any reason the engine does not re-drive; the redrive budget running out), the manager writes it once through `fn_record_stage_block` with the refusal's own facts (or the rolled-back statement's code and message). A failed write is reported and not retried; the in-memory hold stands either way. `unknown` answers, `field_decided`, `lease_lost` and `platform_frozen` are not blocks and record nothing.
- `blocked` is a stage state the engine reads (`STAGE_STATES`), `runningStage` treats it as the ending day, and `stageEndingAtLevel` never ends a blocked day twice.
- A new owner (restart or takeover) re-arms the stage-end pause for a `blocked` stage exactly as for `day_ending`, before any replacement dealer exists, then reopens it through `fn_reopen_blocked_stage`. Reopened, the unchanged bag is asked again when every table is at rest. Refused or unreadable, the manager holds as `blocked` (tables paused, bag never asked). `lease_lost` stands the manager down.
- No horse branch: nothing here reads a player.

Client:

- `StageState` and the stage panel know `blocked` (players see "Final Hands" and keep their seat line).
- `src/components/tournament/StageAttentionNotice.tsx` on the table-management board, for running tournaments: asks `fn_operator_stage_attention` once and prints "Needs Attention" with "Day N Is Held: <reason>" in Title Case. Nothing for an event that needs nothing, a refused caller or an unreadable answer.

## Hardening

- `server/src/tournament/MultiDayStageLifecycle.test.ts`: a held rollback records one block with its code and message and never asks the bag twice (pin updated: the RPC list now includes the one block write); the redrive budget records one block with its counts; a held refusal records the bag's facts; uncertain, decided, lease-lost and frozen answers record nothing; adoption of a blocked day reopens before any dealer, holds every table and arms no clock; a refused reopen holds as blocked and never bags; a lost lease on the reopen stands down.
- `tests/components/StageAttentionNotice.test.tsx`.
- Law `tests/a-held-stage-bag-is-written-down-and-shown-to-operators.law.test.ts` (`docs/laws.d/a-held-stage-bag-is-written-down-and-shown-to-operators.md`): the write sits only in the generic fall-through and the exhausted redrive budget, after every early return; the adoption re-arms then reopens before dealing; the operator notice stays on the table-management board.

## Release

Engine change: ships only by merge, Backup certification of the exact commit and a scheduled three-hourly cutover, after `20261217215729` is installed. Until then the serving engine never writes `blocked`, and the client reads the new state harmlessly.
