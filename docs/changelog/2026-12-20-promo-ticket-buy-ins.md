# Promo tickets pay the entire tournament buy-in

Cashier now exposes Pay With Your Promo Wallet alongside the wallet selector for owners, co-owners and all three agent ranks. The promo batch keeps its role, downline, limit, escrow and retry checks. A retry key from a cash purchase cannot confirm a promo purchase.

Previously the tournament credited the ticket grant and then ran a cash-first debit. That could leave the grant behind or spend an older grant. The admission receipt now identifies the exact ticket. The funding function verifies the escrow release, grant, holder, club, event and price, moves that grant alone and requires the full charge in the event and fee records. Existing integrity holds and restricted winnings stay in the wallet. A refused entry unwinds the release and grant.

The lobby checks matching value tickets with the registration selector. Sign Up and the transaction history identify promo buy-ins. No historical records change.

The cashier value ticket PostgreSQL workflow reproduces the original mixed-balance result before installation and exercises the new admission, including refusal and replay. Its journal, gameplay, limit and restriction adapters are isolated fixtures.
