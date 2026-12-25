# Money races of 2026-12-10: native proof

`run.sh` builds a throwaway PostgreSQL cluster with the minimal tables
`fn_promo_disburse` touches (`fixture.sql`), installs production's own
`fn_promo_disburse` and `fn_caller_is_engine` from
`supabase/bootstrap/pokeriq-20261203.sql` (the capture's md5 of
`fn_promo_disburse` equals production's on 2026-12-10, and migration
20261211012506 refuses to install unless it does), then runs every case
before the migration, after it, and after a refused second install.

    PG_BIN=/usr/lib/postgresql/17/bin bash tests/sql/money-races-2026-12-10/run.sh

The race uses two real sessions: A disburses 25 union promo chips to a player
through club C1 under op X and holds its transaction open; B sends the same op X
through club C2. Before the fix B pays a second time (wallet 950, two receipts,
50 chips); after it B waits on the key and returns A's receipt (975, one, 25).
The other cases (sequential replay, two different keys, zero, negative and NaN
amounts, a signed-in non-owner) pass both before and after: they pin that the
fix changes nothing else.

Exit 0 only when every case passes after the fix and the race case failed
before it. CI runs it in the accounting shard 4.

Limits: the ledger declaration is a stub and the autoledger triggers are not
installed, so this proves the order of the lock and the receipt read, not the
journal rows.
