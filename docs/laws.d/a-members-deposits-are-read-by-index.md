# tests/a-members-deposits-are-read-by-index.law.test.ts

`fn_ca_net_deposits` and `fn_ca_unplayed_cashouts` read a member's deposits and claims through the partial indexes `idx_chip_ledger_member_deposits` and `idx_chip_ledger_member_claims`; every category list in them must stay inside its index predicate. Without the indexes one member cost 5,947 ledger rows and 6.8 s to find 4 (2026-12-26), asked while a buy-in, an entry or an add-on waits. Introduced by migration 20261226071135.
