# The shared record of a player is always kept

The platform's one lifetime record of every player kept its by-situation part (heads-up, short or full table; cash or
tournament; table or Lightning) only while one switched-off Horse option was on, so that part was empty for all 3,957
stored players. It is now written whenever the engine keeps the profiles at all. No Horse decision changes: the record
is handed to a decision only while a listed reader option is on (`OPPONENT_RECORD_CONSUMERS`), and none was added here.
Each Horse decision record can now say what the deciding worker received of the shared record (`rk`). The operator
backfill can build profiles with their sections (`--sections`).
Measured on 15,065 production hands of December 10 2026: every one of 1,034 player profiles is identical with and
without the new part once that part is set aside; a stored row grows by about 3 KB (11 KB at the 99th percentile); the
engine spends about 0.017 ms more per player per accepted hand. The new part of one row can never exceed about 146 KB
(every situation, full): a law pins it. Older hands can be filed by situation only from about November 8 2026 (hand
history did not record table versus Lightning before); lifetime totals are unaffected.
