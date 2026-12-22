# holdemCashFiveBetJamIsPricedByDepth: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222173907_horse_option_register_cash_five_bet_jam_priced_by_depth`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/cashtwo25/BARS-B.md`, sha256 `27fadfb58dd6dafc321cc930632e11e8cf9f2c8cab5c63168940b33e45495834`), on Horse-only hands with every card known dealt from the first midnight (Chicago) after the build is pinned; one grade, at least 10 full days and 45 changed all-ins, run by the lane lead from `cashtwo25/RUN-GRADE-B.sh`. Nothing here claims MET.

Built 2026-12-22 by lane lead-24 worker cashtwo25 from the independent check of the week's cash audit (`cashkinds25/REPORT.md`, kind 6). Root cause: `docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md`.

## What It Does

No Limit Hold'em cash (table and Lightning), one board, preflop, 3 or more dealt in; not All-In-Or-Fold, no straddle, no bomb pot. One node: the Horse is heads-up against a 4-bet that is NOT all in and can still raise (code: `HorseHoldemCashFiveBetJam.ts`; `HorseLogic.holdemCashFiveBetJamAnswer` hands the price to the preflop range play, `HorsePreflop.ts` reads it at the two places a hand moves all in facing a 4-bet).

1. **The 4-bettor's public record**: the stored floor-wide profile the decision carries (`HorseMind.publicRingVpipOf`: the long window of his ring-table rows). Under 20 straight hands, or a looseness (VPIP hands + 16 x the table size's starting guess) / (hands + 16) of 0.42 or more, the decision passes through: the table below is the Horses' own play and no Horse on record reaches 0.42 (largest 0.418 over 2,330 stored rows on 2026-12-22; 69% of people at tables stand above it).
2. **The three prices**, in chips from the decision on. Fold: 0. All in: fold share x pot + (1 - fold share) x (equity against the hands that continue x the final pot less fees - the all in). Call: realization x equity against the whole 4-bet range x the pot after the call less fees - the call. The 4-bet range is the measured share of each hand class at that depth (bands 0-100, 100-175, 175-275, 275+ big blinds, each pulled toward all depths with 20 pseudo 4-bets, read between band centres) with the Horse's two cards removed exactly; the fold share and the continuing range are his measured answer to a 5-bet all in by class; realization is 0.263, what calls of a 4-bet turned of their raw equity into chips.
3. **The answer**: where the preflop bar says all in and the all in is not the best of the three, the Horse calls or folds as the price names. A hand the bar does not move all in is not touched, whatever the price says.

Aces are never moved (owner ruling: aces get the stack in before the flop whenever they can). Kings and aces in fact move all in by the premium rule (`holdem_premium_preflop_raise`), after this node, and this option does not reach it. A loose, thin or unknown 4-bettor, a heads-up table, a 4-bet that is all in (the node of `holdemCashPreflopAllInCallIsPriced`), a third player, tournaments and every other game pass through.

## Prior anchor

- Baseline: the engine's existing preflop answer (the fixed 4-bet and 5-bet bars), kept at every node the option does not price and for every hand the bar does not move all in.
- Population weight: `HorseHoldemCashFourBetRanges.json`, the Horses' own 4-bets that were not all in, 2026-12-04 to 2026-12-21 (Chicago): 2,613 4-bets by depth band, 305 answered all-ins, 380 calls. A depth band is pulled toward all depths with 20 pseudo 4-bets; a class's answer toward all classes with 20.
- Own record: the 4-bettor's stored public VPIP decides only whether the measured range applies to him; his own shown 4-bets are not read (too few exist to read).
- No unshown cards: the table is a population count built offline from Horses' own dealt cards; at a decision the engine reads public actions, stacks, the public record and the deciding Horse's own cards.

## Evidence

Not graded. Development figures (Horse-only hands, every card known, 2026-12-04 to 2026-12-21; the hands that found the option, never grade evidence): 301 all-ins at the node; the price removes 89 (all become folds), which were worth -27.7 +/- 9.6 big blinds each as played; queens and ace-king at 100 big blinds or deeper -22.4 +/- 8.6 (n 79); 3 removed under 100 big blinds; the 212 it keeps were worth +97.3. Fitted on one half of the window and judged on the other: -8.7 +/- 15.1 (n 32) and -39.4 +/- 12.5 (n 56). The 4-bettor never folded to the all in (0 of 305). Calls of the 4-bet were worth -12.6 +/- 4.8 (n 376). People: 13 4-bets at the node in the window, 2 answered all-ins, no range; the option stands down on 69% of people at tables by their public record.

Not proven: that the call is below the fold for queens between 100 and 175 big blinds (their 31 calls there were worth +38.5 +/- 12.4 while the pooled realization prices the call under 0); what people's 4-bets hold.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded node decisions of its window through the pinned build; no audited set holds this node)

## Tests

`server/src/engine/aHoldemCashFiveBetJamIsPricedByDepth.law.test.ts` and `server/src/engine/aDepthRuleOfOneFormatIsDeclaredForTheOther.law.test.ts`.
