# omahaFacingBetOwnRecordPricesBothWays: Authority For The Live Switch

**Evidence NOT MET for PLO5; Evidence NOT MET for PLO4 (2026-12-06): built, not yet graded. The pre-registered bars (plo-lead7-01TLQer8/l15-plo2side/BARS.md, sha256 a30e211f...) have not been run; until the one grade is run and every bar passes for a game, the option is not to be switched on in that game.** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaFacingBetOwnRecordPricesBothWays`). It acts only inside `omahaFacingBetPriorIsPeopleMeasured`'s heads-up turn/river price: inert unless that option is on. Built 2026-12-06 by PLO-OWNER lead-15 worker PLO2SIDE15.

**State: OFF** (release default: no switch row; never switched).

## The Defect It Answers

Every per-opponent read added to the Omaha turn/river facing-bet price after the Nov 27 over-fold order can only turn a fold into a call, and the bet-read record never ages. A person whose recent bets turned value-heavy keeps being called on his older, bluffier record (lead-15 WOO24: the most frequent PLO5 person's called river bets were two pair or worse 14% of the time after Dec 4 evening against 41% before, 3.2 SE). Root cause: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P28.

## What It Does

PLO4/PLO5 cash, heads-up, a PERSON's first wager on the turn or river (never a raise). His dated shown turn/river first bets (the production learner's increments and value class; public showdowns only), each weighted 2^(-age/72 h) against the store's clock, pooled as observed non-value over the people cell's expected, give a Gamma posterior (k 8 at people's measured O/E 1.092) of his ratio to people with a one-standard-deviation band. The people prior is priced again at the band's top and bottom: the served call becomes a fold only where the call loses even at the top; the served fold becomes a call only where it wins even at the bottom; otherwise the decision stands. No draw, no clamp, no cap, nothing keyed to an identity.

## Measurement

Horizon and prior from people only (l15-plo2side/ROOT-CAUSE.md section 2; 28,240 people-present hands Nov 1 - Dec 6, 1,645 shown person turn/river first bets): all persons best 72 h half-life, k 8.

## Grades

Not run. Bars: l15-plo2side/BARS.md (flag-off 0/28,000; cost; both directions and zero raises; the change test on the most frequent person with his record as of each decision; no harm when he bluffed; people without him; synthetic value-only / pure-bluff / switcher bettors; receipt; source law).

## Speed

anOmahaOwnRecordBothWaysIsFast.law.test.ts: one dated-record scan, one people-prior price and one verdict at the band's bound; on/off 1.00 (telemetry off) and 0.99 (on) on 40 real states with a full 400-bet record.

## Limits

The record is per worker; a worker that missed his latest shown bets reads a staler, wider band. The durable fix is the swap of `omahaOwnRecordDatedOf` to the one opponent record (#12717) once it carries dated bets.

## What On Needs

Every bar in BARS.md met for the game, then watch-only bars written before any live data.

## Rollback

Switch row off (fn_ca_horse_option_switch_set); no data to undo.
