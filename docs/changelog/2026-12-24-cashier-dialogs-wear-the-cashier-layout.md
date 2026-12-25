# Cashier Dialogs Wear The Cashier Layout

The last Cashier and wallet dialogs still on the old console now wear the layout Send Out and Claim Back already use: Transaction Receipt, Request Chips, Send Diamonds, the wallet cashier, Player Wallet, the Diamond Wallet and its transfer, Chip Mint, Add Chips and Cash Out Chips, Submit A Dispute, and the union wallet's send and pull sheet.

**Root cause.** The Cashier was converted in stages, and `tests/cashier-club-arena-console.law.test.ts` required these dialogs to stay on `SpadeConsole`.

**Fix.** One shared frame, `CashierDialogFrame`, built from the approved Actions header and keys. Its header and buttons hold still and only the rows scroll. No handler, guard, money call or wording changed.
