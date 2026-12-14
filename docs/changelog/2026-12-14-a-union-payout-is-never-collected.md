# A union payout is never counted as collected (2026-12-14)

Week ending 2026-12-14: The Felt Society's players won, so Midway Union owed
The Felt Society 5,140.57 (MIDWAY-2026-000064). The invoice and its Messenger
statement were right. The union statement board was not: it summed the stored
unsigned `net_amount`, so it read Clubs Owe 25,426.32, Union Owes 0 and
"25,426.32 Collected", counting the union's payout as money collected.

Root fix: `ca_union_statement_board` signs every amount by its stored
direction, `collected` counts only club-to-union payments, a new `paid_out`
counts union-to-club payments, and the weekly history total is signed. The
page shows "Collected From Clubs" and "Paid Out To Clubs" separately. No
invoice, payment or chip moved. Pinned in `tests/unit/unionStatementBoard.test.ts`.
