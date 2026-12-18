# A Refused Stage Bag Is A Durable Blocked Stage

Lane: tournaments. Multi-day follow-up to R6 (`docs/changelog/2026-12-17-multi-day-single-flight-r6.md`); design `docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md` sections 5, 7 and 11.

## What Was Missing

When the bag of a multi-day day is refused by a proof the engine will not retry by itself (a stack that does not match the accepted hand after the redrive budget, an invalid stack, a statement that rolled back), the engine holds every table and keeps the reason only in memory (`TournamentManagerBase.stageBagHeldReason`, the generic fall-through and `redriveStageBag`). The database says nothing: the event reads RUNNING and deals nothing, the operator has no way to see why, and a restart forgets the reason. Section 11 of the design recorded the `blocked` state and its receipt as not built when R5 shipped (`20260924043239`).

## What This Adds (Database)

Migration `20261217215729_a_refused_stage_bag_is_held_as_a_durable_blocked_stage_with_.sql`, ordinary install, one transaction:

- `tournament_stages.state` admits `blocked`; `tournament_stage_transitions.kind` admits `blocked` and `unblocked`. Both CHECKs are replaced in one ALTER each on tables that hold no rows in production, with a 1 s lock timeout.
- `fn_record_stage_block(tournament, lease_generation, stage_no, reason, facts)`, service role only, lease fenced: a `day_ending` stage becomes `blocked` with a receipt carrying the reason and the refusal's facts. Replay per lease generation and reason; a new reason on a blocked stage adds a receipt.
- `fn_reopen_blocked_stage(tournament, lease_generation, stage_no)`, service role only, lease fenced: the next owner moves `blocked` back to `day_ending` with an `unblocked` receipt naming the block. The bag is unchanged and still runs only from `day_ending`.
- `fn_operator_stage_attention(tournament)`, signed-in operators of the event's club only (`fn_can_create_games`, live session): whether the event needs attention, the stage, the reason, the facts and the time.
- `fn_tournament_stage_view` (md5 `2650a20099c8a0ea5fad095d1d976dbe`, patched in place): a blocked stage counts as the current stage and a seated player keeps their chair in the view. Without it a blocked Day 2 read as Day 1.
- Nothing here reads a player, a wallet, a seat or `is_horse`.

Production preimages, read 2026-12-17 (read-only): both CHECK definitions match the pinned text exactly, `fn_tournament_stage_view` prosrc md5 is `2650a20099c8a0ea5fad095d1d976dbe` with each patch anchor present once, the three new function names do not exist, `tournament_stages` and `tournament_stage_transitions` hold 0 rows, and `tournament.multi_day.single_flight` readiness is `planned` (revision 1). The version was first reserved as `20261217154119` (#13526); it was re-reserved after main moved past it so the file installs in order.

The engine writer, the reopen on adoption and the operator Needs Attention surface ship in the companion engine and client pull request; this migration must install first.

## Hardening

- `scripts/ci/test-multi-day-stage-view.py`, case `a_refused_bag_is_a_durable_blocked_stage_the_operator_sees_and_the_next_owner_reopens`: view drift refused; six live proofs; grants; stale lease, invalid reason and a stage that is not ending refused; block, replay and a second reason; receipts and stage rows refuse direct writes; operator-only reason (player, railbird, outsider, no subject, dead session, missing event); the view keeps the blocked stage; the bag is not asked while blocked; reopen with a stale lease refused, reopen once, replay, nothing moved; the ordinary bag then runs.
- Law `tests/a-refused-stage-bag-is-a-durable-blocked-stage.law.test.ts` (`docs/laws.d/a-refused-stage-bag-is-a-durable-blocked-stage.md`).

## Rollback

Drop the three new functions, restore the view body (md5 above) and the two CHECKs without the new values. Safe only while no stage is blocked.
