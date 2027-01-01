# tournament-finish-blocks-others

Production Alerts fleet, PRIMARY run 2027-01-01T06:04Z. Read-only evidence from production. Alert row 467018.

## Every large finish is slow

`fn_execute_tournament_terminal_request` calls over 4 s, 2026-12-31 06:15Z to 2027-01-01 06:15Z (Supabase edge_logs), matched to the event that ended in that second. They are exactly the seven events of that day with more than 150 entries.

| ended     | event                   | entries | tables | call   |
| --------- | ----------------------- | ------- | ------ | ------ |
| 07:55:15Z | Nightly 35K             | 893     | 100    | 18.8 s |
| 05:25:32Z | Prime Time Free Buy     | 425     | 47     | 17.9 s |
| 21:25:39Z | Midday Free Buy         | 542     | 59     | 16.3 s |
| 09:20:55Z | Midnight Free Buy       | 429     | 47     | 13.8 s |
| 01:20:45Z | Afternoon Free Buy      | 444     | 49     | 8.6 s  |
| 17:23:11Z | Morning Free Buy        | 404     | 45     | 7.8 s  |
| 06:38:52Z | 100 Chip Mystery Bounty | 211     | 24     | 6.9 s  |

While it runs it holds rows in `clubs`, `player_stats`, `profiles` and `tournament_bounty_awards` (postgres_logs "still waiting" lines). Hand statistics, Diamond spins, a login streak and bounty picks waited on it.

## The commit half (fixed here)

The statement of the 05:25Z call took 10.5 s; the rest of its 17.9 s is work at COMMIT. `ca_promo_play_through_grants.closed_at` is written with `clock_timestamp()`, so it times that work: 143 grants closed between 05:25:43.9 and 05:25:49, nearly all 31 to 34 ms apart.

`explain (analyze, buffers)` of `fn_ca_promo_profit_event_charge_is_owed` for 20 of those lots: 774 ms and 90,918 pages, 39 ms a lot. Its second branch alone: parallel seq scan of `ca_promo_profit_earning_source_slices`, 4,190 pages, 211,776 rows discarded, 28 ms. Its first branch: 2 pages, 0.1 ms. Table statistics: 11,750 seq scans of the slices against 12,830 retired lots recorded.

## The statement half (measured, open)

`tournament_obligation_events.observed_at` is written with `clock_timestamp()`, so it marks when each step ran.

| step                                                                    | Prime Time, 05:25Z | Nightly 35K, 07:55Z |
| ----------------------------------------------------------------------- | ------------------ | ------------------- |
| start to the last place paid                                            | 0.9 s              | 1.5 s               |
| then to the terminal marks on the debts (bounties or fees, rank, seats) | 6.7 s              | 5.7 s               |
| then to the end of the statement                                        | 2.7 s              | 7.2 s               |

Settling the places is not the slow part: the debts of 125 and 146 places already paid were updated in 0.5 s and 0.6 s.

The last step begins inside `fn_stamp_tournament_terminal_evidence_markers`, which writes `terminal_closed_at` on every player, debt, payout, fee, seat and wallet row of the event, each through the guards of its table. For the Nightly 35K that is about 5,500 rows (893 players, 148 debts, 147 payouts, 1,477 fees, 900 seats, 1,993 wallet rows), so about 1.3 ms a row if nothing else took part. That share is inferred from the row counts, not timed.

Also timed and small: the active player count (2.4 ms), the ladder (32 ms), the wallet evidence reads (36 ms), the canonical receipt (mean 14 ms). The club table counts are guarded and the tables are already closed.

What is missing: a timing of each statement between the last place paid and the terminal marks, and a way to close the evidence rows that does not rewrite each one while players wait.
