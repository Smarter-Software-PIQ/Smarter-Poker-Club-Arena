# A refused fused hand is let go at its one save (main red since 27a20061cd0)

Two laws of #14228 (`aRefusedPreparedHandIsReleased`,
`aRefusedHandIsReleasedByTheRealSave`) failed six tests on main from the merge
of Prime-Time Phase 7 (#14226) at 04:28 CST on December 24. Engine release
prequalification run 51565614985 failed on them, so that build was never
certified and never served a table.

**Cause.** Phase 7 holds a fused hand's seq-0 in memory and sends one combined
begin and save (`fn_f06_begin_and_retain_hand`) with seq-1, after the controller
has started in memory. Its new refusal handler let the hand go on its own, and
met #14228 in three places:

1. `dealHand`'s finally read the cause `prepared_original_refused` with nothing
   retained as "a refused hand that could not be released" and called
   `killForRestart('retained_original_start_unproven')`. Every refused hand
   killed its table for restart.
2. The stack boundary opened just before the in-memory start
   (`beginTerminalBoundaryPersistence`) was never closed, so
   `parkForTerminalCloseout` and a break's park could never succeed on that
   table. The kill above hid this.
3. The dead hand's `retainedPublicHandState` stayed set, which
   `releaseClosedTableHandMemory` reads as a hand still held.

Holding seq-0 also went through `retainOriginalBatch`, which raised
`preparedOriginalRetentionUnconfirmed` for a save that was never sent.

**Fix.** Both intents hold; no law is changed.

- `holdFusedSeq0InMemory` is its own step. Holding is not a save, so the dealer
  calls `retainOriginalBatch` once per fused hand, for the seq-1 commit.
- The refusal handler closes the boundary it opened (as succeeded: the hand
  never existed, the last durable boundary stands) and drops the dead hand's
  public state and dealt stacks, as `cancelF06RetainedPreparedHand` does.
- `dealHand`'s finally fences a refused hand only when it is still held or
  another write of the table is still out. A hand already let go, with no
  permit, no controller, nothing retained and no write out, is between hands.
- A fused save nobody answered still fences the table and keeps the permit,
  the controller and the unconfirmed save for the successor. Its dealer is
  released, as the seq-0 save's dealer always was.

Single-RTT deal fusion is unchanged: one database round trip per hand start,
none when the table pauses during the rest.

Test: `server/src/engine/aRefusedFusedHandLeavesNothingBehind.test.ts`.
