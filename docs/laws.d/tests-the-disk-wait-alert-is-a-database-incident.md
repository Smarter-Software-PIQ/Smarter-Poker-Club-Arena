# tests/the-disk-wait-alert-is-a-database-incident.law.test.ts

A database detector that raises financial_alerts (fn_ca_hand_gap_watch, fn_ca_db_disk_wait_watch) has its own Reliability Controller class rule ahead of the priority-400 money fallbacks of the financial-alerts and drift-incidents feeds, so a disk-wait alarm is filed as database and never as money_integrity or unclassified (on 2026-12-17 the new disk-wait detector would have been filed as money_integrity).
