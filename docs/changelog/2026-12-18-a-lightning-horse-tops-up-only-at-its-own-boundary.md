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

## Second fix on this branch: a Lightning horse is steered by the window it is judged by

Measured by the refill lane (read-only, 2026-12-18 4:10-6:25 PM CST): about 90% of pool departures are the pool VPIP judge's evictions (PLO4 140 of 153 closed sessions, NLH 62 of 71); median PLO sitting 11 minutes. That is both the pool losing players mid-evening and an unrealistic session length.

Why it broke: `LightningHorseVpipLedger` (2026-11-18/19) was written while no pool judge existed and said that when one was built the Horse's line "must then follow the judge's mode". The judge arrived four days later (#11766: 25% over a rolling 30 eligible hands, 10 grace) and the Horse's floor input kept the table's ten-hand window (`vpip_window` 10 on both ruled games). A Horse steered over ten hands is evicted over thirty.

Now: `LightningHandHost.horseVpipFloorFor` passes the judge's own policy (`resolveLightningPoolVpipPolicy`, the reader `evaluatePoolVpipFloor` uses) to `lightningHorseVpipFloorInput`; with the judge switched off for a pool the table window stands. Held by `aLightningHorseIsSteeredByThePoolJudgesWindow.law.test.ts` (3 of 5 fail on the old code; the other two pin the judge's contract). The steering itself (`lightningVpipFloorLimpOnly`) is a Horse option registered on_shadow and not in the active runtime settings on production (read 2026-12-18): switching it on belongs to the Horse option owners, one option at a time, and is requested in the coordination inbox. Until then this change is inert in production and corrects the window the moment the option is on.
