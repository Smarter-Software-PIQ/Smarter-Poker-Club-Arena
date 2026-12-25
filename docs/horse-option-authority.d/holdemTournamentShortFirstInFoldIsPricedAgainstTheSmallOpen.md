# holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261222070034_horse_option_register_short_first_in_priced_v_small_open.sql` (2026-12-22). Never on, never in shadow, not graded. One build, one grade, on hands dealt from 2026-12-24 00:00 Chicago with an END no earlier than 2026-12-31 00:00 Chicago (lane `firstin24/job`, run by the lane lead through the lane's grade guard). Bars: lane record `plo-lead16-01BNteGa/firstin24/BARS-B.md` (sha256 `5e5ea15a4521db918a973ba2106a23ff0b32904e203e79dde7d8064524550aaf`), written before the code and before any hand of the grade window existed. `BARS-AMEND-1.md` (sha256 `8117e00fbce6a04282a413a1bc7260fef2ad2810a25649afab03a558be36f259`), written 2026-12-22 after a full run of the grade on seen hands and before the window opened, corrects how the grade values kept shoves, matches opens and judges scope; the option code did not change. `BARS-AMEND-2.md` (sha256 `255b208f578e4f383c12dc090cf1185adacb7565d3bca73206bd87e336a1710b`), written the same day on the lead's order, gives under the gun, lojack and hijack their own cell (200 valued changes, open less fold above two standard errors, kept folds worth less than changed ones). If only that cell fails, the verdict is MET OUTSIDE EARLY SEATS: the option may not be switched on as built, and the follow-up is a new default-OFF option without those seats, with its own bars and grade. Real finishes more than two standard errors below the played action, in the window or pooled with the fitting week, stop the switch-on for a look. No live shadow sample is evidence for it (lane rule). This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-22 by PLO lead-24 worker firstin24 (branch `agent/plo-lead24/firstin24`). Standing rulings it keeps: no open shove of 20-35 bb from early position (it never adds a shove), tournament Horses are not passive (every change enters the pot with a raise), short stacks understand their value and position (priced by seat, depth, cover, prize money and knockout heads; nothing within 2% of the money, where it has no proof), no blanket rule, and whether a player is a person never decides (no label is read).

## Why

Measured on every No Limit Hold'em tournament hand dealt 2026-12-14 to 2026-12-21 (376,161 hands, 787,393 first-in decisions of Horses), luck-adjusted chips, group means, errors clustered by player:

- Folds first in at 10-25 bb of hands that other Horses really open in the same seat, depth and cover: the open earned 0.75 +/- 0.04 bb over folding on the classes this option changes (10,749 folds of 8 days, 109 with a person live): under the gun +0.26 +/- 0.08, lojack +0.30 +/- 0.10, hijack +0.69 +/- 0.11, cutoff +0.55 +/- 0.12, button +0.79 +/- 0.10, small blind +1.26 +/- 0.15.
- **Under the gun, lojack and hijack are NOT proven.** Their gain rests only on matched opens of other Horses. The floor that needs no matching (how often everybody folds, counting the whole open lost whenever anyone continues) is +0.17 +/- 0.05 bb above folding from the cutoff, button and small blind, but -0.38 +/- 0.04 bb from the early seats, so it does not settle them. The grade does.
- Who opens a marginal hand is the Horse's style, not a better spot: those opens earn the same for the tightest quarter of Horses (+0.51 +/- 0.09) and the loosest (+0.59 +/- 0.08).
- A covered Horse never opens small from the cutoff at 10-15 bb or from the button and small blind at 10-20 bb: no evidence, nothing built there. Opens that should fold: 62 seen, -0.01 +/- 0.64: nothing to build.
- Cause in source: `docs/horse-root-causes.d/a-short-stack-first-in-never-priced-the-small-open.md`.

## What It Does

Where the finished preflop answer is a fold, whoever made it (the push/fold chart, the opening bars or the option that turns a losing shove into a fold), and the Horse was folded to with 10-25 bb effective, the fold is compared with a 2.2 bb open and becomes it only where the class was opened at least 10 times and at least 15% of the time in that cell and the open beats the fold by more than two standard errors of its price. The fold is valued at the whole stack behind, with no waiting charge, which leans to the fold.

The price (`server/src/engine/HorseHoldemFirstInShortStackPrice.ts`, table `HorseHoldemFirstInShortStackPrice.data.ts`, fit `server/scripts/holdem-first-in-short-stack-fit`): chips against folding of really played opens (n 87,306) and shoves (n 64,186) by hand class, seat, effective depth and cover, with their error; the shares of the outcomes, so that once entry is closed the same chips are valued as prize money by the exact Malmuth-Harville quadrature of the short-stack open-jam option; the knockout head of a covered player for the share of hands that win his stack. While entry is open chips are the value. It stands aside with a declared reason (`FIRST_IN_WHY_NOT`): satellite, All-In-Or-Fold, no trusted context, no ante, two dealt, within 2% of the money or on the bubble, outside 10-25 bb, never played here, no readable head, no legal raise.

Order with the other first-in options, on the finished answer (`HorseLogic.firstInShovePricedAgainstTheOpen`, `firstInFoldPricedAgainstTheOpen`): the shove against the open first (holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen), then holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost may fold a remaining shove, then the fold against the open (holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen). With all three on the answer is the best of the three prices.

Constants (all in `docs/horse-prize-pressure-thresholds.json`): `FIRST_IN_MIN_BB` 10, `FIRST_IN_MAX_BB` 25, `FIRST_IN_OPEN_BB` 2.2, `FIRST_IN_ERRORS` 2, `FIRST_IN_NEAR_MONEY_SHARE` 0.02, `FIRST_IN_SHOVE_SHARE` 0.8.

Receipts: `holdem_tournament_first_in_fold_v_open_unpriced_seen`, `holdem_tournament_first_in_fold_v_open_kept_seen`, and the per-hand rule receipt `holdem_tournament_first_in_fold_became_the_open` on exactly the changed decisions (fold -> 2.2 bb raise).

## Prior anchor

- Baseline: really played first-in opens and shoves of the whole Horse population against everyone who was behind them.
- Population weight: every played hand counts once; errors are clustered by player.
- Own record: none; no player's history or label is read.
- No unshown cards: the fit reads the acting Horses' own classes only; the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen data only (cross-fitted: prices from half the events, decisions and results from the other half): 10,749 folds become opens in 8 days (1,344 a day), +0.75 +/- 0.04 bb each, valued on really played opens of the same class and cell. Real finishes over the same 8 days have no power (standard error 5 to 18 hundredths of a percent of the prizes against an expected gain of 2 to 3) and prove nothing either way; for this option the prize line leans down (-7.1 +/- 3.5, n 22,765, not explained by the Horse's style) while the cash rate leans up (+0.7 +/- 0.6 points): an open risk the grade reads again on fresh hands. The price held out by event is inside 0.10 bb + 2 standard errors in every class of 300 or more hands by size, seat, stage, hand type and bounty.

## Replay

- Replay: NOT RUN (the one grade replays the window's first-in nodes, seeds 1, 7, 42)

## Tests

`server/src/engine/aShortStackFirstInPricesAllThree.law.test.ts`: every first-in short-stack spot carries three finite prices or a declared reason; the engine's price equals the fit's on 48 random spots; off is off; on, only fold -> 2.2 bb raise, the receipt on exactly the changed decisions; nothing facing a raise, at a cash table, in a satellite or within 2% of the money; nothing inside two standard errors; no early seat and no covered late seat is compared where it was never played; the pair with the shove-to-fold option; determinism, no clock population, cost at most 1.5x.

## Off Status

- Off status: booked 2026-12-31. firstin24/job: one build, one grade, on hands dealt from 2026-12-24 with an end no earlier than this date.
