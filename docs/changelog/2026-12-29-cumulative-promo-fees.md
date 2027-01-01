# Every promo credit raises the cashout requirement

The owner alert counted all grants, but the cashier dropped spent grants and allowed larger deposits to bypass the remaining fees. The request and approval checks and the wallet now count every credit in that club. Each credit adds four times its amount. Deposits cannot waive the requirement. Promo winnings require twice their amount in additional fees. Winnings receipts prevent those fees from paying for another grant.

Migration 20261229062647 also accepts the new Terms alongside earlier revisions. The isolated PostgreSQL scenarios in tests/no-cashout-before-the-promo-rake.law.test.ts exercise the request, wallet and settlement paths.
