# 2026-12-18 - a migration self-check read every tournament table

`20261218170931_a_game_horses_start_seats_fifteen_at_once.sql` (#13684) merged
but could not install: its probe called `fn_cash_horse_start_unpaced` on every
tournament table (1,125,958 rows, all false) and timed out. Migrations install
oldest first, so every later one was held behind it.

The probe now reads twenty tournament tables. Nothing the migration installs
changed; only its self-check is bounded.
