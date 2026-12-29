# server/src/engine/aPayJumpPushFoldChangeIsRecordedPerHand.law.test.ts

Every decision `nashPushFoldIcm` changes records `pay_jump_push_fold_changed` once (the decision made again with the option off, on the same draw), an unchanged decision records none, and recording it changes neither the answer, the draw position nor the next decision. Root cause: docs/horse-root-causes.d/an-option-that-could-never-be-switched-never-named-the-hands-it-changes.md.
