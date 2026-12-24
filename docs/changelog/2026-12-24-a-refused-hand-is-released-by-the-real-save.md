# A refused hand is released by the real save (alert 463541)

Satellite `1b241453` (Satellite Into Nightly 35K, 15 Horses, no person) dealt
nothing from 07:06:15Z to 07:15:32Z on December 24.

**Cause.** At 07:05:01.297Z table `efab4f97` was asked to break while its dealer
prepared hand 63300406. The database refused that hand, as it should, and wrote
nothing. `retainOriginalBatch` raises `preparedOriginalRetentionUnconfirmed`
before the save and a refusal left it raised. `dealHand` reads that as a write in
flight, so it did not release the hand. The dealer parked still holding it, the
break could not take the table, and at 07:06:15Z the qualifier boundary began
waiting for the same hand. The zombie reaper ended it at 07:15:05Z
(`tournament_table_zombie:tournament_move_pause:permit=attempted`).

The same signature killed one other table, `fc378950`, at 03:32:13Z. There is
none in the 30 days before. The build serving since 22:00Z on December 23 asks
for the permit inside the save (#14173, #14177), so a table asked to break now
meets its refusal there. Before, the permit was refused on its own first.

**Fix.** Accepting a refusal lowers the flag: the save was answered, and it
rolled back. A save with no answer keeps it raised and still fences the table.

The December 22 tests of this path replace `retainOriginalBatch`, so they could
not see the flag. The new law runs the real one.

Law: `server/src/engine/aRefusedHandIsReleasedByTheRealSave.law.test.ts`.
Evidence: `docs/production-alerts/evidence/satellite-held-by-refused-hand/README.md`.
