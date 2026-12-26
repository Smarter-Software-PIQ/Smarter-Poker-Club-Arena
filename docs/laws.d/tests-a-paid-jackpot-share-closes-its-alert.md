# tests/a-paid-jackpot-share-closes-its-alert.law.test.ts

An alert that says a jackpot share is owed (`processBBJPayout.share_parked`, `bbj_share_parked`) closes by itself only when every share it names has a paid `bbj_unclaimed_shares` row and a `bbj_payout_recipients` row of the same amount, and no later rewrite of `smarter_private.financial_alerts_proven_over` drops that branch.
