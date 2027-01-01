# Seven Money Indexes Repeated Another (2026-12-31)

## What was wrong

Every add-on, buy-in, prize and seat writes one entry into each index its row belongs to. Seven of those indexes, about 1.2 GB
on production, answered nothing another index did not already answer:

| Dropped                                                     | Table                          |   Size | Answered instead by                                                                 |
| ----------------------------------------------------------- | ------------------------------ | -----: | ----------------------------------------------------------------------------------- |
| idx_wallet_transactions_user                                | wallet_transactions            |  74 MB | idx_wallet_transactions_user_created                                                |
| idx_wallet_tx_club_data_player_window                       | wallet_transactions            | 939 MB | idx_wallet_tx_club_data_cash_user_window, else idx_wallet_transactions_user_created |
| idx_wallet_tx_table_cat                                     | wallet_transactions            |  27 MB | idx_wallet_tx_table_created                                                         |
| idx_tournament_refund_entitlements_refund_wallet_club_id_fk | tournament_refund_entitlements |  29 MB | tournament_refund_entitlements_club_event                                           |
| idx_tourn_players_tourn                                     | tournament_players             | 118 MB | tournament_players_tournament_id_user_id_key and two more                           |
| idx_tournaments_club_id                                     | tournaments                    |  10 MB | idx_tournaments_management_scope_club_page                                          |
| idx_table_seats_user_live                                   | table_seats                    |  <1 MB | idx_table_seats_live_user                                                           |

## Why it happened

Each was right when it was written. A longer index over the same rows came later, or the short one was added without looking,
and nothing compared the two. Five are plain repeats. The other two are not: the player window index was built on 2026-08-30
for a Players report that no longer reads this table, and one table's wallet rows are few enough to filter by category.

## What changed

- Five window migrations, one per table so one refused lock does not lose the rest. They install in the 4 AM Chicago break. Each
  refuses unless the index it drops is exactly the one measured and enforces nothing, and the one that stays is valid and covers it.
- `tests/a-money-index-never-repeats-another.law.test.ts` refuses a migration that brings one back, or adds a longer index and
  leaves the shorter one behind.

## Proof

On a local copy of production's schema: all five install, install again without effect, and refuse on a missing, invalid or
changed survivor. With 200,000 to 400,000 rows per table, each lookup that used a dropped index moved to a surviving one.

## Not dropped

A count of zero reads was not used as a reason: all six wallet indexes that looked unread had reads before the December 13
restart. chip_ledger lost nothing here; none of its 45 indexes is a plain repeat of another.

Already on production and left for now: idx_tournament_players_status, idx_table_seats_table, idx_table_seats_user,
idx_tournaments_union_id, idx_hand_history_created, idx_rake_records_date, idx_rake_records_club_id_fk and
idx_tournament_payouts_tournament also repeat a longer index. They are read, and the longer ones are larger or pinned by other
laws, so each needs its own look. The law only refuses new ones.
