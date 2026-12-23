---
group: Process Defects Found On The Way
options: []
kind: process
guards: [server/src/lightning/AHorseThatIsAlreadyFoldingFoldsRightAway.law.test.ts]
---

### A Lightning fold a Horse pressed off its turn kept no decision record (found and fixed 2026-12-22 by PLO lead-24 worker bugtrace25)

- Symptom: Horse folds with no decision record. Since December 18 every one is in a Lightning pool: 82 hands with a person (worker integrity25's audit), and on the live build of December 22 (ddb6a695), in a 10% sample of three hours of hands with no person, 30 of 222 Horse actions in No Limit and 32 of 242 in PLO4. Every one is a fold that lands within 20 ms of the action before it. Ordinary tables had none in the same three hours (0 of 2,369 Horse actions). The gaps of December 15 to 17 had another cause (the record writer shedding under load) and are not this.
- A second effect, same cause: when the Horse had already acted in the hand (it called before the flop and pressed the fold on the flop), the fold's record was written on the place of that earlier action, which then carried two records and the fold none (hand a847bdd4).
- Why: a Lightning Horse that is already folding presses Lightning Fold at a person's look-and-press time (`LightningHandHost.executeHorseFastFold`). Off its turn the press is only queued (`requestFold` puts it in `pendingFolds`); the fold becomes an action of the hand when the seat's turn comes. The record and the per-hand receipt pointers find their action as "this player's latest entry in the hand's action list" (`noteDecisionRecord`, `noteOptionReceiptPointers`), and they were written right after the press, before the fold was an entry.
- How it got there: the record (2026-12-13) and the pointers (2026-12-11) were added to every place a Horse action is accepted. On an ordinary turn "accepted" and "in the action list" are the same moment. The fast-fold door returns success for a queued press too, and nothing tested a press that came before the turn: the law of the fast fold let both Horses fold in turn order.
- The fix: `executeHorseFastFold` writes the receipt count, the pointers and the record when the fold has landed. For a queued press that is the moment the queued fold is applied at the seat's turn (the `pendingFolds` entry carries `afterLanded`); for a press on the turn it is at once, as before. A queued fold the hand ends before (a walk) never becomes an action and keeps no record. No decision changes: the same fold is made at the same time.
- Guard: `server/src/lightning/AHorseThatIsAlreadyFoldingFoldsRightAway.law.test.ts`, "a fold pressed off the turn keeps its record on its own action, written when the fold lands": the button thinks four seconds, the small blind presses after about 0.6 s, the test asserts the press is queued and then that the small blind has exactly one record, on its fold's own place, and that the button's record is its own call. With the pre-fix line the small blind has no record and the test fails.
- Gap (open): the hands already stored keep the gap (no record for those folds; a few earlier actions with two records). Nothing rewrites them.
