# holdemCashFiveBetJamIsPricedByDepth: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222173907_horse_option_register_cash_five_bet_jam_priced_by_depth`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/cashtwo25/BARS-B.md`, sha256 `27fadfb58dd6dafc321cc930632e11e8cf9f2c8cab5c63168940b33e45495834`), on Horse-only hands with every card known dealt from the first midnight (Chicago) after the build is pinned; one grade, at least 10 full days and 45 changed all-ins, run by the lane lead from `cashtwo25/RUN-GRADE-B.sh`. Nothing here claims MET.

Built 2026-12-22 by lane lead-24 worker cashtwo25 from the independent check of the week's cash audit (`cashkinds25/REPORT.md`, kind 6). Root cause: `docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md`.

## What It Does

No Limit Hold'em cash (table and Lightning), one board, preflop, 3 or more dealt in; not All-In-Or-Fold, no straddle, no bomb pot. One node: the Horse is heads-up against a 4-bet that is NOT all in and can still raise (code: `HorseHoldemCashFiveBetJam.ts`; `HorseLogic.holdemCashFiveBetJamAnswer` hands the price to the preflop range play, `HorsePreflop.ts` reads it at the two places a hand moves all in facing a 4-bet).

1. **The 4-bettor's public record**: the stored floor-wide profile the decision carries (`HorseMind.publicRingVpipOf`: the long window of his ring-table rows). Under 20 straight hands, or a looseness (VPIP hands + 16 x the table size's starting guess) / (hands + 16) of 0.42 or more, the decision passes through: the table below is the Horses' own play and no Horse on record reaches 0.42 (largest 0.418 over 2,330 stored rows on 2026-12-22; 69% of people at tables stand above it).
2. **The three prices**, in chips from the decision on. Fold: 0. All in: fold share x pot + (1 - fold share) x (equity against the hands that continue x the final pot less fees - the all in). Call: realization x equity against the whole 4-bet range x the pot after the call less fees - the call. The 4-bet range is the measured share of each hand class at that depth (bands 0-100, 100-175, 175-275, 275+ big blinds, each pulled toward all depths with 20 pseudo 4-bets, read between band centres) with the Horse's two cards removed exactly; the fold share and the continuing range are his measured answer to a 5-bet all in by class; realization is 0.263, what calls of a 4-bet turned of their raw equity into chips.
3. **The answer**: where the preflop bar says all in and the all in is not the best of the three, the Horse calls or folds as the price names. A hand the bar does not move all in is not touched, whatever the price says.

Aces and kings are never moved. Aces: owner ruling, they get the stack in before the flop whenever they can. Kings: the premium rule (`holdem_premium_aggression`) moves them all in whenever the bar only calls (17 of 45 recorded kings all-ins came that way, 28 from the bar), so a price read at the bar alone would make their answer depend on the seed; and past 275 big blinds, the only depth where the price would fold them, the measurement does not clear its error (-99.7 +/- 69.3, 7 decisions). A loose, thin or unknown 4-bettor, a heads-up table, a 4-bet that is all in (the node of `holdemCashPreflopAllInCallIsPriced`), a third player, tournaments and every other game pass through.

## Prior anchor

- Baseline: the engine's existing preflop answer (the fixed 4-bet and 5-bet bars), kept at every node the option does not price and for every hand the bar does not move all in.
- Population weight: `HorseHoldemCashFourBetRanges.json`, the Horses' own 4-bets that were not all in, 2026-12-04 to 2026-12-21 (Chicago): 2,613 4-bets by depth band, 305 answered all-ins, 380 calls. A depth band is pulled toward all depths with 20 pseudo 4-bets; a class's answer toward all classes with 20.
- Own record: the 4-bettor's stored public VPIP decides only whether the measured range applies to him; his own shown 4-bets are not read (too few exist to read).
- No unshown cards: the table is a population count built offline from Horses' own dealt cards; at a decision the engine reads public actions, stacks, the public record and the deciding Horse's own cards.

## Evidence

Not graded. Development figures (Horse-only hands, every card known, 2026-12-04 to 2026-12-21; the hands that found the option, never grade evidence).

Both actions valued on the same decisions: at EVERY queens or ace-king decision of the node at 100 big blinds or deeper, whatever the Horse did, the all in is worth what the two actual hands make it (the 4-bettor continued 305 of 305) and the fold is 0. All in minus fold: queens -34.9 +/- 7.5 big blinds (n 141; by half of the window -48.0 +/- 10.3 and -19.0 +/- 9.5), ace-king -29.4 +/- 4.9 (n 229; -24.1 +/- 5.7 and -35.6 +/- 8.0). The valuation checked on the all-ins really played: realised minus valued -1.1 to -2.7 big blinds by hand, in proportion to the equity, which is the size of the table's fees (left out of that check, in the option's price). The option's own table price against realised: aces +4.0 +/- 1.9, kings -7.6 +/- 10.9, queens +5.7 +/- 8.9, ace-king +5.2 +/- 7.8.

The option folds 79 played all-ins (queens and ace-king), worth -21.7 +/- 8.6 big blinds each as played (halves -30.8 +/- 12.1 and -6.9 +/- 11.9: the same sign, the second not significant alone). All 42 of the queens and ace-king all-ins of Dec 14 to Dec 21 that have a decision record came from the preflop bar the option gates. People: 13 4-bets at the node in the window, 2 answered all-ins, no range; the option stands down on 69% of people at tables by their public record.

NOT PROVEN: call against fold. The call is priced at the pooled realization (about -7 for queens), but the queens calls really played were worth +36.4 +/- 13.7 at 100-175 big blinds (n 30) and -38.9 +/- 16.5 deeper (n 55): folding beats the all in, whether calling beats folding at 100-175 is open. Also not proven: what people's 4-bets hold.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded node decisions of its window through the pinned build; no audited set holds this node)

## Tests

`server/src/engine/aHoldemCashFiveBetJamIsPricedByDepth.law.test.ts` and `server/src/engine/aDepthRuleOfOneFormatIsDeclaredForTheOther.law.test.ts`.

## Off Status

- Off status: needs a test. Its one grade is cashtwo25/RUN-GRADE.sh (bars BARS-B.md), on hands dealt from 2026-12-24; the lane lead sets the end of the window.
