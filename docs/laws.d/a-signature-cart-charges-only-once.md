# tests/a-signature-cart-charges-only-once.law.test.ts

Club Shop Signature avatars are permanent account purchases. The server verifies Lifetime membership and grants those carts for zero diamonds, with receipts. Everyone else pays the confirmed diamond quote in a single ledger debit. The account lock protects competing requests, the request id binds the engraving and exact cart, and a unique account and design key prevents duplicate ownership or charges. The service alone can settle a cart or read its receipts. Isolated PostgreSQL tests cover paid, free, replayed, concurrent and refused purchases and roll back the debit if an insert fails.

The install probe asserts that authenticated and anonymous database roles cannot access the table or call the service RPC and that an unknown buyer receives no catalog.
