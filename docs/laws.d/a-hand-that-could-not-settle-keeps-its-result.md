# server/src/lightning/aHandThatCouldNotSettleKeepsItsResult.law.test.ts

Every way a finished Lightning hand leaves settlement without settling hands its result to `fn_lightning_keep_unsettled_hand`, which stores it privately. No role reads the record and no alert or error carries a card.
