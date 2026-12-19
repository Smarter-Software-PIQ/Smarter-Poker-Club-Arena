# A Lightning horse tops up only at its own boundary (2026-12-18)

Lane: lightning game-quality tuning. Owner ruling in force: Dan 2026-12-17 ("LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST") and the 2026-11-10 1/2 Auto Top Up habit (75% of 1/2 horses top up after hands), which is unchanged.

## Measured (production, read-only, 2026-12-18 4:00-6:40 PM CST)

- idle_to_match, median of the per-minute p95: NLH 1/2 Lightning (563279fc) 6.5-8.5 s at 16-18 players; PLO4 .25/.50 Lightning (705270cd) 4.8-5.0 s at 15-17. Alert ceiling 5 s.
- Matcher passes for NLH: one player in TOP_UP_PENDING in most passes.
- `smarter_private.lightning_top_up_intents`, NLH, 2 hours: 510 horse intents, 239 pending 5-90 s before they applied, 35 refused `table_maximum` (asked on a stack that later changed). PLO4 .25/.50: 2 (no 1/2 habit there).

## Why it broke and how

`LightningHandHost.reportSettledBoundary` builds two lists for a settled hand: the players it releases (for auto-rebuy) and the horses to ask about a top-up. The first excluded players a fast or normal fold had already released, as its own comment says; the second (#8045, 2026-10-25) took every horse participant. A horse that folded early is usually dealt into its next hand before the hand it left settles, so its intent pended behind `fn_lightning_player_live_hand`, and `fn_lightning_player_legality` reports TOP_UP_PENDING while an intent pends: when the horse folded its next hand it could not be matched until the hand it had left was over. Fewer legal players per pass lengthens every wait in the pool, a person's included.

## What it does now

One helper, `releasedAtThisBoundary`, decides who a settlement releases, and both lists are built from it. A horse is asked when a hand it played out (or watched its fold out) releases it, with the stack that hand left it; the shortfall is measured then, so a top-up is deferred, never lost. Money still moves only through `fn_lightning_top_up_request` and its guards.

## How it is held

`server/src/lightning/aLightningHorseTopsUpOnlyAtItsOwnBoundary.law.test.ts` fails on the old code (3 of 3) and pins that the boundary report reads the helper and never the participants map. The October test that pinned the old listing (`LightningTopUp.test.ts`) now pins the new rule.

Engine change: rides the next certified three-hourly engine cutover after merge.
