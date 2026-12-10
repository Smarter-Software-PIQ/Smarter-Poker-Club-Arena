# holdemTournamentShortHandedBlindsArePriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261210111644_horse_option_register_short_handed_blinds_priced`. **Evidence NOT MET** for switch-on (grade pending at build time; the result is recorded below).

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

## Evidence

Pending: one grade against the bars hashed before any replay of the option (`plo-lead16-01BNteGa/nlh-hu/BARS.md`, sha256 `582ba046...3f0eb73c02`).

## Replay

- Replay: NOT RUN (the committed audited-decision scorer has no tournament adapter; the option's grade is the lane real-hand replay and the league cards)

## Tests

`server/src/engine/aHoldemTournamentShortHandedBlindsArePriced.law.test.ts` (off identity in every neighbouring option state, the source defect and its fix, stand-aside after the raise-defence options, scope, price direction, best-response call checked independently, determinism, own record past two standard errors, the measured table's each-player-once rule, no unshown card). League: `hu_holdem_tournament_short_handed_blinds_are_priced_18bb_nightly` and the development cards `hu_holdem_tournament_short_handed_blinds_are_priced_{10,18,30}bb`, `human_hu_short_handed_blinds_vs_{minraise,premiums}_{10,18,30}bb`, `sng3_holdem_tournament_short_handed_blinds_are_priced_{15,25}bb`.
