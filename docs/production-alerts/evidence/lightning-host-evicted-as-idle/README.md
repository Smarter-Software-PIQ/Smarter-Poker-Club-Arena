# lightning-host-evicted-as-idle (alerts 465918, 465919)

Read from production on 2026-12-30, 23:14 to 23:18 UTC. Read-only. Table `160a17ed-7493-46ab-83e2-1b8bff62fad2`, game `f26f6efa-2470-49e7-8e96-6128f4d0cdb5`.

| time (UTC, December 30) | what                                                                                    | read from                            |
| ----------------------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| 07:14:56.08             | the last seated player leaves (`pool_player_left`, `anchor_seat_left`)                  | `cash_cluster_events`                |
| 07:18:00 to 07:18:10    | one `release_table_leases_v2` call; no claim until 07:20:20                             | API gateway log                      |
| 07:18:04 to 07:18:06    | hands 63836279, 63836291, 63836297 voided, `host_lease_lost`                            | `lightning_hand`                     |
| 07:18:04 and 07:18:05   | hands 63836307 and 63836304 finished, results kept, `host_lease_lost_before_settlement` | `lightning_unsettled_hands`          |
| 07:18:04 to 07:20:50    | each kept hand asked for 8 times; none settled                                          | same, and the gateway log            |
| 07:21:15                | both voided and alerted                                                                 | `lightning_hand`, `financial_alerts` |

187 seconds pass between the last player leaving and the first lost hand: the 180 second idle limit plus the sweep's own interval.

**Not proved.** The engine log, which prints the eviction, cannot be reached from a cloud session. The cause rests on the timing, on the lease being released by the engine itself, and on the table staying closed afterwards: the sweep leaves a table closed on purpose, while a crash recovery opens it again.

**A similar loss that this may not explain.** On December 28 four hands on table `019b8da5` were voided with `host_lease_lost` at 07:19:39, seven minutes after its last recorded player left. Someone watching the table would delay the sweep; that was not recorded.

**Owed.** Hand 63836304: player `b4cd2cf5` won 3.00 having put in 1.00. Hand 63836307: player `3a214221` won 2.00 having put in 1.50.
