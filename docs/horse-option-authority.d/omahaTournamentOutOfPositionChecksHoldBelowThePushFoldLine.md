# omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-27 by PLO lane worker bettor28 for lead-28 (branch `agent/plo-lead28/bettor-oop-depth`) as follow-up 1b of repair 1a (pull request #14772). Its bars (`BARS-OOPSHORT.md`, sha256 `ce6695c5d7e665a0cbd3a8c8fdbb775f38582a047851c42cc4fd17ae1a3faefa`) were hashed on 2026-12-27 at 10:58 PM Central, before any hand of its window was dealt, and countersigned by lead-28. One development replay (one player's hands of 2026-12-26 and 27) had finished before the hash; the bars say so.

## Why

In a PLO4 or PLO5 tournament every out-of-position check rule stands aside once the Horse has 14 big blinds or less left, because the rules ask the preflop push/fold line on every street. A Horse that 4-bet aces bet 9-8-9 out of position with the bare pair and 13 big blinds behind an 18 big blind pot (hand 63577065), the bet the owner ruled a check on 2026-11-15. Repair 1a kept only the rules that answer a decision facing a wager. Held below the line as they are, the check rules would also check a Horse with 0.9 big blinds behind a 6 big blind pot: a free card for nothing.

## What It Does

PLO4 and PLO5 tournaments, flop, turn and river, the Horse first to act, 14 big blinds or less: the out-of-position check rules of `HorseOmahaOopChecks.ts` that are on keep holding where the Horse's stack behind is MORE than half the pot. A bet becomes a check.

- The half is not fitted. After the check an all-in for S into a pot P is priced at S / (P + 2S): 25% or better at half the pot or less, the price line under which the engine already refuses to fold by a fixed rule. No fold can follow such a check, so there the rules stand aside as before.
- It adds no bet, raise or all-in. Facing a wager nothing changes.
- It stands aside (the decision before) above the line, before the flop, in cash, PLO6, Hi-Lo, Hold'em, Lightning, All-In-Or-Fold, on more than one board, with `omahaStrategyInTournaments` off and with `omahaTournamentsExcludeCategoricalRules` on.
- The press bets (card impact, the street plan) are NOT brought below the line: they add wagers.

Receipt: `omaha_oop_check_held_below_push_fold_line` (per hand: a check rule turned a bet into a check at a node only this option kept in scope).

## Prior anchor

- Baseline: the decision with the option off (the bet).
- Population weight: none; the rules it keeps read the Horse's own cards, the board and the public actions.
- Own record: the turn and river rules among them read the opponent's measured value-leader read as they do above the line.
- No unshown cards: nothing reads a card that was not shown.

## Evidence

Not graded. Development replays (option on against production's switch rows of 2026-12-27, opponent memory off, draws 1/7/42): one player's 787 heads-up PLO4 Sit & Go hands, the 1,199 recorded first-to-act decisions after the flop: 12 changed, all flop bets that become checks by the bare-big-pair rule, 0 added wagers; the two hands with half the pot or less behind are unchanged. The 14-day heads-up Omaha set (5,481 decisions, PLO4, PLO5 and PLO6, Sit & Gos, Spins and cash): 8 changed, all PLO4 flop bet to check (7 Sit & Go, 1 Spin), 0 added wagers, 0 in cash, 0 in PLO6. Where the recorded action was the bet (9 hands) the Horse won 5 and lost 4: +17.7 big blinds counted from the bet on (corrected 2026-12-28; an earlier version gave -11.7 on 7 hands, the result of the whole hands). So the recorded bets did not lose. The option rests on the owner's ruling that the bare big pair checks out of position and on the fault that switched that rule off in the middle of a hand, not on a measured loss; whether the check is worth more than the bet is what its bars test.

## Replay

- Replay: NOT RUN (no graded replay; the development replays above are development data, not evidence of value)

## Tests

`server/src/engine/anOmahaOutOfPositionCheckHoldsBelowThePushFoldLine.law.test.ts` (four recorded bets with more than half the pot behind become checks on every seed; two with half the pot or less are the decision with the option off; the line is exact to one chip; repair 1a's recorded nodes are unchanged; cost).

## Off Status

- Off status: booked 2027-01-01. Its test is declared and countersigned (BARS-OOPSHORT, lead-28, 2026-12-27): the window opens with hands dealt from 2026-12-28 00:00 Central, the first read is at the end of the fourth day if the minimums are met (120 changed decisions against Horses), then daily, the last at the end of the fourteenth day. It goes ON only on a pass.
