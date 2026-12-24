# The Action Queue Is Gone (2026-12-22)

Dan: "remove the action que all together... it shouldn't appear on the table".

On desktop with two or more tables, an "Action Queue" bar was inserted above the felt whenever another table needed the player. The table being played dropped 29 px, shrank about 5 percent and jumped back once it was answered.

Removed: the bar, the numbered badge on side-by-side tables, the Alt+U shortcut and its line in the shortcut sheet, the hidden announcement that named the shortcut, and the code behind them. A waiting table is still shown by its own tab ("Your Turn", with its clock), and the turn bell and flash are unchanged. No table is ever switched for the player.

`tests/desktop-p3b-multitable.law.test.ts` refuses its return, and `tests/live-turn/arriving-at-a-table.pw.ts` checks in the built app that the felt does not move when a background table needs the player.
