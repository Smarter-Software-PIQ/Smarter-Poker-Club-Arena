# refused-prepared-hand-held (alert 463456)

## Read from production

- `engine_recovery_events` 55e4752d: `tournament_table_zombie:tournament_move_pause:permit=attempted`,
  2026-12-24 03:32:13Z. It is the only row with `permit=attempted` in the 30 days before it.
- `smarter_private.f06_operations` 562f0fa6 (source `fc378950`): created 03:22:09.495Z, never given a
  manifest, custody first claimed at 03:32:48Z by the next generation, withdrawn 03:33:22Z.
- `smarter_private.f06_hand_permits` for the table: nothing between 63280600 (accepted) and 63284121.
- API log, 03:22 to 03:32Z: the manager counted the table's seats on every visit and never read its break
  roster, so each visit stopped at the park probe.

## Inferred, not read

- That the begin sent at 03:22:09.452Z was this table's, and was refused `source_excluded`. The API log keeps
  no request body. The timing, the missing permit row and the engine's `attempted` permit all agree with it,
  and it was the smallest such request in the two seconds read.
- That Nightly 35K tables 5 and 9 stopped for the same reason. Two saves were refused
  `HAND_CONTINUATION_ROSTER_CHANGED` at 02:54:50Z. Those two tables last dealt at 02:52:12Z and 02:51:41Z,
  were rebuilt at 03:02:28Z (`stalled_no_seat`) and dealt again at 03:05:15Z. The refusals do not name a
  table, and the 02:55Z break accounts for part of the gap.

## Test

`server/src/engine/aRefusedPreparedHandIsReleased.law.test.ts` runs the real save method.

| Case                                          | Before the fix            | After  |
| --------------------------------------------- | ------------------------- | ------ |
| begin refused because the table is breaking   | fails, permit `attempted` | passes |
| save refused for a changed roster             | fails, no release sent    | passes |
| refused hand that cannot be released          | fails, no rebuild         | passes |
| save nobody answered still rebuilds the table | passes                    | passes |

The 128 engine and tournament test files that touch this path pass (3,333 tests).
