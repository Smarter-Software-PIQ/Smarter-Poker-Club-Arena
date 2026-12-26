# tests/wave8-heavy-hourly-crons-stay-staggered.law.test.ts

Heavy hourly I/O crons (`ca-ratchet-watch-hourly`, `ca-horse-exposure-watch-hourly`, `refresh-player-stats-hourly`) stay staggered away from `spin_unpaid_check` (:27) and the :17 pileup, and `sp_prune_hand_history_10m` runs every minute but :00 and clears more hands a day than arrive.
