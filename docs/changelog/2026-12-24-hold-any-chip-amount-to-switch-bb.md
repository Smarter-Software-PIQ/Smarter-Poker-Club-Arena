# 2026-12-24 - hold any chip amount on the table to switch chips / BB

Dan: "HOLD DOWN ANY CHIP AMOUNT ON THE TABLE AND IT INSTANTLY CHANGES ANY CHIPS TO BB'S OR CLICK TO HOLD AGAIN, AND IT CONVERTS INSTANTLY TO TOTAL CHIPS."

- `src/hooks/useHoldToSwitchChipDisplay.ts`: a 350 ms hold on a stack, bet, action label, won amount, pot, side pot or total throws the existing `show_stack_in_bb` setting, so the whole felt changes together and the choice is remembered like the settings switch. No second display state exists.
- The bet chips and labels are `pointer-events: none`, so the press is matched against their boxes; no existing tap target changed.
- The click that ends a hold is swallowed. Without that the pot, which already switches on a tap, would switch straight back.
- Action buttons are deliberately not hold targets: releasing a held Call button would call.
- The pot pill no longer wraps: in BB it printed "410" over "BB" at nearly twice the height, and below 380px the digits broke apart even in chips. Pot, side pot and total figures are now one line.
- Display only. No engine, database or chip change.

Pinned by `tests/hold-any-chip-amount-switches-the-display.law.test.tsx`.
