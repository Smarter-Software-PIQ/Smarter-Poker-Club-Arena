# tests/hold-any-chip-amount-switches-the-display.law.test.tsx

Dan 2026-12-24: holding any chip amount on the felt (stack, bet chips, action label, pot, side pot, total) switches every figure between chips and BB at once, and holding again switches back. The hold throws the one `show_stack_in_bb` setting. It never doubles as a tap on the pot or a seat, never opens the Android long-press note, and never starts on a button, the hero's cards or a drag.
