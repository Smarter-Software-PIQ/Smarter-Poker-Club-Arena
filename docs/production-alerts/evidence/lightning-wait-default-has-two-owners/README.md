# lightning-wait-default-has-two-owners (alerts 466700, 466701)

Read from production on 2026-12-31, 21:05Z to 21:12Z.

- The alert: NLH .25/.50 Lightning (`b3c63129`), legs `idle_to_match` and `fast_fold_to_next_hand`, 18 players held in each of the three windows judged.
- `fn_lightning_config` sent `alert_latency_wait_min_pool` = 18 for that game. `fn_lightning_latency_wait_min_pool('{"handedness":6}')` answered 24. Both .50/1 games carry their own number, 25.
- The server's own legs were normal in those minutes: `fold_ack` p95 2 to 3 ms, `ack_to_idle` 172 to 200 ms, `match_to_hand` 290 to 315 ms.

One-minute windows with at least 20 waits, 40 hours to 21:10Z, all three games, by players held through the window:

| players held | windows | `idle_to_match` p95 over 5,000 ms |
| ------------ | ------- | --------------------------------- |
| 18           | 1,618   | 1,514 (94%)                       |
| 24           | 454     | 342 (75%)                         |

The wait has been level since December 22 (daytime median p95 7.0 to 8.7 s), so nothing got slower on December 31.

**What this does not settle:** a pool of 24 is also over the ceiling most of the time. In November 16 to 24 players gave a median of 3.9 s (`20261119174500`). Whether 5,000 ms is still the right ceiling, or the wait itself should be shortened, belongs to the Lightning lane. What people meet is watched separately by `person_experience`.

The scratch test rebuilds the production body exactly: the December 3 schema copy (`cd7233c7...`), patched by `20261221174128`, gives `ea9d523a...`, the live md5. This file then gives `46968006...`.
