# tests/claim-back-follows-the-chips.law.test.ts

Both cashier claim forms (the Cashier page and the Club Bank cashier) open on the member wallet that holds the chips and name the funded wallet before an owner claim can be queued on an empty one, decided in one place (`preferredClaimSource`, `fundedClaimAlternative` in `src/services/ownerWalletClaim.ts`); incident 2026-12-31, a 2,500 claim queued on an empty Player Wallet while the chips sat in the Agent Wallet.
