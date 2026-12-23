# Table features cost more without VIP

Owner-approved 2026-12-22 (the VIP plan). Migration `20261223071430`, over `20261223044912`.
**Ships together with the VIP wall.**

| Feature             | VIP Past The Allowance | Without VIP                                   |
| ------------------- | ---------------------- | --------------------------------------------- |
| Rabbit Hunt         | 5                      | 10 (was 5)                                    |
| Time Bank           | 5                      | 15 (was 5)                                    |
| Auto Time Bank      | Included               | 30 a session (was 5 a use)                    |
| Throwable           | 1                      | 10 free a month, then 2 (was 30 free, then 1) |
| Offline Protection  | Included               | 20 a session (was 10)                         |
| Stack In Big Blinds | Free                   | Free (was 5)                                  |

## One price source

Both prices are columns of the `feature_pricing` row: `diamond_cost`, the member price, and
`diamond_cost_without_vip`. `fn_feature_price` picks the one a player pays, and the six
functions that charge or quote read it. `monthly_free_without_vip` holds the free throws.

- `fn_use_throwable_v2` held 30 free and 1 diamond as literals. `ThrowableService` held them again.
- `fn_consume_rabbit_hunt_v2` and its preview fell back to 5 when the row was missing,
  `fn_reveal_rabbit_hunt` to 1. A missing row now charges nobody.
- `vip_tiers_included` (bronze, silver, gold) is dropped. Nothing read it.

The client prints `featureCost(feature, isVIP)`, from the same row.

## What the engine still decides

Not changed here. `server/` is another lane.

- `ServerTableEngineSettlement.ts` `getRabbitHuntCost` (line 641) reads `diamond_cost` and sends it with
  the offer (line 1799) to the whole table. That is the member price. The tile uses it for a VIP
  and reads the other price itself. The charge is right either way. Its fallback of 5 is a copy.
- **Auto time bank and offline protection have no server gate.** The purchase writes a
  `feature_purchases` row that no engine code reads. `ServerTableEngineTurns.ts` (line 2179) takes
  auto time bank from the heartbeat as a preference. So the two session prices are charged by
  the shop only, and "one free use per session" of offline protection cannot be counted yet. Both
  need the engine to read the purchase before this ships.
