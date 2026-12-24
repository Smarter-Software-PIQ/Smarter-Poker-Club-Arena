# holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by `supabase/migrations/20261222070034_horse_option_register_short_first_in_priced_v_small_open.sql` (2026-12-22). Never on, never in shadow, not graded. One build, one grade, on hands dealt from 2026-12-24 00:00 Chicago with an END no earlier than 2026-12-31 00:00 Chicago (lane `firstin24/job`, run by the lane lead through the lane's grade guard). Bars: lane record `plo-lead16-01BNteGa/firstin24/BARS-A.md` (sha256 `bbb904d84bcc8786ecb8fc60eeea0af52f6696d1ecbcd098fb5044b379422d7a`), written before the code and before any hand of the grade window existed. `BARS-AMEND-1.md` (sha256 `8117e00fbce6a04282a413a1bc7260fef2ad2810a25649afab03a558be36f259`), written 2026-12-22 after a full run of the grade on seen hands and before the window opened, corrects how the grade values kept shoves, matches opens and judges scope; the option code did not change. `BARS-AMEND-2.md` (sha256 `255b208f578e4f383c12dc090cf1185adacb7565d3bca73206bd87e336a1710b`), written the same day on the lead's order, charges the 0.045 bb drift of the all-in price between the two halves of the fitting week against the option in every bar that reads that price, and stops the switch-on for a look if the real finishes are more than two standard errors below the played action. No live shadow sample is evidence for it (lane rule). This file does not switch anything on and claims no evidence: Evidence NOT MET until the grade says otherwise.

Built 2026-12-22 by PLO lead-24 worker firstin24 (branch `agent/plo-lead24/firstin24`). Standing rulings it keeps: no open shove of 20-35 bb from early position (it never adds a shove), tournament Horses are not passive (every change enters the pot with a raise), short stacks understand their value and position (priced by seat, depth, cover, prize money and knockout heads; nothing within 2% of the money, where it has no proof), no blanket rule, and whether a player is a person never decides (no label is read).

## Why

Measured on every No Limit Hold'em tournament hand dealt 2026-12-14 to 2026-12-21 (376,161 hands, 787,393 first-in decisions of Horses), luck-adjusted chips, group means, errors clustered by player:

- The finding this started from (a small open at 10-15 bb where the shove is worth more: 163 hands, 257 bb) is NOT confirmed on all hands. With the hand class held fixed, shoves just under the 12 bb seat cap against small opens just over it differ by +0.10 +/- 0.06 bb (n 9,423 and 9,515). No early-seat shove at 12-15 bb is ever played, so nothing is built there.
- The other direction is large. A Horse that covers everyone behind, from the cutoff, the button or the small blind, shoves weak hands into 10-20 bb stacks. The same class opened small in the same cell earned 1.02 +/- 0.10 bb more (n 1,543 shoves of 8 days, 11 with a person live): button +1.34 +/- 0.14, cutoff +0.70 +/- 0.22, small blind +0.49 +/- 0.16. The shoves it keeps are right (open - shove -0.12 +/- 0.12, n 1,092).
- The reverse (a small open that should shove) is +0.32 +/- 0.26: not proven, not built.
- Cause in source: `docs/horse-root-causes.d/a-short-stack-first-in-never-priced-the-small-open.md`.

## What It Does

Where the finished preflop answer is an all in (or a raise of at least 80% of the effective stack), the Horse was folded to, covers every live player behind and sits in the cutoff (to 15 bb), on the button or in the small blind (to 20 bb), it is compared with a 2.2 bb open and becomes that open only where the class was really played both ways there, the open beats the shove by more than two standard errors of the two prices, and the open is worth at least the fold. A shove a bounty-head option made stands.

The price (`server/src/engine/HorseHoldemFirstInShortStackPrice.ts`, table `HorseHoldemFirstInShortStackPrice.data.ts`, fit `server/scripts/holdem-first-in-short-stack-fit`): chips against folding of really played opens (n 87,306) and shoves (n 64,186) by hand class, seat, effective depth and cover, with their error; the shares of the outcomes, so that once entry is closed the same chips are valued as prize money by the exact Malmuth-Harville quadrature of the short-stack open-jam option; the knockout head of a covered player for the share of hands that win his stack. While entry is open chips are the value. It stands aside with a declared reason (`FIRST_IN_WHY_NOT`): satellite, All-In-Or-Fold, no trusted context, no ante, two dealt, within 2% of the money or on the bubble, outside 10-25 bb, never played here, no readable head, no legal raise.

Order with the other first-in options, on the finished answer (`HorseLogic.firstInShovePricedAgainstTheOpen`, `firstInFoldPricedAgainstTheOpen`): the shove against the open first (holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen), then holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost may fold a remaining shove, then the fold against the open (holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen). With all three on the answer is the best of the three prices.

Constants (all in `docs/horse-prize-pressure-thresholds.json`): `FIRST_IN_MIN_BB` 10, `FIRST_IN_MAX_BB` 25, `FIRST_IN_OPEN_BB` 2.2, `FIRST_IN_ERRORS` 2, `FIRST_IN_NEAR_MONEY_SHARE` 0.02, `FIRST_IN_SHOVE_SHARE` 0.8.

Receipts: `holdem_tournament_first_in_shove_v_open_unpriced_seen`, `holdem_tournament_first_in_shove_v_open_kept_seen`, and the per-hand rule receipt `holdem_tournament_first_in_shove_became_the_open` on exactly the changed decisions (all in -> 2.2 bb raise).

## Prior anchor

- Baseline: really played first-in opens and shoves of the whole Horse population against everyone who was behind them.
- Population weight: every played hand counts once; errors are clustered by player.
- Own record: none; no player's history or label is read.
- No unshown cards: the fit reads the acting Horses' own classes only; the engine reads only the deciding Horse's own cards.

## Evidence

Not graded. Seen data only (cross-fitted: prices from half the events, decisions and results from the other half): 1,543 shoves become opens in 8 days (193 a day), +1.02 +/- 0.10 bb each, valued on really played opens of the same class and cell. Real finishes over the same 8 days have no power (standard error 5 to 18 hundredths of a percent of the prizes against an expected gain of 2 to 3) and prove nothing either way. The price held out by event is inside 0.10 bb + 2 standard errors in every class of 300 or more hands by size, seat, stage, hand type and bounty.

## Replay

- Replay: NOT RUN (the one grade replays the window's first-in nodes, seeds 1, 7, 42)

## Tests

`server/src/engine/aShortStackFirstInPricesAllThree.law.test.ts`: every first-in short-stack spot carries three finite prices or a declared reason; the engine's price equals the fit's on 48 random spots; off is off; on, only all in -> 2.2 bb raise, the receipt on exactly the changed decisions; nothing facing a raise, at a cash table, in a satellite or within 2% of the money; nothing inside two standard errors; no early seat and no covered late seat is compared where it was never played; the pair with the shove-to-fold option; determinism, no clock population, cost at most 1.5x.

## Off Status

- Off status: booked 2026-12-31. firstin24/job: one build, one grade, on hands dealt from 2026-12-24 with an end no earlier than this date.
