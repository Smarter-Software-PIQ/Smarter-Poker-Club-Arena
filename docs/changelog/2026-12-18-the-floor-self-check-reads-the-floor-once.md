# 2026-12-18 - a migration self-check read the whole floor once per table

`20261218212220_horse_start_reads_the_open_floor_in_one_pass.sql` (#13704) is
merged and waiting behind `20261218141053`. Its probe compared each open cash
table with `fn_cash_horse_start_unpaced_tables()`, calling that whole-floor
read again for every table: 45 ms a pass on production for 113 open tables,
5 to 8 s of the file's 8 s limit. Two self-checks had already timed out
installs that day (`20261218170931`, `20261218141053`) and held every later
migration and engine build behind them.

The probe now reads the floor once and compares every table with that answer.
The functions the file installs, and its live proof, are unchanged.
