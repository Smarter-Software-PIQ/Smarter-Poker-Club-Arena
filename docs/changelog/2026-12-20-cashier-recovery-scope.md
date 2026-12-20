# A pending receipt only locks its own transfer

The Cashier used the oldest outstanding receipt for the account and club to lock every new transfer. Even a fresh Send Out form could be stuck on Agent Wallet after a reload. Earlier tests switched actions without trying a different funding wallet.

Send Out and Send Ticket now keep the pending banner separate from the transfer being reviewed. A new form can choose its own wallets. Closing a recovery clears its draft amounts and leaves its receipt for Review And Retry. Late receipt replies cannot replace a newer form.

Regression coverage starts with a lost response, reloads the Cashier, selects Promo, verifies separate operation keys for a new send and checks the original recovery is still available. Existing receipt lookup, permissions, transaction limits and deduplication remain in force.
