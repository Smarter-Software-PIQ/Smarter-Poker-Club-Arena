# A receipt names the decision it changed

December 11, 2026.

## What was missing

A per-hand option receipt (`ca_horse_hand_receipts`) says that a Horse option changed some decision of a hand, and
how many. It did not say which decision. When the option's Horse acted more than once in the hand with the same
action, the option guard could not tell which decision to value and left it unvalued. On December 10 the guard could
not judge 13 of the 22 options switched on in the previous 14 days for that reason, or because the action the option
replaced was not a fold.

## What changed

Each accepted Horse decision that carried a receipt is now also kept with a pointer: the street, the deciding
Horse's seat, the accepted action's position in the hand's saved action list, and the kind of action the option was
given (the receipt's own "before"; nothing is evaluated a second time). After a hand a person was dealt into is
saved, the pointers are written to a new companion table, `ca_horse_hand_receipt_decisions` (migration
20261211153116), by their own detached writer. The receipt rows and their writer are untouched, so an engine that
runs before the table is installed loses only pointers.

A pointer holds no card, no amount and no person: a hand id, a position, the receipt text, a street, a seat number
and an action word. The table's CHECKs refuse anything else. Browsers have no access; the service role can insert and
read, never update or delete.

## What it does not change

No Horse decision. The pointer is noted after the action was accepted, from numbers already there, and nothing on
the decision path reads it. `server/src/engine/aReceiptPointerNeverChangesAnAction.law.test.ts` pins that, and the
flag-off check (34,254 seeded decisions, production switch state) shows 0 differences against main.

## What is not in a pointer

The size of the action the option replaced. The receipts law forbids any amount leaving the decision worker, so an
option that only changes a size (raise to a different raise) still has no off-arm size on record.

## Laws

- `server/src/engine/aReceiptPointerNeverChangesAnAction.law.test.ts`
- `tests/a-receipt-names-the-decision-it-changed.law.test.ts`
