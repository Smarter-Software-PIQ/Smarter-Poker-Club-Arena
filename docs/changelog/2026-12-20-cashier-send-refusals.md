# Cashier records refused sends

The exact request gate saved successful sends only. A refusal could leave a request open and allow the same key to pay later. Player Wallet also returned early on several checks. All five send sources now finish explicit refusals under the original operation lock. The database replays the final receipt and rejects late transaction inserts. Timeouts still require verification.

The migration closes only eight reviewed unpaid Kings Club requests. It verifies their identities and checks for conflicting effects in the same transaction. It neither sends nor refunds chips. Historical receipts state only the verified outcome.

Cashier separates refused recipients from paid and unresolved recipients when reopening a batch. The agent send form releases an old key only after a matching refusal receipt or confirmed success. Neither path automatically submits a transfer.

Regression coverage includes PostgreSQL concurrency, changed evidence, late inserts and new funds, installed function hashes, lost replies, mixed batches and browser operation identity.
