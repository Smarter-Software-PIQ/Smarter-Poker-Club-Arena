# 2026-12-25 - click any chip amount on the table to switch chips / BB

Dan: "CLICK ANY CHIP STACK ON THE TABLE TO CHANGE IT FROM TOTAL TO BB, AND ALSO THE SAME TO CHANGE IT BACK FROM BB TO ACTUAL TOTALS."

- #14395 shipped the press and hold only. A plain click did nothing on a stack; only the pot switched.
- `src/hooks/useHoldToSwitchChipDisplay.ts`: a click on any chip figure now throws the same `show_stack_in_bb` setting, so the whole felt changes together and the choice is remembered. The hold still works.
- One press switches once. The hook takes the click, so the pot's own click cannot switch it straight back.
- Avatars, buttons, the hero's cards, drags and right-click notes are unchanged.
- Display only. No engine, database or chip change.

Pinned by `tests/hold-any-chip-amount-switches-the-display.law.test.tsx`.
