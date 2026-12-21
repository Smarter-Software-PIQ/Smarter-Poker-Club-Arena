# Verify the funding wallet and keep older tickets accessible

Promo confirmation and recovery require the promo wallet and a ticket ID. A conflicting cash receipt keeps the original operation available for verification. A history lookup also requires the exact ledger reference. Isolated PostgreSQL tests cover cross-wallet key reuse and inconsistent promo escrow.

The Ticket Vault reads all outstanding tickets separately from recent history. A busy issuer can still find and redeem an older ticket. Profile reads are batched, and a partial list cannot replace the holder's totals.
