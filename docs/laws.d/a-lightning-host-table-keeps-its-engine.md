# tests/a-lightning-host-table-keeps-its-engine.law.test.ts

`cash_tables_needing_engine` lists the table a Lightning game is dealt at while its pool is open or a hand bound to it is unsettled, with or without a chair taken, and `lightning_kept_hands_due` asks for a finished hand, and counts the ask, only while that table has a live engine lease.
