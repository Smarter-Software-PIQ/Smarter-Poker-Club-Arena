# A Lightning fold pressed off the turn keeps its decision record (2026-12-22)

Record only. No Horse decision changes.

A Lightning Horse that is already folding presses Lightning Fold before its turn. The press is queued and the fold
joins the hand's action list when the seat's turn comes. The decision record and the per-hand receipt pointers were
written at the press, when the fold was not in the list yet, so the fold kept no record (or its record sat on the
Horse's earlier action of the hand). Every Horse fold without a record since December 18 was one of these.

`LightningHandHost.executeHorseFastFold` now writes them when the fold has landed. Root cause and guard:
`docs/horse-root-causes.d/a-lightning-fold-pressed-off-the-turn-kept-no-decision-record.md`.
