# Midway Union player promotion funding

The owner directed Midway Union to move 908.19 chips from its main bank to its promo wallet. This allocation does not settle historic hand outcomes or credit individual players.

Migration 20261228044346 uses one treasury transfer, paired wallet receipts and a unique operation key. The debit and credit conserve the combined balance. Retrying a recorded transfer leaves both wallets untouched. A conflicting prior payment or missing receipt stops the transaction. The pre-install rollback probe exercised the transfer and deferred constraints on the live schema.
