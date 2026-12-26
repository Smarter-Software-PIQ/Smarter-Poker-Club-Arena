# tests/bought-chips-are-found-by-index.law.test.ts

Asking how many chips a player bought (`fn_ca_net_deposits`, behind every promo limit, cashout and notice) reads a handful of ledger rows however long his history is; the law counts the rows on a 12,000 row wallet, before and after the two partial indexes.
