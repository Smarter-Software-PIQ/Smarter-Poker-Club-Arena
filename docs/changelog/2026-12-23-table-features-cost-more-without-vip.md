# Table features cost more without VIP

Owner-approved 2026-12-22 (the VIP plan). Migration `20261223071430`, over
`20261223065216`, which answers who is VIP.
**Ships together with the VIP wall.**

| Feature             | VIP Past The Allowance | Without VIP                                   |
| ------------------- | ---------------------- | --------------------------------------------- |
| Rabbit Hunt         | 5                      | 10 (was 5)                                    |
| Time Bank           | 5                      | 15 (was 5)                                    |
| Throwable           | 1                      | 10 free a month, then 2 (was 30 free, then 1) |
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

## Who pays which

The member price belongs to the VIP card (owner, 2026-12-23). A free week or an all-access pass
opens the features and carries its own allowance; past it the player pays the price without VIP.
`fn_feature_price` asks `fn_vip_entitlement`, the one answer to who is VIP.

## Auto time bank and offline protection are not sold

They were priced at 5 and 10 diamonds, and the purchase did nothing: no function and no engine
code read it. Nobody had bought either. Every player has both. Their price rows are deleted, so
the server refuses the purchase before it debits or records anything, and the screens show them
as included.

## What the engine still decides

Not changed here. `ServerTableEngineSettlement.ts` `getRabbitHuntCost` reads `diamond_cost` and
sends it with the offer to the whole table. That is the member price. The tile uses it for a VIP
and reads the other price itself. The charge is right either way.
