# tests/a-bet-is-sized-in-the-unit-the-table-reads.law.test.tsx

Dan 2026-12-31: with the table in BB, the bet box, its keypad, Min and Max read BB, and what is sent is always chips. The exact chips are printed under the box and on the button. BB becomes chips in one place (`draftToChips`). A draft is committed only in the unit it was typed in, so 3 chips can never become 3 BB; an untouched keypad never changes the bet. While a size is being typed the button already says, and sends, that size.
