# tests/a-prize-pool-is-whole-numbers.law.test.ts

Dan 2026-12-30: "prize pool can never be displayed with a .50 at the end. ONLY USE WHOLE NUMBERS, AND NUMBERS CAN NEVER BE STACKED LIKE THIS EVER!" Every screen prints a prize pool through `wholePrizePool` (truncated, display only; payouts and stored money keep their cents), and the tournament break card sizes each row by its longest figure so no number breaks onto a second line. The law scans every source for a raw prize pool being formatted.
