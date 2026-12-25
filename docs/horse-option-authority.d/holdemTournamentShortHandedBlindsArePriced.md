# holdemTournamentShortHandedBlindsArePriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261210111644_horse_option_register_short_handed_blinds_priced`. **Evidence NOT MET** for switch-on: its one grade failed four bars (below).

Built 2026-12-10 by PLO lead-17 worker nlh-hu (branch `agent/plo-lead17/nlh-hu`, stacked on `agent/plo-lead17/nlh-rejam2`, PR #13073) from AUDIT2 section D (nlh-phase2): heads-up, the Horse big blind facing a raise folded 53% at 12bb and deeper (n 62) and 81% under 12bb (n 32) where the price asks about 25-30% equity; three-handed, the small blind first in folded 57% at 12-20bb (n 93) against chip Nash about 35%.

## Root Cause (at the source)

Replayed with every receipt on 1,707 heads-up big-blind nodes and 1,075 three-handed small-blind nodes (every NLH tournament hand dealt to three or fewer, 2026-12-06 06:00Z to 2026-12-10 06:00Z, production switch rows plus blind defence and the re-jam successor):

- Heads-up big blind facing one non-all-in raise at 25bb or less: answered by `HorsePreflop`'s short-stack node (12bb or less, the M zones, the short-handed zone), a jam over a FIXED strength bar (`jamCallThresh` 0.72; V77 only ever raises it, never lowers it for a heads-up opener who opens most hands) or a fold. There is no call branch and no price: the same jam-or-fold node `holdemTournamentBlindDefenceIsPriced` replaced three-or-more-handed. Off: fold 180 of 211 (85%) at 12bb or less, 321 of 603 (53%) at 12-25bb; deeper the big blind folds 11-16% (not a leak).
- Three-handed small blind first in past the push/fold zone: answered by the V70 open chart's three-handed row (`OPEN_TARGET_THREE`, one width at every depth, a deep-stack chart reused at 12-40bb): fold 92 of 208 (44%) at 12-20bb, 205 of 509 (40%) at 20-40bb.
- Why `holdemTournamentHeadsUpBigBlindDefenceIsPriced` looked as if it did not fix it: on these heads-up nodes it does move the fold (85% to 27% at 12bb or less), but its grade's direction bar pooled every big blind facing a raise at every table size, where heads-up nodes are a small minority of has_human data; its scope also ends at 25bb. Its code stays as it is (a record).

## What It Does

Inside `HorseHoldemTournamentRaiseDefenceWiring` and after it (the heads-up option inside its 25bb, the committed raise, blind defence and the re-jam call keep their nodes), no-limit hold'em tournaments, two cards, preflop, not All-In-Or-Fold:

- (a) two dealt, the big blind facing the small blind's one non-all-in raise at any depth: the priced best of fold / call / jam (`server/src/engine/HorseHoldemTournamentShortHanded.ts`). His range is the top of the strength order at his measured open-raise share for the depth (`HU_OPEN_RAISE_SHARE`: each player counted once, 118-195 players per cell, top player at most 3.5% of a cell), moved by his own first-in raise record only where it is more than two standard errors from the population's. The call is valued at the repo's self-play out-of-position realisation; the jam against his chip-EV best-response call of the Horse's own jam range (the fixed point, found by bisection on his call along the strength order), moved by his own fold-to-re-raise record only past two standard errors. Losses are weighted by `payJumpBubbleFactor` where the node carries a pay jump. The engine's non-all-in re-raise is kept.
- (b) three dealt, the small blind first in (the button folded): the engine's fold becomes the jam where the jam beats folding against the big blind's best-response call. Raises, limps and jams of the engine are kept.

Pure arithmetic, public actions and the Horse's own cards only, no random draw. Receipts `holdem_tournament_short_handed_*`. Off: byte-identical in every state of the other options.

## Prior anchor

- Baseline: equilibrium. The jam is priced against the opponent's chip-EV best-response call of the Horse's own jam range (the fixed point, found by bisection on his call; `solveSpot`), so no fold he does not have is assumed; the call is priced at its break-even with the repo's self-play out-of-position realisation; losses carry `payJumpBubbleFactor` where the node has a pay jump.
- Population weight: the measured heads-up open-raise share (`HU_OPEN_RAISE_SHARE`) sets only the width of the opener's range, each player counted once (the mean of every player's own share, 118-195 players per cell, no player above 3.5% of a cell); it is not separately reduced when that population is on the exploitable side, because the price itself is the best response above, never a fitted fold rate.
- Own record: his own first-in raise record replaces the population width, and his own fold-to-re-raise record moves the fold share off the best response, each only where it is more than two standard errors from the population's.
- No unshown cards: the width is measured from public actions only (no cards read); at decision time the rule reads the public state, his public record and the deciding Horse's own cards.

## Evidence (one grade, bars hashed before any replay of the option)

Lane record `plo-lead16-01BNteGa/nlh-hu/`: `BARS.md` (sha256 `582ba046...3f0eb73c02`), `GRADE.md`, `LOG.md`. Build `f098bd48be`. Grade slice G: every NLH tournament hand dealt to three or fewer, 2026-12-10 00:00-05:34 Chicago (274 hands, 72 heads-up big-blind and 62 three-handed small-blind nodes, no person). Both arms play blind defence and the re-jam successor.

| bar                                       | result                                                                                                                                                     |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B0 flag-off                               | 0 differences on 14,206 replay nodes x 6 option states; repo flag-off check 0 of 7,136 PASS                                                                |
| B1 scope                                  | 40 changes, all preflop, all in scope, 0 errors PASS                                                                                                       |
| B2 heads-up big blind <= 12bb fold        | 73.1% -> 23.1% (n 26), band 15-45% PASS                                                                                                                    |
| B2b three-handed small blind 12-20bb fold | 33.3% -> 8.3% (n 12), band 25-45% FAIL                                                                                                                     |
| B3 chips, all changes                     | +0.915 +/- 0.343 bb (n 40) PASS                                                                                                                            |
| B3h heads-up big blind                    | +0.468 +/- 0.345 (n 33) FAIL                                                                                                                               |
| B3s three-handed small blind              | +3.03 +/- 0.69 (n 7) thin                                                                                                                                  |
| B3p people (earlier has_human window)     | +1.28 +/- 0.78 (n 12, 4 people) NOT MET, thin                                                                                                              |
| B4 fixed vs newly wrong                   | 15 vs 2 PASS                                                                                                                                               |
| B5 simulated openers (2,000 pairs)        | every-button min-raiser +9.95 / +21.31 / -7.03 +/- 11.56 at 10 / 18 / 30bb PASS; top-10% raiser -0.18, -9.02 +/- 2.73, -11.62 +/- 4.60 FAIL at 18 and 30bb |
| B6 sparring mirror (2,000 pairs)          | heads-up 10bb inert, 18bb +13.44 +/- 6.16, 30bb +14.91 +/- 9.66; three-handed 15bb -0.19 +/- 0.87, 25bb +1.20 +/- 4.21 PASS                                |
| B7 speed                                  | p95 0.21 ms, max 0.71 ms; over base median 1.29, p99 1.50 PASS                                                                                             |
| B8 laws                                   | 14/14; mutation fails the best-response law PASS                                                                                                           |
| B9 bounty (reported)                      | 45 bounty-event nodes with figures as of the decision, 0 refused: +0.863 +/- 0.302 (n 13)                                                                  |

What is proven: the source of the heads-up big blind's over-fold (the short-stack node has no call branch) and that this price removes it (73% -> 23% at 12bb or less) with chips per changed decision positive overall. What is not proven: the heads-up big blind's own chip gain past two standard errors on the out-of-sample slice (n 33), the three-handed small blind's fold band (it jams more than chip Nash on 12 nodes), any people result, and safety against a tight opener: against a raiser of the top 10% the Horse loses 9-12 bb/100 at 18-30bb (the own-record width scaling leaves his range far wider than 10%; likely, not verified).

- Graded-Code: sha256 d64b2f6b76cb37aa7febda051ae682a53a7113b8c54011d5ceae49d76333b37f; files server/src/engine/HorseHoldemTournamentShortHanded.ts, server/src/engine/HorseHoldemTournamentRaiseDefenceWiring.ts; graded 2026-12-10 on f098bd48be08

## Replay

- Replay: NOT RUN (the committed audited-decision scorer has no tournament adapter; the option's grade is the lane real-hand replay and the league cards)

## Tests

`server/src/engine/aHoldemTournamentShortHandedBlindsArePriced.law.test.ts` (off identity in every neighbouring option state, the source defect and its fix, stand-aside after the raise-defence options, scope, price direction, best-response call checked independently, determinism, own record past two standard errors, the measured table's each-player-once rule, no unshown card). League: `hu_holdem_tournament_short_handed_blinds_are_priced_18bb_nightly` and the development cards `hu_holdem_tournament_short_handed_blinds_are_priced_{10,18,30}bb`, `human_hu_short_handed_blinds_vs_{minraise,premiums}_{10,18,30}bb`, `sng3_holdem_tournament_short_handed_blinds_are_priced_{15,25}bb`.

## Off Status

- Off status: dead. Its one grade failed four bars; superseded by holdemTournamentShortHandedBlindsReadTheOpener. Read the pooled priors; a successor reads the people table under a new name.
