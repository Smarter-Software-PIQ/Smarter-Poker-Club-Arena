# Ice-blue winning ranks and silver bounty pills

- The winning rank is 2.5 times larger, in the approved ice-blue lettering with no lines beside it. A single pair reads "One Pair".
- The bounty is a silver pill centred above the player's frame. It grows for larger amounts, never wider than the frame and never over it.
- Face-down cards sit beside the pill, always on the outer side of the seat. Where a phone rail is too narrow they stand up and tuck together. Cards shown at an all-in sit above the pill.

Two defects from #15179 were blocking every table change on main and are fixed here:

- The step that keeps chip towers off the rail also moved all-in stacks, which pushed the ALL IN marker off the felt on 320px nine-seat phones (`wagerSettlement.ts`).
- A phone rule reached 768px and drew the two top tournament portraits at 0.82 of everyone else's size. It now stops at 640px (`SeatSlot.css`).

Guards: `tests/villain-hole-cards-stay-outboard-and-compact.law.test.ts` and the bounty and occupied-ring cases in `tests/e2e/table-proportions.spec.ts`.
